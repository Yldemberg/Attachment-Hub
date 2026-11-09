import { Router } from "express";
import { requireAuth } from "../lib/auth";
import { requireActivePlan } from "../lib/trial";
import { getDb } from "../lib/db";
import { productsTable, accountsTable, fullStockSnapshotTable, skuMandateInventoryTable } from "@workspace/db/schema";
import { eq, and, or, inArray, lt, sql, gt, isNotNull, asc } from "drizzle-orm";
import { getUserAccountIds } from "../lib/account-scope";
import { isAmazonProductRow, productHasFullLocalStock } from "../lib/product-sku";
import {
  fetchMlItemPrices,
  getMlVariationSku,
  getMlVariationPictureUrl,
  ml,
  resolveProductPricesFromMlPricesApi,
  MlItem,
} from "../lib/mercadolivre";
import {
  predictCategory,
  getCategoryAttributes,
  uploadPicture,
  createMlItem,
  updateMlItem,
  closeMlItem,
  upsertProductFromMlItem,
  getMlListingDetail,
  duplicateMlListing,
  MlListingError,
  type CreateMlListingInput,
  type UpdateMlListingInput,
} from "../lib/ml-listings";
import {
  createAmazonListing,
  updateAmazonListing,
  AmazonListingError,
  type CreateAmazonListingInput,
} from "../lib/amazon-listings";
import {
  getCatalogProductTypeForAsin,
  searchAmazonProductTypes,
  getAmazonRecommendedBrowseNodes,
  suggestAmazonBrowseNode,
  getAmazonMarketplaceId,
} from "../lib/amazon";
import { setSkuStockEverywhere } from "../lib/order-mandate-stock";
import {
  bulkChangeProductListingStatus,
  changeProductListingStatus,
  ProductListingStatusError,
} from "../lib/product-listing-status";
import {
  bulkChangeProductFlex,
  changeProductFlex,
  ProductFlexError,
} from "../lib/product-flex";
import {
  startListingPrepareJob,
  getListingPrepareJobForUser,
  publishDraftOnMercadoLivre,
  publishListingPrepareDraft,
  buildListingPreparedCallbackUrl,
} from "../lib/listing-prepare-jobs";
import { N8nListingError, type N8nListingDraft } from "../lib/n8n-listings";
import {
  buildListingImagePublicUrl,
  findListingImageFile,
  ListingImageError,
  saveListingImage,
} from "../lib/listing-images";

const router = Router();
const auth = [requireAuth, requireActivePlan];

type ProductRow = typeof productsTable.$inferSelect;

/** Live GET /items/{id}/prices for the product list UI only (chunked to reduce ML rate limits). */
async function enrichRowsWithMlItemPrices(
  rows: ProductRow[],
  log: { warn: (obj: Record<string, unknown>, msg: string) => void },
): Promise<Array<{ row: ProductRow; mlAmount: number | null; mlRegularAmount: number | null }>> {
  const chunkSize = 5;
  const out: Array<{ row: ProductRow; mlAmount: number | null; mlRegularAmount: number | null }> = [];
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const part = await Promise.all(
      chunk.map(async (p) => {
        let mlAmount: number | null = null;
        let mlRegularAmount: number | null = null;
        if (!p.mlItemId) {
          return { row: p, mlAmount, mlRegularAmount };
        }
        try {
          const data = await fetchMlItemPrices(p.accountId, p.mlItemId);
          const r = resolveProductPricesFromMlPricesApi(data);
          if (r) {
            mlAmount = Number(r.amount);
            mlRegularAmount = r.regularAmount != null ? Number(r.regularAmount) : null;
          }
        } catch (err) {
          log.warn({ err, mlItemId: p.mlItemId }, "GET /items/.../prices failed for product list");
        }
        return { row: p, mlAmount, mlRegularAmount };
      }),
    );
    out.push(...part);
  }
  return out;
}

/** Live GET /items/{id} for catalog_listing + video_id enrichment (chunked, one-by-one, lazy DB update). */
async function enrichRowsWithCatalogListing(
  enriched: Array<{ row: ProductRow; mlAmount: number | null; mlRegularAmount: number | null }>,
  log: { warn: (obj: Record<string, unknown>, msg: string) => void },
): Promise<
  Array<{
    row: ProductRow;
    mlAmount: number | null;
    mlRegularAmount: number | null;
    liveCatalogListing: boolean;
    videoId: string | null;
    familyId: string | null;
    familyName: string | null;
    liveVariations: unknown[] | null;
  }>
> {
  const chunkSize = 5;
  const db = getDb();
  const out: Array<{
    row: ProductRow;
    mlAmount: number | null;
    mlRegularAmount: number | null;
    liveCatalogListing: boolean;
    videoId: string | null;
    familyId: string | null;
    familyName: string | null;
    liveVariations: unknown[] | null;
  }> = [];

  for (let i = 0; i < enriched.length; i += chunkSize) {
    const chunk = enriched.slice(i, i + chunkSize);
    const part = await Promise.all(
      chunk.map(async ({ row: p, mlAmount, mlRegularAmount }) => {
        let liveCatalogListing = p.catalogListing;
        let videoId: string | null = null;
        let familyId: string | null = null;
        let familyName: string | null = null;
        let liveVariations: unknown[] | null = null;
        if (!p.mlItemId) {
          return { row: p, mlAmount, mlRegularAmount, liveCatalogListing, videoId, familyId, familyName, liveVariations };
        }
        try {
          const item = await ml.get<MlItem>(p.accountId, `/items/${encodeURIComponent(p.mlItemId)}`);
          const apiValue = item.catalog_listing === true;
          liveCatalogListing = apiValue;
          const vid = item.video_id;
          if (vid != null && String(vid).length > 0) {
            videoId = String(vid);
          }
          if (item.family_id != null && String(item.family_id).trim()) {
            familyId = String(item.family_id).trim();
          }
          if (item.family_name?.trim()) familyName = item.family_name.trim();
          if (Array.isArray(item.variations) && item.variations.length > 0) {
            liveVariations = item.variations.map((v) => ({
              id: v.id,
              sku: getMlVariationSku(v),
              price: v.price,
              available_quantity: v.available_quantity,
              sold_quantity: v.sold_quantity,
              picture_url: getMlVariationPictureUrl(item, v),
              attributes: (v.attribute_combinations ?? []).map((a) => ({
                name: a.name,
                value: a.value_name,
              })),
            }));
          }
          if (apiValue !== p.catalogListing) {
            db.update(productsTable)
              .set({ catalogListing: apiValue, updatedAt: new Date() })
              .where(eq(productsTable.id, p.id))
              .then(() => {})
              .catch((err: unknown) => {
                log.warn({ err, mlItemId: p.mlItemId }, "lazy catalog_listing DB update failed");
              });
          }
        } catch (err) {
          log.warn({ err, mlItemId: p.mlItemId }, "GET /items/{id} failed for catalog_listing enrichment");
        }
        return { row: p, mlAmount, mlRegularAmount, liveCatalogListing, videoId, familyId, familyName, liveVariations };
      }),
    );
    out.push(...part);
  }
  return out;
}

async function assertUserOwnsAccount(userId: string, accountId: string): Promise<boolean> {
  const ids = await getUserAccountIds(userId, accountId);
  return ids.length > 0;
}

function handleMlListingRouteError(
  err: unknown,
  res: import("express").Response,
  log: { error: (obj: Record<string, unknown>, msg: string) => void },
  context: string,
): void {
  if (err instanceof MlListingError) {
    res.status(err.statusCode).json({ error: { code: err.code, message: err.message } });
    return;
  }
  if (err instanceof AmazonListingError) {
    const status =
      err.code === "NOT_FOUND" ? 404 : err.code === "VALIDATION_ERROR" || err.code === "BAD_REQUEST" ? 400 : 502;
    res.status(status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  if (err instanceof N8nListingError) {
    res.status(err.statusCode).json({ error: { code: "N8N_ERROR", message: err.message } });
    return;
  }
  log.error({ err }, context);
  res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
}

async function formatProductResponse(product: ProductRow) {
  const db = getDb();
  const [account] = await db
    .select({
      id: accountsTable.id,
      platform: accountsTable.platform,
      mlNickname: accountsTable.mlNickname,
      mlUserId: accountsTable.mlUserId,
      amazonStoreName: accountsTable.amazonStoreName,
      amazonSellerId: accountsTable.amazonSellerId,
    })
    .from(accountsTable)
    .where(eq(accountsTable.id, product.accountId));

  return {
    ...product,
    price: product.price !== null ? Number(product.price) : null,
    originalPrice: product.originalPrice !== null ? Number(product.originalPrice) : null,
    amount: product.amount !== null ? Number(product.amount) : null,
    regularAmount: product.regularAmount !== null ? Number(product.regularAmount) : null,
    account: account ?? null,
  };
}

/** Escape `%`, `_` and `\` for use in ILIKE … ESCAPE '\\' (PostgreSQL). */
function escapeIlikePattern(token: string): string {
  return token.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

type ListingStockLine = { channel: "full" | "local"; quantity: number | null };

type ListingStockSource = {
  id: string;
  sku: string | null;
  isFull: boolean;
  isFlex: boolean;
  logisticType: string | null;
  availableQuantity: number;
};

/** Full vem do snapshot do centro. Local do anúncio comum é a quantidade do anúncio; no Full com depósito local, é o mandatário do SKU. */
async function listingStockLines(
  userId: string,
  rows: ListingStockSource[],
): Promise<Map<string, ListingStockLine[]>> {
  const out = new Map<string, ListingStockLine[]>();
  if (rows.length === 0) return out;

  const db = getDb();
  const ids = rows.map((row) => row.id);
  const [snaps, mandates] = await Promise.all([
    db
      .select({
        productId: fullStockSnapshotTable.productId,
        inventoryId: fullStockSnapshotTable.inventoryId,
        availableQuantity: fullStockSnapshotTable.availableQuantity,
      })
      .from(fullStockSnapshotTable)
      .where(inArray(fullStockSnapshotTable.productId, ids)),
    db
      .select({
        sku: skuMandateInventoryTable.sku,
        quantity: skuMandateInventoryTable.quantity,
      })
      .from(skuMandateInventoryTable)
      .where(eq(skuMandateInventoryTable.userId, userId)),
  ]);

  const fullByProduct = new Map<string, number>();
  const localSnapByProduct = new Map<string, number>();
  for (const snap of snaps) {
    if (!snap.productId) continue;
    const bucket = snap.inventoryId.startsWith("local:") ? localSnapByProduct : fullByProduct;
    bucket.set(snap.productId, (bucket.get(snap.productId) ?? 0) + snap.availableQuantity);
  }

  const mandateBySku = new Map<string, number>();
  for (const mandate of mandates) {
    const sku = mandate.sku.trim().toLowerCase();
    if (sku) mandateBySku.set(sku, mandate.quantity);
  }

  for (const row of rows) {
    const sellsFullLocal = productHasFullLocalStock(row);
    const snapFull = fullByProduct.has(row.id) ? fullByProduct.get(row.id)! : null;
    const snapLocal = localSnapByProduct.has(row.id) ? localSnapByProduct.get(row.id)! : null;
    const mandate = row.sku?.trim() ? mandateBySku.get(row.sku.trim().toLowerCase()) : undefined;
    const lines: ListingStockLine[] = [];

    if (row.isFull || snapFull != null) {
      lines.push({ channel: "full", quantity: snapFull ?? (row.isFull ? row.availableQuantity : null) });
    }
    if (!row.isFull) {
      lines.push({ channel: "local", quantity: row.availableQuantity });
    } else if (sellsFullLocal) {
      lines.push({ channel: "local", quantity: snapLocal ?? mandate ?? null });
    }

    if (lines.length === 0) {
      lines.push({ channel: "local", quantity: row.availableQuantity });
    }
    out.set(row.id, lines);
  }

  return out;
}

function isPickerMode(raw: string | string[] | undefined): boolean {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v === "1" || v === "true" || v === "yes";
}

router.get("/products", ...auth, async (req, res) => {
  try {
    const db = getDb();
    const q = req.query as Record<string, string | string[] | undefined>;
    const first = (v: string | string[] | undefined): string | undefined =>
      v == null ? undefined : Array.isArray(v) ? v[0] : v;
    const account_id = first(q.account_id);
    const listing_filter = first(q.listing_filter);
    const status = first(q.status);
    const search = first(q.search);
    const page = first(q.page) ?? "1";
    const limit = first(q.limit) ?? "20";
    const picker = isPickerMode(q.picker);
    const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
    const limitNum = picker
      ? Math.min(5000, Math.max(1, parseInt(String(limit), 10) || 5000))
      : Math.min(100, Math.max(1, parseInt(String(limit), 10) || 20));
    const offset = (pageNum - 1) * limitNum;

    const accountIds = await getUserAccountIds(req.user!.id, account_id);
    if (accountIds.length === 0) {
      res.json({ data: [], pagination: { page: pageNum, limit: limitNum, total: 0, totalPages: 0 } });
      return;
    }

    const conditions = [inArray(productsTable.accountId, accountIds)];

    const filterKey = listing_filter || status;
    if (filterKey === "active" || filterKey === "paused" || filterKey === "closed" || filterKey === "under_review") {
      conditions.push(eq(productsTable.status, filterKey));
    } else if (filterKey === "flex") {
      conditions.push(or(eq(productsTable.logisticType, "self_service"), eq(productsTable.isFlex, true))!);
    } else if (filterKey === "full") {
      conditions.push(or(eq(productsTable.logisticType, "fulfillment"), eq(productsTable.isFull, true))!);
    } else if (filterKey === "catalog") {
      conditions.push(eq(productsTable.catalogListing, true));
    } else if (filterKey === "promo") {
      conditions.push(
        or(
          and(
            isNotNull(productsTable.regularAmount),
            isNotNull(productsTable.amount),
            gt(productsTable.regularAmount, productsTable.amount),
          )!,
          and(
            isNotNull(productsTable.originalPrice),
            isNotNull(productsTable.price),
            gt(productsTable.originalPrice, productsTable.price),
          )!,
        )!,
      );
    } else if (filterKey === "with_variations") {
      conditions.push(
        sql`jsonb_typeof(${productsTable.variationsJson}) = 'array' and jsonb_array_length(${productsTable.variationsJson}) > 0`,
      );
    } else if (filterKey === "cross") {
      conditions.push(
        and(
          eq(productsTable.isFull, false),
          or(
            eq(productsTable.logisticType, "cross_docking"),
            sql`${productsTable.logisticType} LIKE ${"%cross_docking%"}`,
            eq(productsTable.logisticType, "xd_drop_off"),
          )!,
        )!,
      );
    }

    if (!picker && search && String(search).trim()) {
      const tokens = String(search)
        .trim()
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
      for (const token of tokens) {
        const pat = `%${escapeIlikePattern(token)}%`;
        conditions.push(
          sql`(
            coalesce(${productsTable.title}, '') ILIKE ${pat} ESCAPE '\\'
            OR coalesce(${productsTable.sku}, '') ILIKE ${pat} ESCAPE '\\'
            OR ${productsTable.mlItemId} ILIKE ${pat} ESCAPE '\\'
            OR coalesce(${productsTable.variationsJson}::text, '') ILIKE ${pat} ESCAPE '\\'
          )`,
        );
      }
    }

    const where = and(...conditions);

    const [countResult, rows] = await Promise.all([
      db.select({ count: sql<number>`cast(count(*) as int)` }).from(productsTable).where(where),
      db
        .select()
        .from(productsTable)
        .where(where)
        .orderBy(asc(productsTable.sku), asc(productsTable.mlItemId))
        .limit(limitNum)
        .offset(offset),
    ]);

    const total = countResult[0]?.count ?? 0;

    const accounts = await db
      .select({ id: accountsTable.id, mlNickname: accountsTable.mlNickname, mlUserId: accountsTable.mlUserId })
      .from(accountsTable)
      .where(inArray(accountsTable.id, accountIds));
    const accountMap = Object.fromEntries(accounts.map((a) => [a.id, a]));
    const stockLinesById = await listingStockLines(req.user!.id, rows);

    if (picker) {
      res.json({
        data: rows.map((p) => ({
          ...p,
          stockLines: stockLinesById.get(p.id) ?? [],
          price: p.price !== null ? Number(p.price) : null,
          originalPrice: p.originalPrice !== null ? Number(p.originalPrice) : null,
          amount: p.amount !== null ? Number(p.amount) : null,
          regularAmount: p.regularAmount !== null ? Number(p.regularAmount) : null,
          catalogListing: p.catalogListing,
          videoId: null,
          account: accountMap[p.accountId] ?? null,
        })),
        pagination: { page: pageNum, limit: limitNum, total, totalPages: Math.ceil(total / limitNum) },
      });
      return;
    }

    const priceEnriched = await enrichRowsWithMlItemPrices(rows, req.log);
    const enriched = await enrichRowsWithCatalogListing(priceEnriched, req.log);

    res.json({
      data: enriched.map(({ row: p, mlAmount, mlRegularAmount, liveCatalogListing, videoId, familyId, familyName, liveVariations }) => ({
        ...p,
        price: p.price !== null ? Number(p.price) : null,
        originalPrice: p.originalPrice !== null ? Number(p.originalPrice) : null,
        amount: mlAmount,
        regularAmount: mlRegularAmount,
        catalogListing: liveCatalogListing,
        videoId,
        familyId,
        familyName,
        variationsJson:
          Array.isArray(p.variationsJson) && p.variationsJson.length > 0
            ? p.variationsJson.map((stored) => {
                if (!stored || typeof stored !== "object") return stored;
                const live = liveVariations?.find((v) =>
                  v != null && typeof v === "object" && "id" in v && String(v.id) === String((stored as { id?: unknown }).id),
                ) as { picture_url?: string | null } | undefined;
                return { ...stored, picture_url: live?.picture_url ?? (stored as { picture_url?: string | null }).picture_url ?? null };
              })
            : liveVariations ?? p.variationsJson,
        stockLines: stockLinesById.get(p.id) ?? [],
        account: accountMap[p.accountId] ?? null,
      })),
      pagination: { page: pageNum, limit: limitNum, total, totalPages: Math.ceil(total / limitNum) },
    });
  } catch (err) {
    req.log.error({ err }, "Failed to list products");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

router.get("/products/low-stock", ...auth, async (req, res) => {
  try {
    const db = getDb();
    const { account_id, threshold = "5" } = req.query as Record<string, string>;
    const thresholdNum = parseInt(threshold);

    const accountIds = await getUserAccountIds(req.user!.id, account_id);
    if (accountIds.length === 0) {
      res.json({ data: [] });
      return;
    }

    const rows = await db
      .select()
      .from(productsTable)
      .where(and(inArray(productsTable.accountId, accountIds), lt(productsTable.availableQuantity, thresholdNum)));

    const accounts = await db
      .select({ id: accountsTable.id, mlNickname: accountsTable.mlNickname, mlUserId: accountsTable.mlUserId })
      .from(accountsTable)
      .where(inArray(accountsTable.id, accountIds));
    const accountMap = Object.fromEntries(accounts.map((a) => [a.id, a]));

    res.json({
      data: rows.map((p) => ({
        ...p,
        price: p.price !== null ? Number(p.price) : null,
        originalPrice: p.originalPrice !== null ? Number(p.originalPrice) : null,
        account: accountMap[p.accountId] ?? null,
      })),
    });
  } catch (err) {
    req.log.error({ err }, "Failed to get low stock products");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

router.get("/products/categories/predict", ...auth, async (req, res) => {
  try {
    const { account_id, title } = req.query as Record<string, string>;
    if (!account_id || !title?.trim()) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Informe account_id e title" } });
      return;
    }
    if (!(await assertUserOwnsAccount(req.user!.id, account_id))) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Conta inválida" } });
      return;
    }
    const data = await predictCategory(account_id, title);
    res.json({ data });
  } catch (err) {
    handleMlListingRouteError(err, res, req.log, "Failed to predict category");
  }
});

router.get("/products/categories/:categoryId/attributes", ...auth, async (req, res) => {
  try {
    const { account_id } = req.query as Record<string, string>;
    const categoryId = req.params.categoryId as string;
    if (!account_id) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Informe account_id" } });
      return;
    }
    if (!(await assertUserOwnsAccount(req.user!.id, account_id))) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Conta inválida" } });
      return;
    }
    const data = await getCategoryAttributes(account_id, categoryId);
    res.json({ data });
  } catch (err) {
    handleMlListingRouteError(err, res, req.log, "Failed to get category attributes");
  }
});

router.get("/products/listing-images/:imageId", async (req, res) => {
  try {
    const file = await findListingImageFile(String(req.params.imageId || ""));
    if (!file) {
      res.status(404).end();
      return;
    }
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.type(file.mimeType);
    res.sendFile(file.absolutePath);
  } catch (err) {
    req.log.error({ err }, "Failed to serve listing image");
    res.status(500).end();
  }
});

router.post("/products/pictures", ...auth, async (req, res) => {
  try {
    const { accountId, imageBase64, mimeType } = req.body as {
      accountId?: string;
      imageBase64?: string;
      mimeType?: string;
    };
    if (!accountId || !imageBase64) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Informe accountId e imageBase64" } });
      return;
    }
    if (!(await assertUserOwnsAccount(req.user!.id, accountId))) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Conta inválida" } });
      return;
    }

    const db = getDb();
    const [account] = await db
      .select({ platform: accountsTable.platform })
      .from(accountsTable)
      .where(eq(accountsTable.id, accountId));

    if (account?.platform === "amazon") {
      const { id } = await saveListingImage(imageBase64, mimeType ?? "image/jpeg");
      const url = buildListingImagePublicUrl(id, req);
      res.json({ id, url });
      return;
    }

    const result = await uploadPicture(accountId, imageBase64, mimeType ?? "image/jpeg");
    res.json(result);
  } catch (err) {
    if (err instanceof ListingImageError) {
      res.status(err.statusCode).json({
        error: { code: "BAD_REQUEST", message: err.message },
      });
      return;
    }
    handleMlListingRouteError(err, res, req.log, "Failed to upload picture");
  }
});

router.get("/products/amazon/product-types", ...auth, async (req, res) => {
  try {
    const accountId = String(req.query.accountId || "").trim();
    const itemName = String(req.query.itemName || "").trim();
    const keywords = String(req.query.keywords || "").trim();
    const asin = String(req.query.asin || "").trim();
    if (!accountId) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Informe accountId" } });
      return;
    }
    if (!(await assertUserOwnsAccount(req.user!.id, accountId))) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Conta inválida" } });
      return;
    }

    const db = getDb();
    const [account] = await db
      .select({
        platform: accountsTable.platform,
        amazonMarketplaceId: accountsTable.amazonMarketplaceId,
      })
      .from(accountsTable)
      .where(eq(accountsTable.id, accountId));
    if (!account || account.platform !== "amazon") {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Conta Amazon inválida" } });
      return;
    }

    const marketplaceId = account.amazonMarketplaceId || getAmazonMarketplaceId();
    const productTypes = await searchAmazonProductTypes(accountId, {
      marketplaceId,
      itemName: itemName || undefined,
      keywords: keywords || undefined,
    });

    let suggested: string | null = null;
    if (asin) {
      suggested = await getCatalogProductTypeForAsin(accountId, asin, marketplaceId);
    }
    if (suggested && !productTypes.some((p) => p.name === suggested)) {
      productTypes.unshift({ name: suggested, displayName: suggested });
    }

    res.json({
      suggested: suggested || productTypes[0]?.name || null,
      productTypes,
    });
  } catch (err) {
    handleMlListingRouteError(err, res, req.log, "Failed to search Amazon product types");
  }
});

router.get("/products/amazon/browse-nodes", ...auth, async (req, res) => {
  try {
    const accountId = String(req.query.accountId || "").trim();
    const productType = String(req.query.productType || "").trim();
    const itemName = String(req.query.itemName || "").trim();
    if (!accountId || !productType) {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "Informe accountId e productType" },
      });
      return;
    }
    if (!(await assertUserOwnsAccount(req.user!.id, accountId))) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Conta inválida" } });
      return;
    }

    const db = getDb();
    const [account] = await db
      .select({
        platform: accountsTable.platform,
        amazonMarketplaceId: accountsTable.amazonMarketplaceId,
      })
      .from(accountsTable)
      .where(eq(accountsTable.id, accountId));
    if (!account || account.platform !== "amazon") {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Conta Amazon inválida" } });
      return;
    }

    const marketplaceId = account.amazonMarketplaceId || getAmazonMarketplaceId();
    const browseNodes = await getAmazonRecommendedBrowseNodes(
      accountId,
      productType,
      marketplaceId,
    );
    const suggested = suggestAmazonBrowseNode(browseNodes, {
      title: itemName,
      productType,
    });

    res.json({
      suggested: suggested?.id || null,
      suggestedName: suggested?.name || null,
      browseNodes,
    });
  } catch (err) {
    handleMlListingRouteError(err, res, req.log, "Failed to list Amazon browse nodes");
  }
});

router.post("/products/prepare-from-link", ...auth, async (req, res) => {
  try {
    const { accountId, productUrl } = req.body as { accountId?: string; productUrl?: string };
    if (!accountId || !productUrl) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Informe accountId e productUrl" } });
      return;
    }
    if (!(await assertUserOwnsAccount(req.user!.id, accountId))) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Conta inválida" } });
      return;
    }

    const callbackUrl = buildListingPreparedCallbackUrl(req);
    const result = await startListingPrepareJob({
      accountId,
      productUrl,
      userId: req.user!.id,
      callbackUrl,
    });
    res.status(202).json(result);
  } catch (err) {
    handleMlListingRouteError(err, res, req.log, "Failed to start listing prepare job");
  }
});

router.get("/products/prepare-jobs/:jobId", ...auth, async (req, res) => {
  try {
    const job = await getListingPrepareJobForUser(req.params.jobId as string, req.user!.id);
    if (!job) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Job não encontrado" } });
      return;
    }
    res.json(job);
  } catch (err) {
    handleMlListingRouteError(err, res, req.log, "Failed to get listing prepare job");
  }
});

router.post("/products/publish-draft", ...auth, async (req, res) => {
  try {
    const { accountId, draft } = req.body as { accountId?: string; draft?: unknown };
    if (!accountId || !draft || typeof draft !== "object") {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Informe accountId e draft" } });
      return;
    }
    if (!(await assertUserOwnsAccount(req.user!.id, accountId))) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Conta inválida" } });
      return;
    }

    const { productId } = await publishListingPrepareDraft(accountId, draft as N8nListingDraft);

    const db = getDb();
    const [product] = await db.select().from(productsTable).where(eq(productsTable.id, productId));
    if (!product) {
      res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
      return;
    }

    res.status(201).json(await formatProductResponse(product));
  } catch (err) {
    handleMlListingRouteError(err, res, req.log, "Failed to publish listing draft");
  }
});

router.post("/products", ...auth, async (req, res) => {
  try {
    const body = req.body as CreateMlListingInput &
      CreateAmazonListingInput & {
        accountId?: string;
        platform?: string;
        sellerSku?: string;
        productType?: string;
      };
    const accountId = body.accountId;
    if (!accountId) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Informe accountId" } });
      return;
    }
    if (!(await assertUserOwnsAccount(req.user!.id, accountId))) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Conta inválida" } });
      return;
    }

    const db = getDb();
    const [account] = await db
      .select({ platform: accountsTable.platform })
      .from(accountsTable)
      .where(eq(accountsTable.id, accountId));

    if (account?.platform === "amazon") {
      const amazonInput: CreateAmazonListingInput = {
        sellerSku: body.sellerSku || body.title?.slice(0, 40) || "",
        productType: body.productType || "",
        title: body.title,
        price: body.price,
        availableQuantity: body.availableQuantity,
        condition: (body as { condition?: string }).condition,
        externalProductId: (body as { externalProductId?: string }).externalProductId,
        externalProductIdType: (body as { externalProductIdType?: string }).externalProductIdType,
        imageUrls: Array.isArray(body.pictures)
          ? body.pictures.map((p: string | { source?: string }) =>
              typeof p === "string" ? p : p.source ?? "",
            ).filter(Boolean)
          : (body as { imageUrls?: string[] }).imageUrls,
        brand: (body as { brand?: string }).brand,
        description: body.description,
        attributes: (body as { amazonAttributes?: Record<string, unknown> }).amazonAttributes,
      };
      const { productId } = await createAmazonListing(accountId, amazonInput);
      const [product] = await db.select().from(productsTable).where(eq(productsTable.id, productId));
      if (!product) {
        res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
        return;
      }
      res.status(201).json(await formatProductResponse(product));
      return;
    }

    const input: CreateMlListingInput = {
      title: body.title,
      familyName: body.familyName,
      categoryId: body.categoryId,
      price: body.price,
      availableQuantity: body.availableQuantity,
      condition: body.condition,
      listingTypeId: body.listingTypeId,
      pictures: body.pictures ?? [],
      attributes: body.attributes ?? [],
      description: body.description,
      variations: body.variations,
    };

    const created = await createMlItem(accountId, input);
    const productId = await upsertProductFromMlItem(accountId, created);

    const [product] = await db.select().from(productsTable).where(eq(productsTable.id, productId));
    if (!product) {
      res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
      return;
    }

    res.status(201).json(await formatProductResponse(product));
  } catch (err) {
    handleMlListingRouteError(err, res, req.log, "Failed to create product");
  }
});

router.get("/products/:id", ...auth, async (req, res) => {
  try {
    const db = getDb();
    const accountIds = await getUserAccountIds(req.user!.id);
    if (accountIds.length === 0) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Product not found" } });
      return;
    }

    const [product] = await db
      .select()
      .from(productsTable)
      .where(and(eq(productsTable.id, req.params.id as string), inArray(productsTable.accountId, accountIds)));

    if (!product) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Product not found" } });
      return;
    }

    const [account] = await db
      .select({ id: accountsTable.id, mlNickname: accountsTable.mlNickname, mlUserId: accountsTable.mlUserId })
      .from(accountsTable)
      .where(eq(accountsTable.id, product.accountId));

    res.json({
      ...product,
      price: product.price !== null ? Number(product.price) : null,
      originalPrice: product.originalPrice !== null ? Number(product.originalPrice) : null,
      account: account ?? null,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to get product");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

router.post("/products/:id/duplicate", ...auth, async (req, res) => {
  try {
    const db = getDb();
    const { targetAccountId } = req.body as { targetAccountId?: string };
    if (!targetAccountId) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Informe targetAccountId" } });
      return;
    }
    if (!(await assertUserOwnsAccount(req.user!.id, targetAccountId))) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Conta de destino inválida" } });
      return;
    }

    const accountIds = await getUserAccountIds(req.user!.id);
    if (accountIds.length === 0) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Product not found" } });
      return;
    }

    const [product] = await db
      .select()
      .from(productsTable)
      .where(and(eq(productsTable.id, req.params.id as string), inArray(productsTable.accountId, accountIds)));

    if (!product) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Product not found" } });
      return;
    }

    if (!product.mlItemId) {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "Duplicação disponível apenas para anúncios Mercado Livre" },
      });
      return;
    }

    const { productId: newProductId } = await duplicateMlListing(
      product.accountId,
      product.mlItemId,
      targetAccountId,
    );

    const [created] = await db.select().from(productsTable).where(eq(productsTable.id, newProductId));
    if (!created) {
      res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
      return;
    }

    res.status(201).json({
      product: await formatProductResponse(created),
      sourceProductId: product.id,
      sourceMlItemId: product.mlItemId,
    });
  } catch (err) {
    handleMlListingRouteError(err, res, req.log, "Failed to duplicate product");
  }
});

router.get("/products/:id/listing-detail", ...auth, async (req, res) => {
  try {
    const db = getDb();
    const accountIds = await getUserAccountIds(req.user!.id);
    if (accountIds.length === 0) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Product not found" } });
      return;
    }

    const [product] = await db
      .select()
      .from(productsTable)
      .where(and(eq(productsTable.id, req.params.id as string), inArray(productsTable.accountId, accountIds)));

    if (!product) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Product not found" } });
      return;
    }

    if (!product.mlItemId) {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "Detalhe de listing ML indisponível para produtos Amazon" },
      });
      return;
    }

    const detail = await getMlListingDetail(product.accountId, product.mlItemId);
    const conditionAttr = detail.attributes.find((a) => a.id === "ITEM_CONDITION");
    res.json({
      product: await formatProductResponse(product),
      description: detail.description,
      pictures: detail.pictures,
      attributes: detail.attributes,
      listingTypeId: detail.item.listing_type_id ?? null,
      condition: conditionAttr?.value_name?.toLowerCase().includes("usado") ? "used" : "new",
      categoryId: detail.item.category_id ?? product.mlCategoryId,
    });
  } catch (err) {
    handleMlListingRouteError(err, res, req.log, "Failed to get listing detail");
  }
});

router.put("/products/:id", ...auth, async (req, res) => {
  try {
    const db = getDb();
    const accountIds = await getUserAccountIds(req.user!.id);
    if (accountIds.length === 0) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Product not found" } });
      return;
    }

    const [product] = await db
      .select()
      .from(productsTable)
      .where(and(eq(productsTable.id, req.params.id as string), inArray(productsTable.accountId, accountIds)));

    if (!product) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Product not found" } });
      return;
    }

    if (product.status === "closed") {
      res.status(400).json({
        error: { code: "CLOSED_LISTING", message: "Não é possível editar anúncios encerrados" },
      });
      return;
    }

    const [account] = await db
      .select({ platform: accountsTable.platform })
      .from(accountsTable)
      .where(eq(accountsTable.id, product.accountId));

    if (account?.platform === "amazon") {
      const sellerSku = product.amazonSku || product.sku;
      if (!sellerSku) {
        res.status(400).json({ error: { code: "BAD_REQUEST", message: "Produto Amazon sem SKU" } });
        return;
      }
      const body = req.body as { price?: number; availableQuantity?: number };
      if (typeof body.availableQuantity === "number") {
        const mirrored = await setSkuStockEverywhere({
          userId: req.user!.id,
          sku: sellerSku,
          quantity: body.availableQuantity,
          source: "product",
          operation: "set",
          actorUserId: req.user!.id,
          relatedProductId: product.id,
        });
        if (mirrored.skipped > 0) {
          res.status(502).json({
            error: {
              code: "STOCK_PARTIAL",
              message: "Estoque não foi alinhado em todos os anúncios deste SKU.",
            },
          });
          return;
        }
      }
      await updateAmazonListing(product.accountId, sellerSku, {
        price: body.price,
        availableQuantity: typeof body.availableQuantity === "number" ? body.availableQuantity : undefined,
        productType: product.amazonProductType,
      });
      const [refreshed] = await db.select().from(productsTable).where(eq(productsTable.id, product.id));
      if (!refreshed) {
        res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
        return;
      }
      res.json(await formatProductResponse(refreshed));
      return;
    }

    if (!product.mlItemId) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Produto sem mlItemId" } });
      return;
    }

    const body = req.body as UpdateMlListingInput;
    const mirrorStock =
      typeof body.availableQuantity === "number" && !product.isFull && !!product.sku;
    const input: UpdateMlListingInput = {
      title: body.title,
      familyName: body.familyName,
      price: body.price,
      availableQuantity: mirrorStock ? undefined : body.availableQuantity,
      pictures: body.pictures,
      attributes: body.attributes,
      description: body.description,
    };

    const updated = await updateMlItem(product.accountId, product.mlItemId, input, {
      isFull: product.isFull,
      soldQuantity: product.soldQuantity,
      omitStock: mirrorStock,
    });
    await upsertProductFromMlItem(product.accountId, updated);

    if (mirrorStock && product.sku) {
      const mirrored = await setSkuStockEverywhere({
        userId: req.user!.id,
        sku: product.sku,
        quantity: body.availableQuantity!,
        source: "product",
        operation: "set",
        actorUserId: req.user!.id,
        relatedProductId: product.id,
      });
      if (mirrored.skipped > 0) {
        res.status(502).json({
          error: {
            code: "STOCK_PARTIAL",
            message: "Estoque não foi alinhado em todos os anúncios deste SKU.",
          },
        });
        return;
      }
    }

    const [refreshed] = await db.select().from(productsTable).where(eq(productsTable.id, product.id));
    if (!refreshed) {
      res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
      return;
    }

    res.json(await formatProductResponse(refreshed));
  } catch (err) {
    handleMlListingRouteError(err, res, req.log, "Failed to update product");
  }
});

router.delete("/products/:id", ...auth, async (req, res) => {
  try {
    const db = getDb();
    const accountIds = await getUserAccountIds(req.user!.id);
    if (accountIds.length === 0) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Product not found" } });
      return;
    }

    const [product] = await db
      .select()
      .from(productsTable)
      .where(and(eq(productsTable.id, req.params.id as string), inArray(productsTable.accountId, accountIds)));

    if (!product) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Product not found" } });
      return;
    }

    if (product.status === "closed") {
      res.status(400).json({
        error: { code: "ALREADY_CLOSED", message: "Este anúncio já está encerrado" },
      });
      return;
    }

    if (!product.mlItemId) {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "Encerrar anúncio via API disponível apenas para Mercado Livre nesta fase" },
      });
      return;
    }

    const closed = await closeMlItem(product.accountId, product.mlItemId);
    await upsertProductFromMlItem(product.accountId, closed);

    res.json({ success: true, productId: product.id, status: "closed" as const });
  } catch (err) {
    handleMlListingRouteError(err, res, req.log, "Failed to close product");
  }
});

router.post("/products/bulk-status", ...auth, async (req, res) => {
  try {
    const { status, product_ids } = req.body as {
      status?: string;
      product_ids?: unknown;
    };

    if (status !== "active" && status !== "paused") {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "Informe status active ou paused" },
      });
      return;
    }

    if (!Array.isArray(product_ids) || product_ids.length === 0) {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "Informe ao menos um product_id" },
      });
      return;
    }

    if (product_ids.length > 500) {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "Máximo de 500 anúncios por requisição" },
      });
      return;
    }

    const ids = product_ids.filter((id): id is string => typeof id === "string" && id.length > 0);
    if (ids.length === 0) {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "product_ids inválidos" },
      });
      return;
    }

    const result = await bulkChangeProductListingStatus(req.user!.id, ids, status);
    res.json({ success: true, ...result });
  } catch (err) {
    req.log.error({ err }, "Failed to bulk update product listing status");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

router.patch("/products/:id/status", ...auth, async (req, res) => {
  try {
    const { status } = req.body as { status?: string };

    if (status !== "active" && status !== "paused") {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "Informe status active ou paused" },
      });
      return;
    }

    const result = await changeProductListingStatus(req.user!.id, req.params.id as string, status);
    res.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof ProductListingStatusError) {
      if (err.code === "NOT_FOUND") {
        res.status(404).json({ error: { code: "NOT_FOUND", message: err.message } });
        return;
      }
      if (err.code === "INVALID_STATUS") {
        res.status(400).json({ error: { code: "INVALID_STATUS", message: err.message } });
        return;
      }
      if (err.code === "ML_API_ERROR") {
        res.status(502).json({ error: { code: "ML_API_ERROR", message: err.message } });
        return;
      }
    }
    req.log.error({ err }, "Failed to update product listing status");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

router.post("/products/bulk-flex", ...auth, async (req, res) => {
  try {
    const { enabled, product_ids } = req.body as {
      enabled?: unknown;
      product_ids?: unknown;
    };

    if (typeof enabled !== "boolean") {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "Informe enabled true ou false" },
      });
      return;
    }

    if (!Array.isArray(product_ids) || product_ids.length === 0) {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "Informe ao menos um product_id" },
      });
      return;
    }

    if (product_ids.length > 500) {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "Máximo de 500 anúncios por requisição" },
      });
      return;
    }

    const ids = product_ids.filter((id): id is string => typeof id === "string" && id.length > 0);
    if (ids.length === 0) {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "product_ids inválidos" },
      });
      return;
    }

    const result = await bulkChangeProductFlex(req.user!.id, ids, enabled);
    res.json({ success: true, ...result });
  } catch (err) {
    req.log.error({ err }, "Failed to bulk update product flex");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

router.patch("/products/:id/flex", ...auth, async (req, res) => {
  try {
    const { enabled } = req.body as { enabled?: unknown };

    if (typeof enabled !== "boolean") {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "Informe enabled true ou false" },
      });
      return;
    }

    const result = await changeProductFlex(req.user!.id, req.params.id as string, enabled);
    res.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof ProductFlexError) {
      if (err.code === "NOT_FOUND") {
        res.status(404).json({ error: { code: "NOT_FOUND", message: err.message } });
        return;
      }
      if (err.code === "INVALID_STATUS") {
        res.status(400).json({ error: { code: "INVALID_STATUS", message: err.message } });
        return;
      }
      if (err.code === "ML_API_ERROR") {
        res.status(502).json({ error: { code: "ML_API_ERROR", message: err.message } });
        return;
      }
    }
    req.log.error({ err }, "Failed to update product flex");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

router.patch("/products/:id/stock", ...auth, async (req, res) => {
  try {
    const db = getDb();
    const { quantity } = req.body as { quantity: number };

    if (typeof quantity !== "number" || quantity < 0) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Invalid quantity" } });
      return;
    }

    const accountIds = await getUserAccountIds(req.user!.id);
    if (accountIds.length === 0) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Product not found" } });
      return;
    }

    const [product] = await db
      .select()
      .from(productsTable)
      .where(and(eq(productsTable.id, req.params.id as string), inArray(productsTable.accountId, accountIds)));

    if (!product) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Product not found" } });
      return;
    }

    const [account] = await db
      .select({ platform: accountsTable.platform })
      .from(accountsTable)
      .where(eq(accountsTable.id, product.accountId));

    const sellerSku = product.amazonSku || product.sku;
    const isAmazon =
      account?.platform === "amazon" ||
      isAmazonProductRow({ platform: account?.platform, amazonSku: product.amazonSku });

    if (product.isFull && !productHasFullLocalStock(product)) {
      res.status(400).json({
        error: { code: "FULL_ITEM", message: "Estoque FULL é gerenciado pelo armazém do Mercado Livre" },
      });
      return;
    }

    if (sellerSku) {
      const mirrored = await setSkuStockEverywhere({
        userId: req.user!.id,
        sku: sellerSku,
        quantity,
        source: "product",
        operation: "set",
        actorUserId: req.user!.id,
        relatedProductId: product.id,
      });
      if (mirrored.synced === 0) {
        res.status(502).json({
          error: {
            code: "STOCK_PARTIAL",
            message: mirrored.results.find((r) => r.reason)?.reason ?? "Nenhum anúncio deste SKU foi atualizado.",
          },
        });
        return;
      }
      if (mirrored.skipped > 0) {
        res.status(502).json({
          error: {
            code: "STOCK_PARTIAL",
            message: "Estoque não foi alinhado em todos os anúncios deste SKU.",
          },
        });
        return;
      }
      res.json({ success: true, productId: product.id, quantity });
      return;
    }

    if (product.isFull) {
      res.status(400).json({
        error: { code: "FULL_ITEM", message: "Estoque FULL é gerenciado pelo armazém do Mercado Livre" },
      });
      return;
    }

    if (isAmazon) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Produto Amazon sem SKU" } });
      return;
    }

    if (!product.mlItemId) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Produto sem mlItemId" } });
      return;
    }

    await ml.put(product.accountId, `/items/${encodeURIComponent(product.mlItemId)}`, {
      available_quantity: quantity,
    });
    const after = await ml.get<MlItem>(product.accountId, `/items/${encodeURIComponent(product.mlItemId)}`);
    await db
      .update(productsTable)
      .set({ availableQuantity: after.available_quantity })
      .where(eq(productsTable.id, product.id));

    res.json({ success: true, productId: product.id, quantity: after.available_quantity });
  } catch (err) {
    if (err instanceof AmazonListingError) {
      const status =
        err.code === "NOT_FOUND" ? 404 : err.code === "VALIDATION_ERROR" || err.code === "BAD_REQUEST" ? 400 : 502;
      res.status(status).json({ error: { code: err.code, message: err.message } });
      return;
    }
    req.log.error({ err }, "Failed to update single product stock");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

router.patch("/products/sku/:sku/stock", ...auth, async (req, res) => {
  try {
    const { quantity } = req.body as { quantity: number };

    if (typeof quantity !== "number" || quantity < 0) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Invalid quantity" } });
      return;
    }

    const accountIds = await getUserAccountIds(req.user!.id);
    if (accountIds.length === 0) {
      res.json({ sku: req.params.sku, updated: 0, skipped: 0, failed: 0, results: [] });
      return;
    }

    const mirrored = await setSkuStockEverywhere({
      userId: req.user!.id,
      sku: req.params.sku as string,
      quantity,
      source: "product",
      operation: "set",
      actorUserId: req.user!.id,
    });

    res.json({
      sku: req.params.sku,
      updated: mirrored.synced,
      skipped: 0,
      failed: mirrored.skipped,
      results: mirrored.results,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to update stock");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

export default router;
