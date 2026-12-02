import { Router } from "express";
import { requireAuth } from "../lib/auth";
import { requireActivePlan } from "../lib/trial";
import { getDb } from "../lib/db";
import { productsTable, accountsTable, skuMandateInventoryTable, inventorySkuFinancialsTable, skuInventoryMovementsTable, skuInventoryMovementListingsTable, SKU_INVENTORY_MOVEMENT_SOURCES } from "@workspace/db/schema";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  ml,
  putMlItemStockForSellerSku,
  putMlFullLocalStockForSellerSku,
  readMlFullLocalStockQuantity,
  readMlSellerSkuQuantity,
  MlItem,
} from "../lib/mercadolivre";
import { patchAmazonListingQuantity } from "../lib/amazon-listings";
import { recordSkuInventoryMovement, replaceMovementListings, upsertSkuMandateQuantity } from "../lib/sku-mandate";
import { propagateStockBySku, withSkuStockLock } from "../lib/order-mandate-stock";
import { getUserAccountIds } from "../lib/account-scope";
import { noteLocalError } from "../lib/integration-error-log";
import { loadListingStock, skuKey } from "../lib/listing-stock";
import {
  isAmazonProductRow,
  productHasFullLocalStock,
  productsMatchSellerSkuIncludingVariations,
  sellerSkusEqual,
  patchVariationJsonQuantity,
  variationQuantityForSku,
} from "../lib/product-sku";

const router = Router();
const auth = [requireAuth, requireActivePlan];

function escapeIlikePattern(token: string): string {
  return token.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

function isIsoDateOnly(s: string | undefined): s is string {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
}

const MOVEMENT_TZ = "America/Sao_Paulo";

function postgresErrorCode(err: unknown): string | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}
const MOVEMENT_SOURCES = new Set<string>(SKU_INVENTORY_MOVEMENT_SOURCES);

type VariationJsonRow = {
  sku?: string | null;
  attributes?: Array<{ name?: string; value_name?: string | null }>;
  attribute_combinations?: Array<{ name?: string; value_name?: string | null }>;
};

function variationLabelFromProduct(
  variationsJson: unknown,
  effectiveSku: string,
  shortTitle: string,
): string | null {
  if (!variationsJson || !Array.isArray(variationsJson)) {
    if (shortTitle.length > 0 && shortTitle !== effectiveSku) {
      return shortTitle.slice(0, 80);
    }
    return null;
  }
  const rows = variationsJson as VariationJsonRow[];
  const match = rows.find((r) => r.sku === effectiveSku) ?? rows[0];
  if (!match) return null;
  const combos = match.attribute_combinations ?? [];
  const attrs = match.attributes ?? [];
  const parts: string[] = [];
  for (const c of combos) {
    if (c.name && c.value_name) parts.push(`${c.name}: ${c.value_name}`);
  }
  if (parts.length === 0) {
    for (const a of attrs) {
      if (a.name && a.value_name) parts.push(`${a.name}: ${a.value_name}`);
    }
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function shortTitle(title: string | null | undefined, max = 72): string {
  if (!title) return "";
  const t = title.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

type ProductRow = typeof productsTable.$inferSelect;

function accountLabel(nickname: string | null | undefined, platform: string | null | undefined): string {
  const name = nickname?.trim();
  if (name) return name;
  if (platform === "amazon") return "Amazon";
  return "Mercado Livre";
}

/** Anúncio exibido na lista: combina com o termo; senão prioriza não Full; senão Full. */
function pickRepresentativeProduct(list: ProductRow[], q: string, qLower: string): ProductRow {
  if (q) {
    const exact = list.find((r) => r.sku?.toLowerCase() === qLower);
    if (exact) return exact;
  }
  const nonFull = list.filter((r) => !r.isFull);
  const sortById = (rows: ProductRow[]) =>
    rows.slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  if (nonFull.length > 0) return sortById(nonFull)[0]!;
  return sortById(list)[0]!;
}

/** GET /inventory/search — anúncios com SKU (Full e não Full); agrupa por SKU. */
router.get("/inventory/search", ...auth, async (req, res) => {
  try {
    const db = getDb();
    const qParam = req.query.query;
    const qRaw =
      typeof qParam === "string"
        ? qParam
        : Array.isArray(qParam) && typeof qParam[0] === "string"
          ? qParam[0]
          : "";
    const q = qRaw.trim();

    const accountIds = await getUserAccountIds(req.user!.id);
    if (accountIds.length === 0) {
      res.json({ data: [] });
      return;
    }

    const baseScope = [
      inArray(productsTable.accountId, accountIds),
      sql`(
        (nullif(trim(coalesce(${productsTable.sku}, '')), '') is not null)
        OR (nullif(trim(coalesce(${productsTable.amazonSku}, '')), '') is not null)
      )`,
    ];

    type Row = ProductRow;
    let bySku: Map<string, Row[]>;

    if (!q) {
      /** Lista completa de SKUs: uma consulta + agrupamento em memória (evita agregações SQL frágeis). */
      const rows = await db.select().from(productsTable).where(and(...baseScope));

      if (rows.length === 0) {
        res.json({ data: [] });
        return;
      }

      bySku = new Map();
      for (const row of rows) {
        const sku = (row.sku?.trim() || row.amazonSku?.trim() || "").trim();
        if (!sku) continue;
        const list = bySku.get(sku) ?? [];
        list.push(row);
        bySku.set(sku, list);
      }
    } else {
      const tokens = q
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0);

      const conditions = [...baseScope];
      for (const token of tokens) {
        const pat = `%${escapeIlikePattern(token)}%`;
        conditions.push(
          sql`(
            coalesce(${productsTable.title}, '') ILIKE ${pat} ESCAPE '\\'
            OR coalesce(${productsTable.sku}, '') ILIKE ${pat} ESCAPE '\\'
            OR coalesce(${productsTable.amazonSku}, '') ILIKE ${pat} ESCAPE '\\'
            OR ${productsTable.mlItemId} ILIKE ${pat} ESCAPE '\\'
            OR coalesce(${productsTable.amazonAsin}, '') ILIKE ${pat} ESCAPE '\\'
            OR coalesce(${productsTable.variationsJson}::text, '') ILIKE ${pat} ESCAPE '\\'
          )`,
        );
      }

      const where = and(...conditions);
      const rows = await db.select().from(productsTable).where(where).limit(120);

      bySku = new Map();
      for (const row of rows) {
        const sku = (row.sku?.trim() || row.amazonSku?.trim() || "").trim();
        if (!sku) continue;
        const list = bySku.get(sku) ?? [];
        list.push(row);
        bySku.set(sku, list);
      }
    }

    const stockRows = [...bySku.values()].flat();
    const stockBundle = await loadListingStock(
      req.user!.id,
      accountIds,
      stockRows.map((row) => ({
        id: row.id,
        sku: row.sku?.trim() || row.amazonSku?.trim() || null,
        isFull: row.isFull,
        isFlex: row.isFlex,
        logisticType: row.logisticType,
        availableQuantity: row.availableQuantity,
      })),
    );

    const skus = [...bySku.keys()];
    const mandateRows =
      skus.length === 0
        ? []
        : await db
            .select()
            .from(skuMandateInventoryTable)
            .where(
              and(
                eq(skuMandateInventoryTable.userId, req.user!.id),
                inArray(skuMandateInventoryTable.sku, skus),
              ),
            );
    const mandateMap = Object.fromEntries(mandateRows.map((m) => [m.sku, m.quantity]));

    /** Se a migração `007_inventory_sku_financials.sql` ainda não foi aplicada, não quebra a busca. */
    let financialRows: (typeof inventorySkuFinancialsTable.$inferSelect)[] = [];
    try {
      financialRows =
        skus.length === 0
          ? []
          : await db
              .select()
              .from(inventorySkuFinancialsTable)
              .where(
                and(
                  eq(inventorySkuFinancialsTable.userId, req.user!.id),
                  inArray(inventorySkuFinancialsTable.sku, skus),
                ),
              );
    } catch (err) {
      req.log.warn(
        { err },
        "inventory_sku_financials indisponível — aplique scripts/migrations/007_inventory_sku_financials.sql",
      );
      financialRows = [];
    }
    const financialMap = Object.fromEntries(
      financialRows.map((f) => [
        f.sku,
        {
          taxPercent: f.taxPercent != null ? Number(f.taxPercent) : null,
          purchasePrice: f.purchasePrice != null ? Number(f.purchasePrice) : null,
        },
      ]),
    );

    const qLower = q.toLowerCase();
    const data = skus.map((sku) => {
      const list = bySku.get(sku)!;
      const rep = pickRepresentativeProduct(list, q, qLower);
      const nonFullListingCount = list.filter((r) => !r.isFull).length;
      const fullLocalListingCount = list.filter((r) => productHasFullLocalStock(r)).length;
      const mandateQty = mandateMap[sku];
      const fin = financialMap[sku];
      const titleShort = shortTitle(rep.title);
      const varLabel = variationLabelFromProduct(rep.variationsJson, sku, titleShort);
      return {
        sku,
        mandateQuantity: mandateQty ?? null,
        taxPercent: fin?.taxPercent ?? null,
        purchasePrice: fin?.purchasePrice ?? null,
        thumbnail: rep.thumbnail ?? null,
        titleShort,
        variationLabel: varLabel,
        currentStock: stockBundle.skuStockBySku.get(skuKey(sku))?.local ?? 0,
        stockFull: stockBundle.skuStockBySku.get(skuKey(sku))?.full ?? null,
        representativeProductId: rep.id,
        listingCount: list.length,
        nonFullListingCount,
        fullLocalListingCount,
      };
    });

    data.sort((a, b) => a.sku.localeCompare(b.sku, "pt-BR"));
    res.json({ data });
  } catch (err) {
    noteLocalError({ area: "estoque", route: "GET /inventory/search", error: err });
    req.log.error({ err }, "inventory search failed");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

/** PATCH /inventory/sku/:sku/financials — imposto (%) e preço de compra por SKU (persistência para relatórios). */
router.patch("/inventory/sku/:sku/financials", ...auth, async (req, res) => {
  try {
    const rawSku = typeof req.params.sku === "string" ? req.params.sku : "";
    let sku = rawSku;
    try {
      sku = decodeURIComponent(rawSku);
    } catch {
      sku = rawSku;
    }
    sku = sku.trim();
    if (!sku) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "sku é obrigatório" } });
      return;
    }

    const body = req.body as Partial<{ taxPercent: number | null; purchasePrice: number | null }>;
    if (body.taxPercent !== undefined && body.taxPercent !== null) {
      if (typeof body.taxPercent !== "number" || !Number.isFinite(body.taxPercent)) {
        res.status(400).json({ error: { code: "BAD_REQUEST", message: "taxPercent deve ser número ou null" } });
        return;
      }
      if (body.taxPercent < 0 || body.taxPercent > 100) {
        res.status(400).json({ error: { code: "BAD_REQUEST", message: "taxPercent deve estar entre 0 e 100" } });
        return;
      }
    }
    if (body.purchasePrice !== undefined && body.purchasePrice !== null) {
      if (typeof body.purchasePrice !== "number" || !Number.isFinite(body.purchasePrice)) {
        res.status(400).json({ error: { code: "BAD_REQUEST", message: "purchasePrice deve ser número ou null" } });
        return;
      }
      if (body.purchasePrice < 0) {
        res.status(400).json({ error: { code: "BAD_REQUEST", message: "purchasePrice deve ser >= 0" } });
        return;
      }
    }

    if (body.taxPercent === undefined && body.purchasePrice === undefined) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "Informe taxPercent e/ou purchasePrice" } });
      return;
    }

    const db = getDb();
    const accountIds = await getUserAccountIds(req.user!.id);
    if (accountIds.length === 0) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Nenhuma conta ativa" } });
      return;
    }

    const [allowed] = await db
      .select({ id: productsTable.id })
      .from(productsTable)
      .where(and(inArray(productsTable.accountId, accountIds), eq(productsTable.sku, sku)))
      .limit(1);

    if (!allowed) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Nenhum anúncio com este SKU" } });
      return;
    }

    const [existing] = await db
      .select()
      .from(inventorySkuFinancialsTable)
      .where(
        and(
          eq(inventorySkuFinancialsTable.userId, req.user!.id),
          eq(inventorySkuFinancialsTable.sku, sku),
        ),
      )
      .limit(1);

    let taxPercent = existing?.taxPercent != null ? Number(existing.taxPercent) : null;
    let purchasePrice = existing?.purchasePrice != null ? Number(existing.purchasePrice) : null;

    if (body.taxPercent !== undefined) {
      taxPercent = body.taxPercent;
    }
    if (body.purchasePrice !== undefined) {
      purchasePrice = body.purchasePrice;
    }

    await db
      .insert(inventorySkuFinancialsTable)
      .values({
        userId: req.user!.id,
        sku,
        taxPercent: taxPercent !== null ? String(taxPercent) : null,
        purchasePrice: purchasePrice !== null ? String(purchasePrice) : null,
      })
      .onConflictDoUpdate({
        target: [inventorySkuFinancialsTable.userId, inventorySkuFinancialsTable.sku],
        set: {
          taxPercent: taxPercent !== null ? String(taxPercent) : null,
          purchasePrice: purchasePrice !== null ? String(purchasePrice) : null,
          updatedAt: new Date(),
        },
      });

    res.json({
      sku,
      taxPercent,
      purchasePrice,
    });
  } catch (err) {
    noteLocalError({
      area: "estoque",
      route: "PATCH /inventory/sku/:sku/financials",
      resourceId: typeof req.params.sku === "string" ? req.params.sku : null,
      error: err,
    });
    req.log.error({ err }, "inventory sku financials patch failed");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

/** GET /inventory/movements — histórico de estoque por SKU (a partir do deploy). */
router.get("/inventory/movements", ...auth, async (req, res) => {
  try {
    const db = getDb();
    const q = req.query as Record<string, string | undefined>;
    const skuRaw = typeof q.sku === "string" ? q.sku.trim() : "";
    const sourceRaw = typeof q.source === "string" ? q.source.trim() : "";
    const dateFrom = q.date_from;
    const dateTo = q.date_to;

    if (dateFrom !== undefined && dateFrom !== "" && !isIsoDateOnly(dateFrom)) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "date_from deve ser YYYY-MM-DD" } });
      return;
    }
    if (dateTo !== undefined && dateTo !== "" && !isIsoDateOnly(dateTo)) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "date_to deve ser YYYY-MM-DD" } });
      return;
    }
    if (isIsoDateOnly(dateFrom) && isIsoDateOnly(dateTo) && dateFrom > dateTo) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "date_from não pode ser posterior a date_to" } });
      return;
    }
    if (sourceRaw && !MOVEMENT_SOURCES.has(sourceRaw)) {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "source deve ser manual, product, sale, cancel ou sync" },
      });
      return;
    }

    const limitNum = Math.min(100, Math.max(1, parseInt(String(q.limit ?? "50"), 10) || 50));
    const offsetNum = Math.max(0, parseInt(String(q.offset ?? "0"), 10) || 0);

    const conditions = [eq(skuInventoryMovementsTable.userId, req.user!.id)];
    if (skuRaw) {
      const pat = `%${escapeIlikePattern(skuRaw)}%`;
      conditions.push(sql`${skuInventoryMovementsTable.sku} ILIKE ${pat} ESCAPE '\\'`);
    }
    if (sourceRaw) {
      conditions.push(eq(skuInventoryMovementsTable.source, sourceRaw));
    }

    const movementLocalDateSp = sql`CAST(timezone(${sql.raw(`'${MOVEMENT_TZ}'`)}, ${skuInventoryMovementsTable.createdAt}) AS date)`;
    if (isIsoDateOnly(dateFrom)) {
      conditions.push(sql`${movementLocalDateSp} >= ${sql.raw(`'${dateFrom}'`)}::date`);
    }
    if (isIsoDateOnly(dateTo)) {
      conditions.push(sql`${movementLocalDateSp} <= ${sql.raw(`'${dateTo}'`)}::date`);
    }

    const where = and(...conditions);

    const [countResult, rows] = await Promise.all([
      db.select({ count: sql<number>`cast(count(*) as int)` }).from(skuInventoryMovementsTable).where(where),
      db
        .select()
        .from(skuInventoryMovementsTable)
        .where(where)
        .orderBy(desc(skuInventoryMovementsTable.createdAt))
        .limit(limitNum)
        .offset(offsetNum),
    ]);

    const total = countResult[0]?.count ?? 0;
    const movementIds = rows.map((row) => row.id);
    let listingRows: Array<{
      movementId: string;
      storeName: string | null;
      mlItemId: string | null;
      quantity: number;
      success: boolean;
      reason: string | null;
    }> = [];
    if (movementIds.length > 0) {
      try {
        listingRows = await db
          .select({
            movementId: skuInventoryMovementListingsTable.movementId,
            storeName: skuInventoryMovementListingsTable.storeName,
            mlItemId: skuInventoryMovementListingsTable.mlItemId,
            quantity: skuInventoryMovementListingsTable.quantity,
            success: skuInventoryMovementListingsTable.success,
            reason: skuInventoryMovementListingsTable.reason,
          })
          .from(skuInventoryMovementListingsTable)
          .where(inArray(skuInventoryMovementListingsTable.movementId, movementIds));
      } catch (err) {
        const code = postgresErrorCode(err);
        // #region agent log
        fetch("http://localhost:7506/ingest/31930d86-3d78-4b8d-95ba-dad177d0b112",{method:"POST",headers:{"Content-Type":"application/json","X-Debug-Session-Id":"755d80"},body:JSON.stringify({sessionId:"755d80",runId:"post-fix",hypothesisId:"H",location:"inventory.ts:movement-listings",message:"listing history query failed",data:{code:code??null,topLevelCode:(err as {code?:string})?.code??null},timestamp:Date.now()})}).catch(()=>{});
        // #endregion
        if (code !== "42P01") throw err;
      }
    }
    const listingsByMovement = new Map<string, typeof listingRows>();
    for (const listing of listingRows) {
      const list = listingsByMovement.get(listing.movementId) ?? [];
      list.push(listing);
      listingsByMovement.set(listing.movementId, list);
    }
    res.json({
      data: rows.map((row) => ({
        id: row.id,
        sku: row.sku,
        source: row.source,
        operation: row.operation,
        quantityBefore: row.quantityBefore,
        quantityDelta: row.quantityDelta,
        quantityAfter: row.quantityAfter,
        actorUserId: row.actorUserId,
        relatedOrderId: row.relatedOrderId,
        relatedProductId: row.relatedProductId,
        createdAt: row.createdAt.toISOString(),
        listings: (listingsByMovement.get(row.id) ?? []).map((listing) => ({
          storeName: listing.storeName,
          mlItemId: listing.mlItemId,
          quantity: listing.quantity,
          success: listing.success,
          reason: listing.reason,
        })),
      })),
      total,
    });
  } catch (err) {
    const code = postgresErrorCode(err);
    // #region agent log
    fetch("http://localhost:7506/ingest/31930d86-3d78-4b8d-95ba-dad177d0b112",{method:"POST",headers:{"Content-Type":"application/json","X-Debug-Session-Id":"755d80"},body:JSON.stringify({sessionId:"755d80",runId:"post-fix",hypothesisId:"H",location:"inventory.ts:movements",message:"movement history query failed",data:{code:code??null,topLevelCode:(err as {code?:string})?.code??null},timestamp:Date.now()})}).catch(()=>{});
    // #endregion
    if (code === "42P01") {
      req.log.warn(
        "sku_inventory_movements indisponível — aplique scripts/migrations/020_sku_inventory_movements.sql",
      );
      res.json({ data: [], total: 0 });
      return;
    }
    req.log.error({ err }, "inventory movements list failed");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

/** POST /inventory/mandate-adjust — atualiza mandatário e espelha nos anúncios locais e no estoque local dos anúncios Full que também vendem do depósito. */
router.post("/inventory/mandate-adjust", ...auth, async (req, res) => {
  try {
    const db = getDb();
    const body = req.body as { sku?: string; operation?: string; amount?: number };
    const sku = typeof body.sku === "string" ? body.sku.trim() : "";
    const operation = body.operation;
    const amount = body.amount;

    if (!sku) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "sku é obrigatório" } });
      return;
    }
    if (operation !== "add" && operation !== "subtract" && operation !== "set") {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "operation deve ser add, subtract ou set" } });
      return;
    }
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || !Number.isInteger(amount)) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "amount deve ser um inteiro >= 0" } });
      return;
    }
    if ((operation === "add" || operation === "subtract") && amount === 0) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "amount deve ser > 0 para add ou subtract" } });
      return;
    }

    const accountIds = await getUserAccountIds(req.user!.id);
    if (accountIds.length === 0) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Nenhuma conta ativa" } });
      return;
    }

    await withSkuStockLock(req.user!.id, sku, async () => {
    const rows = await db
      .select({
        product: productsTable,
        platform: accountsTable.platform,
        nickname: accountsTable.mlNickname,
      })
      .from(productsTable)
      .innerJoin(accountsTable, eq(productsTable.accountId, accountsTable.id))
      .where(
        and(
          inArray(productsTable.accountId, accountIds),
          productsMatchSellerSkuIncludingVariations(sku),
        ),
      );

    const localRows = rows.filter(({ product }) => !product.isFull);
    const fullRows = rows.filter(({ product, platform }) => {
      if (!product.isFull || !product.mlItemId) return false;
      return !isAmazonProductRow({
        platform,
        amazonSku: product.amazonSku,
        mlItemId: product.mlItemId,
      });
    });

    if (localRows.length === 0 && fullRows.length === 0) {
      res.status(404).json({
        error: {
          code: "NOT_FOUND",
          message: "Nenhum anúncio local ou Full com estoque local com este SKU",
        },
      });
      return;
    }

    const [mandateRow] = await db
      .select()
      .from(skuMandateInventoryTable)
      .where(
        and(
          eq(skuMandateInventoryTable.userId, req.user!.id),
          sql`lower(trim(${skuMandateInventoryTable.sku})) = lower(${sku})`,
        ),
      )
      .limit(1);

    const listingMins = localRows.flatMap((r) => {
      const fromVariation = variationQuantityForSku(r.product.variationsJson, sku);
      if (fromVariation != null) return [fromVariation];
      if (sellerSkusEqual(r.product.sku, sku) || sellerSkusEqual(r.product.amazonSku, sku)) {
        return [r.product.availableQuantity];
      }
      return [];
    });
    let baseline = mandateRow
      ? mandateRow.quantity
      : listingMins.length > 0
        ? Math.min(...listingMins)
        : 0;

    if (!mandateRow && localRows.length === 0) {
      const localQtys: number[] = [];
      for (const { product } of fullRows) {
        try {
          const qty = await readMlFullLocalStockQuantity(product.accountId, product.mlItemId!, sku);
          if (qty != null) localQtys.push(qty);
        } catch (err) {
          noteLocalError({
            area: "estoque",
            route: "POST /inventory/mandate-adjust",
            accountId: product.accountId,
            resourceId: product.mlItemId,
            error: err,
          });
          req.log.warn(
            { err, productId: product.id, sku },
            "mandate-adjust: failed to read Full local stock baseline",
          );
        }
      }
      if (localQtys.length > 0) baseline = Math.min(...localQtys);
    }

    let mandateQty: number;
    if (operation === "set") {
      mandateQty = amount;
    } else if (operation === "add") {
      mandateQty = baseline + amount;
    } else {
      mandateQty = Math.max(0, baseline - amount);
    }

    await upsertSkuMandateQuantity(req.user!.id, sku, mandateQty);
    const movementId = await recordSkuInventoryMovement({
      userId: req.user!.id,
      sku,
      source: "manual",
      operation,
      quantityBefore: baseline,
      quantityAfter: mandateQty,
      actorUserId: req.user!.id,
      recordEvenIfUnchanged: true,
    });

    const results: Array<{ productId: string; mlItemId: string; success: boolean; reason: string | null }> = [];
    let updated = 0;
    let failed = 0;

    for (const { product, platform, nickname } of localRows) {
      const label = accountLabel(nickname, platform);
      if (isAmazonProductRow({ platform, amazonSku: product.amazonSku, mlItemId: product.mlItemId })) {
        const sellerSku = product.amazonSku || product.sku || sku;
        if (!sellerSku) {
          failed++;
          results.push({
            productId: product.id,
            mlItemId: "",
            success: false,
            reason: `${label}: anúncio Amazon sem SKU`,
          });
          continue;
        }
        try {
          await patchAmazonListingQuantity(
            product.accountId,
            sellerSku,
            mandateQty,
            product.amazonProductType,
          );
          await db
            .update(productsTable)
            .set({ availableQuantity: mandateQty, updatedAt: new Date() })
            .where(eq(productsTable.id, product.id));
          updated++;
          results.push({ productId: product.id, mlItemId: "", success: true, reason: null });
        } catch (err) {
          failed++;
          noteLocalError({
            area: "estoque",
            route: "POST /inventory/mandate-adjust",
            accountId: product.accountId,
            resourceId: sellerSku,
            error: err,
          });
          req.log.warn(
            { err, productId: product.id, sellerSku, sku },
            "mandate-adjust Amazon listing failed",
          );
          results.push({
            productId: product.id,
            mlItemId: "",
            success: false,
            reason: `${label}: ${(err as Error).message}`,
          });
        }
        continue;
      }

      if (!product.mlItemId) {
        failed++;
        results.push({
          productId: product.id,
          mlItemId: "",
          success: false,
          reason: `${label}: anúncio sem MLB`,
        });
        continue;
      }
      try {
        const channel = await putMlItemStockForSellerSku(
          product.accountId,
          product.mlItemId,
          sku,
          mandateQty,
        );
        let quantity = mandateQty;
        if (channel === "item") {
          const after = await ml.get<MlItem>(
            product.accountId,
            `/items/${encodeURIComponent(product.mlItemId)}`,
          );
          quantity = after.variations?.length ? mandateQty : after.available_quantity;
        }
        await db
          .update(productsTable)
          .set({
            availableQuantity: quantity,
            variationsJson: patchVariationJsonQuantity(product.variationsJson, sku, mandateQty),
            updatedAt: new Date(),
          })
          .where(eq(productsTable.id, product.id));
        updated++;
        results.push({ productId: product.id, mlItemId: product.mlItemId, success: true, reason: null });
      } catch (err) {
        try {
          const localStock = await putMlFullLocalStockForSellerSku(
            product.accountId,
            product.mlItemId,
            sku,
            mandateQty,
          );
          if (localStock.status === "updated") {
            const after = await ml.get<MlItem>(
              product.accountId,
              `/items/${encodeURIComponent(product.mlItemId)}`,
            );
            await db
              .update(productsTable)
              .set({ availableQuantity: after.available_quantity, updatedAt: new Date() })
              .where(eq(productsTable.id, product.id));
            updated++;
            results.push({ productId: product.id, mlItemId: product.mlItemId, success: true, reason: null });
            continue;
          }
          failed++;
          results.push({
            productId: product.id,
            mlItemId: product.mlItemId,
            success: false,
            reason: `${label}: ${localStock.code === "unavailable" ? (err as Error).message : localStock.reason}`,
          });
        } catch (fallbackErr) {
          failed++;
          req.log.warn(
            { err, fallbackErr, productId: product.id, mlItemId: product.mlItemId, sku, nickname: label },
            "mandate-adjust: local listing stock failed",
          );
          results.push({
            productId: product.id,
            mlItemId: product.mlItemId,
            success: false,
            reason: `${label}: ${(err as Error).message}`,
          });
        }
      }
    }

    for (const { product, nickname } of fullRows) {
      const label = accountLabel(nickname, "mercadolivre");
      const mlItemId = product.mlItemId!;
      try {
        const result = await putMlFullLocalStockForSellerSku(
          product.accountId,
          mlItemId,
          sku,
          mandateQty,
        );
        if (result.status === "updated") {
          if (!product.isFlex) {
            await db
              .update(productsTable)
              .set({ isFlex: true, updatedAt: new Date() })
              .where(eq(productsTable.id, product.id));
          }
          updated++;
          results.push({ productId: product.id, mlItemId, success: true, reason: null });
          continue;
        }
        req.log.info(
          { productId: product.id, mlItemId, sku, nickname: label, reason: result.reason, code: result.code },
          "mandate-adjust: Full listing local stock not updated",
        );
        if (result.code !== "unavailable" || productHasFullLocalStock(product)) {
          failed++;
          results.push({
            productId: product.id,
            mlItemId,
            success: false,
            reason: `${label}: ${result.reason}`,
          });
        }
      } catch (err) {
        failed++;
        noteLocalError({
          area: "estoque",
          route: "POST /inventory/mandate-adjust",
          accountId: product.accountId,
          resourceId: mlItemId,
          error: err,
        });
        req.log.warn(
          { err, productId: product.id, mlItemId, sku, nickname: label },
          "mandate-adjust: Full listing local stock failed",
        );
        results.push({
          productId: product.id,
          mlItemId,
          success: false,
          reason: `${label}: ${(err as Error).message}`,
        });
      }
    }

    if (movementId) {
      const storeByProduct = new Map(
        rows.map((row) => [row.product.id, accountLabel(row.nickname, row.platform)]),
      );
      const codeByProduct = new Map(
        rows.map((row) => [row.product.id, row.product.mlItemId || row.product.amazonSku || null]),
      );
      await replaceMovementListings(
        movementId,
        results.map((row) => ({
          productId: row.productId || null,
          mlItemId: row.mlItemId.trim() || codeByProduct.get(row.productId) || null,
          storeName: storeByProduct.get(row.productId) ?? null,
          quantity: mandateQty,
          success: row.success,
          reason: row.reason,
        })),
      );
    }

    res.json({
      sku,
      mandateQuantity: mandateQty,
      updated,
      failed,
      results,
    });
    });
  } catch (err) {
    noteLocalError({
      area: "estoque",
      route: "POST /inventory/mandate-adjust",
      resourceId: typeof req.params.sku === "string" ? req.params.sku : null,
      error: err,
    });
    req.log.error({ err }, "mandate adjust failed");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

/** POST /inventory/sync-sku — força re-sincronização imediata de todos os anúncios não-Full com o SKU. */
router.post("/inventory/sync-sku", ...auth, async (req, res) => {
  try {
    const db = getDb();
    const body = req.body as { sku?: string; sourceProductId?: string };
    const sku = typeof body.sku === "string" ? body.sku.trim() : "";

    if (!sku) {
      res.status(400).json({ error: { code: "BAD_REQUEST", message: "sku é obrigatório" } });
      return;
    }

    const accountIds = await getUserAccountIds(req.user!.id);
    if (accountIds.length === 0) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Nenhuma conta ativa" } });
      return;
    }

    const rows = await db
      .select({
        product: productsTable,
        platform: accountsTable.platform,
      })
      .from(productsTable)
      .innerJoin(accountsTable, eq(productsTable.accountId, accountsTable.id))
      .where(
        and(
          inArray(productsTable.accountId, accountIds),
          productsMatchSellerSkuIncludingVariations(sku),
          eq(productsTable.isFull, false),
        ),
      );

    if (rows.length === 0) {
      res.status(404).json({ error: { code: "NOT_FOUND", message: "Nenhum anúncio não Full com este SKU" } });
      return;
    }

    let sourceRow = rows[0]!;
    if (body.sourceProductId) {
      const found = rows.find((r) => r.product.id === body.sourceProductId);
      if (!found) {
        res.status(400).json({ error: { code: "BAD_REQUEST", message: "sourceProductId não encontrado entre os anúncios não Full com este SKU" } });
        return;
      }
      sourceRow = found;
    } else {
      const active = rows.find((r) => r.product.status === "active");
      if (active) sourceRow = active;
    }

    const sourceProduct = sourceRow.product;
    await withSkuStockLock(req.user!.id, sku, async () => {
    let newStock: number;

    if (
      isAmazonProductRow({
        platform: sourceRow.platform,
        amazonSku: sourceProduct.amazonSku,
        mlItemId: sourceProduct.mlItemId,
      })
    ) {
      newStock = sourceProduct.availableQuantity;
      const propagated = await propagateStockBySku({
        userId: req.user!.id,
        effectiveSku: sku,
        sourceListingStock: newStock,
      });

      if (propagated.skipped === 0) {
        await upsertSkuMandateQuantity(req.user!.id, sku, newStock);
      }
      const movementId = await recordSkuInventoryMovement({
        userId: req.user!.id,
        sku,
        source: "sync",
        operation: "sync",
        quantityBefore: sourceProduct.availableQuantity,
        quantityAfter: newStock,
        actorUserId: req.user!.id,
        relatedProductId: sourceProduct.id,
        recordEvenIfUnchanged: true,
      });
      if (movementId) await replaceMovementListings(movementId, propagated.results);

      res.json({ synced: propagated.synced, skipped: propagated.skipped, sku, newStock });
      return;
    }

    if (!sourceProduct.mlItemId) {
      res.status(400).json({
        error: { code: "BAD_REQUEST", message: "Anúncio de origem sem mlItemId nem vínculo Amazon" },
      });
      return;
    }

    newStock = await readMlSellerSkuQuantity(
      sourceProduct.accountId,
      sourceProduct.mlItemId,
      sku,
    );

    const propagated = await propagateStockBySku({
      userId: req.user!.id,
      effectiveSku: sku,
      sourceListingStock: newStock,
    });

    if (propagated.skipped === 0) {
      await upsertSkuMandateQuantity(req.user!.id, sku, newStock);
    }
    const movementId = await recordSkuInventoryMovement({
      userId: req.user!.id,
      sku,
      source: "sync",
      operation: "sync",
      quantityBefore: sourceProduct.availableQuantity,
      quantityAfter: newStock,
      actorUserId: req.user!.id,
      relatedProductId: sourceProduct.id,
      recordEvenIfUnchanged: true,
    });
    if (movementId) await replaceMovementListings(movementId, propagated.results);

    res.json({ synced: propagated.synced, skipped: propagated.skipped, sku, newStock });
    });
  } catch (err) {
    noteLocalError({
      area: "estoque",
      route: "POST /inventory/sync-sku",
      resourceId: typeof req.params.sku === "string" ? req.params.sku : null,
      error: err,
    });
    req.log.error({ err }, "sync-sku failed");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  }
});

export default router;
