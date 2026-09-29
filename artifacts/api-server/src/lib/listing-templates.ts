import { getDb } from "./db";
import {
  listingTemplatesTable,
  productsTable,
  accountsTable,
} from "@workspace/db/schema";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { ml, type MlItem, type MlVariation, type MlAttributeRow, itemIsMlFull } from "./mercadolivre";
import {
  getMlItemDescription,
  createMlItem,
  upsertProductFromMlItem,
  updateMlItem,
  sanitizeAttributesForCreate,
  extractBlockedFieldIdsFromMlError,
  getCategoryAttributes,
  getTechnicalSpecsInputAttributes,
  WRITABLE_SALE_TERM_IDS,
  MlListingError,
  type CreateMlListingInput,
  type UpdateMlListingInput,
  type MlListingAttributeInput,
  type MlListingVariationInput,
  type MlSaleTermInput,
  type CreateMlListingShippingInput,
  type MlCategoryAttribute,
} from "./ml-listings";
import { productsMatchSellerSkuIncludingVariations } from "./product-sku";
import { logger } from "./logger";

const TEMPLATE_SYNC_CONCURRENCY = 3;

function escapeIlikePattern(token: string): string {
  return token.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

export type ListingTemplatePayload = {
  title: string;
  /** Mercado Livre family_id: agrupa as variações (anúncios) da mesma família. */
  familyId?: string;
  familyName?: string;
  categoryId: string;
  price: number;
  availableQuantity: number;
  condition: "new" | "used";
  listingTypeId: string;
  pictures: string[];
  pictureSources: string[];
  attributes: MlListingAttributeInput[];
  description?: string;
  saleTerms?: MlSaleTermInput[];
  shipping?: CreateMlListingShippingInput;
  variations?: MlListingVariationInput[];
  videoId?: string | null;
  sourcePermalink?: string;
  domainId?: string | null;
};

type MlItemForTemplate = MlItem & {
  condition?: string;
  family_name?: string;
  user_product_id?: string | null;
  pictures?: Array<{ id?: string; secure_url?: string; url?: string }>;
  sale_terms?: Array<{ id: string; value_name?: string | null; value_id?: string | null }>;
  shipping?: MlItem["shipping"] & {
    mode?: string;
    local_pick_up?: boolean;
    free_shipping?: boolean;
  };
};

function formatItemAttributeValue(attr: MlAttributeRow): string {
  if (attr.value_name?.trim()) return attr.value_name.trim();
  const struct = attr.value_struct;
  if (struct && struct.number != null) {
    const unit = struct.unit?.trim();
    return unit ? `${struct.number} ${unit}` : String(struct.number);
  }
  const firstNamed = attr.values?.find((v) => v.name?.trim())?.name?.trim();
  return firstNamed ?? "";
}

function mapItemAttributeRow(attr: MlAttributeRow): MlListingAttributeInput | null {
  if (!attr.id || attr.id === "ITEM_CONDITION") return null;
  const valueName = formatItemAttributeValue(attr);
  const valueId = attr.value_id?.trim() || attr.values?.find((v) => v.id)?.id || undefined;
  if (!valueName && !valueId) return null;
  return {
    id: attr.id,
    value_name: valueName,
    ...(valueId ? { value_id: valueId } : {}),
    ...(attr.name?.trim() ? { name: attr.name.trim() } : {}),
  };
}

function isCategoryFormAttribute(attr: MlCategoryAttribute): boolean {
  if (attr.id === "ITEM_CONDITION") return false;
  const tags = attr.tags ?? {};
  // `hidden` no /attributes = oculto na ficha do comprador, não no formulário do vendedor.
  // Características secundárias (altura, bolsos, à prova d'água…) vêm com hidden=true.
  // Só ignoramos internos que o ML marca hidden+read_only (fiscal, VIP, packing de fábrica).
  if (tags.hidden && tags.read_only) return false;
  return true;
}

const MAIN_GROUP_TITLE = "Características principais";
const SECONDARY_GROUP_TITLE = "Características secundárias";
const PACKAGE_GROUP_TITLE = "Embalagem";
const OTHER_GROUP_TITLE = "Outros";

const GROUP_DISPLAY_ORDER = [MAIN_GROUP_TITLE, SECONDARY_GROUP_TITLE, PACKAGE_GROUP_TITLE];

function localizeGroupTitle(groupName?: string, groupId?: string): string | undefined {
  const id = (groupId ?? "").toUpperCase();
  const name = (groupName ?? "").trim();
  if (id === "MAIN" || /princip/i.test(name)) return MAIN_GROUP_TITLE;
  if (
    id === "OTHERS" ||
    id === "DFLT" ||
    id === "DMT" ||
    /secund/i.test(name) ||
    /outras caracter/i.test(name) ||
    /otras caracter/i.test(name) ||
    /^outros$/i.test(name) ||
    /^otros$/i.test(name)
  ) {
    return SECONDARY_GROUP_TITLE;
  }
  if (/embalag|package|packing/i.test(name) || /env[ií]o/i.test(name)) return PACKAGE_GROUP_TITLE;
  return name || undefined;
}

function isGenericOutrosGroup(groupName?: string, groupId?: string): boolean {
  const name = (groupName ?? "").trim();
  if (/princip/i.test(name) || /secund/i.test(name) || /outras caracter/i.test(name) || /otras caracter/i.test(name)) {
    return false;
  }
  const id = (groupId ?? "").toUpperCase();
  return id === "OTHERS" || id === "DFLT" || /^outros$/i.test(name) || /^otros$/i.test(name) || !name;
}

function inferGroupFromAttributeId(attributeId: string): string {
  if (/PACKAGE|KELLER_PACKAGE|SHIPMENT_PACKING/i.test(attributeId)) return PACKAGE_GROUP_TITLE;
  return OTHER_GROUP_TITLE;
}

function sellerFormGroupTitle(attr: MlCategoryAttribute): string {
  if (/PACKAGE|KELLER_PACKAGE|SHIPMENT_PACKING/i.test(attr.id)) return PACKAGE_GROUP_TITLE;

  const localized = localizeGroupTitle(attr.groupName, attr.groupId);
  if (localized && !isGenericOutrosGroup(attr.groupName, attr.groupId)) {
    return localized;
  }

  const tags = attr.tags ?? {};
  if (attr.tags) {
    if (tags.hidden) return SECONDARY_GROUP_TITLE;
    return MAIN_GROUP_TITLE;
  }

  return localized ?? MAIN_GROUP_TITLE;
}

function sortAttributesByGroup(rows: MlListingAttributeInput[]): MlListingAttributeInput[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const ga = a.row.groupName ?? OTHER_GROUP_TITLE;
      const gb = b.row.groupName ?? OTHER_GROUP_TITLE;
      const ra = GROUP_DISPLAY_ORDER.indexOf(ga);
      const rb = GROUP_DISPLAY_ORDER.indexOf(gb);
      const oa = ra === -1 ? GROUP_DISPLAY_ORDER.length : ra;
      const ob = rb === -1 ? GROUP_DISPLAY_ORDER.length : rb;
      if (oa !== ob) return oa - ob;
      if (oa === GROUP_DISPLAY_ORDER.length && ga !== gb) return ga.localeCompare(gb, "pt-BR");
      return a.index - b.index;
    })
    .map(({ row }) => row);
}

function mergeTemplateAttributes(
  categoryAttrs: MlCategoryAttribute[],
  itemAttrs: MlListingAttributeInput[],
): MlListingAttributeInput[] {
  const byId = new Map(itemAttrs.map((a) => [a.id, a]));
  const used = new Set<string>();
  const merged: MlListingAttributeInput[] = [];

  for (const cat of categoryAttrs) {
    if (!isCategoryFormAttribute(cat)) continue;
    used.add(cat.id);
    const fromItem = byId.get(cat.id);
    merged.push({
      id: cat.id,
      value_name: fromItem?.value_name ?? "",
      ...(fromItem?.value_id ? { value_id: fromItem.value_id } : {}),
      name: cat.name,
      groupName: sellerFormGroupTitle(cat),
    });
  }

  for (const attr of itemAttrs) {
    if (used.has(attr.id)) continue;
    merged.push({
      ...attr,
      groupName: attr.groupName ?? inferGroupFromAttributeId(attr.id),
    });
  }
  return sortAttributesByGroup(merged);
}

async function fetchUserProductAttributes(
  accountId: string,
  userProductId: string,
): Promise<MlAttributeRow[]> {
  try {
    const product = await ml.get<{ attributes?: MlAttributeRow[] | null }>(
      accountId,
      `/user-products/${encodeURIComponent(userProductId)}`,
    );
    return product.attributes ?? [];
  } catch (err) {
    logger.warn({ err, accountId, userProductId }, "Failed to fetch user-product attributes for template");
    return [];
  }
}

async function resolveTemplateAttributes(
  accountId: string,
  item: MlItemForTemplate,
): Promise<MlListingAttributeInput[]> {
  const fromItem = (item.attributes ?? [])
    .map(mapItemAttributeRow)
    .filter((a): a is MlListingAttributeInput => a != null);

  let fromFamily: MlListingAttributeInput[] = [];
  if (item.user_product_id) {
    const familyRows = await fetchUserProductAttributes(accountId, item.user_product_id);
    fromFamily = familyRows
      .map(mapItemAttributeRow)
      .filter((a): a is MlListingAttributeInput => a != null);
  }

  const familyById = new Map(fromFamily.map((a) => [a.id, a]));
  for (const attr of fromItem) familyById.set(attr.id, attr);
  const filled = [...familyById.values()];

  let categoryAttrs: MlCategoryAttribute[] = [];
  if (item.category_id) {
    categoryAttrs = await getTechnicalSpecsInputAttributes(
      accountId,
      item.category_id,
      item.domain_id,
    );
    if (categoryAttrs.length === 0) {
      try {
        categoryAttrs = await getCategoryAttributes(accountId, item.category_id);
      } catch (err) {
        logger.warn(
          { err, accountId, categoryId: item.category_id },
          "Failed to load category attributes for listing template",
        );
      }
    }
  }

  if (categoryAttrs.length === 0) return filled;
  return mergeTemplateAttributes(categoryAttrs, filled);
}

function mapSaleTerms(saleTerms: MlItemForTemplate["sale_terms"]): MlSaleTermInput[] {
  return (saleTerms ?? [])
    .filter((t) => t.value_name?.trim() || t.value_id)
    .map((t) => ({
      id: t.id,
      ...(t.value_name?.trim() ? { value_name: t.value_name.trim() } : {}),
      ...(t.value_id ? { value_id: t.value_id } : {}),
    }));
}

function mapVariations(variations: MlVariation[] | undefined): MlListingVariationInput[] | undefined {
  if (!Array.isArray(variations) || variations.length === 0) return undefined;
  return variations.map((v) => ({
    attribute_combinations: (v.attribute_combinations ?? [])
      .filter((a) => a.id && a.value_name)
      .map((a) => ({
        id: a.id,
        value_name: a.value_name,
        ...(a.value_id ? { value_id: a.value_id } : {}),
      })),
    price: v.price,
    available_quantity: v.available_quantity,
    picture_ids: v.picture_ids,
  }));
}

function mapShipping(shipping: MlItemForTemplate["shipping"]): CreateMlListingShippingInput | undefined {
  if (!shipping) return undefined;
  const out: CreateMlListingShippingInput = {};
  if (typeof shipping.mode === "string") out.mode = shipping.mode;
  if (typeof shipping.local_pick_up === "boolean") out.local_pick_up = shipping.local_pick_up;
  if (typeof shipping.free_shipping === "boolean") out.free_shipping = shipping.free_shipping;
  return Object.keys(out).length > 0 ? out : undefined;
}

export async function buildTemplatePayloadFromMlItem(
  accountId: string,
  item: MlItemForTemplate,
  description: string,
): Promise<ListingTemplatePayload> {
  const pictureSources = (item.pictures ?? [])
    .map((p) => p.secure_url ?? p.url ?? "")
    .filter((url) => url.length > 0);
  const pictureIds = (item.pictures ?? [])
    .map((p) => p.id ?? "")
    .filter((id) => id.length > 0);
  const condition = item.condition === "used" ? "used" : "new";
  const title = item.title?.trim() || item.id;
  const saleTerms = mapSaleTerms(item.sale_terms);
  const shipping = mapShipping(item.shipping);
  const variations = mapVariations(item.variations);
  const attributes = await resolveTemplateAttributes(accountId, item);

  const familyId =
    item.family_id != null && String(item.family_id).trim() ? String(item.family_id).trim() : undefined;

  return {
    title,
    ...(familyId ? { familyId } : {}),
    familyName: item.family_name?.trim() || title,
    categoryId: item.category_id,
    price: item.price,
    availableQuantity: item.available_quantity,
    condition,
    listingTypeId: item.listing_type_id,
    pictures: pictureIds,
    pictureSources,
    attributes,
    description: description.trim() || undefined,
    ...(saleTerms.length ? { saleTerms } : {}),
    ...(shipping ? { shipping } : {}),
    ...(variations?.length ? { variations } : {}),
    videoId: item.video_id ?? null,
    sourcePermalink: item.permalink,
    domainId: item.domain_id ?? null,
  };
}

export function templatePayloadToCreateInput(payload: ListingTemplatePayload): CreateMlListingInput {
  return {
    title: payload.title,
    familyName: payload.familyName,
    categoryId: payload.categoryId,
    price: payload.price,
    availableQuantity: payload.availableQuantity,
    condition: payload.condition,
    listingTypeId: payload.listingTypeId,
    pictures: payload.pictures ?? [],
    pictureSources: payload.pictureSources?.length ? payload.pictureSources : undefined,
    attributes: payload.attributes ?? [],
    description: payload.description,
    saleTerms: payload.saleTerms,
    shipping: payload.shipping,
    variations: payload.variations,
    videoId: payload.videoId ?? null,
  };
}

export async function upsertListingTemplateFromMlItem(params: {
  userId: string;
  accountId: string;
  productId?: string | null;
  item: MlItemForTemplate;
  description: string;
}): Promise<string> {
  const { userId, accountId, productId, item, description } = params;
  const db = getDb();
  const payload = await buildTemplatePayloadFromMlItem(accountId, item, description);
  const isFull = itemIsMlFull(item);
  const isCatalog = item.catalog_listing === true;
  const hasVariations = Array.isArray(item.variations) && item.variations.length > 0;
  const now = new Date();

  const values = {
    userId,
    sourceAccountId: accountId,
    sourceProductId: productId ?? null,
    sourceMlItemId: item.id,
    name: payload.title,
    thumbnail: item.thumbnail ?? payload.pictureSources[0] ?? null,
    categoryId: payload.categoryId,
    listingTypeId: payload.listingTypeId,
    condition: payload.condition,
    sourceStatus: item.status ?? null,
    isFull,
    isCatalog,
    hasVariations,
    payloadJson: payload,
    lastSyncedAt: now,
    updatedAt: now,
  };

  const [row] = await db
    .insert(listingTemplatesTable)
    .values(values)
    .onConflictDoUpdate({
      target: [
        listingTemplatesTable.userId,
        listingTemplatesTable.sourceAccountId,
        listingTemplatesTable.sourceMlItemId,
      ],
      set: {
        sourceProductId: values.sourceProductId,
        name: values.name,
        thumbnail: values.thumbnail,
        categoryId: values.categoryId,
        listingTypeId: values.listingTypeId,
        condition: values.condition,
        sourceStatus: values.sourceStatus,
        isFull: values.isFull,
        isCatalog: values.isCatalog,
        hasVariations: values.hasVariations,
        payloadJson: values.payloadJson,
        lastSyncedAt: values.lastSyncedAt,
        updatedAt: values.updatedAt,
      },
    })
    .returning({ id: listingTemplatesTable.id });

  return row.id;
}

async function fetchMlItemForTemplate(accountId: string, mlItemId: string): Promise<MlItemForTemplate> {
  return ml.get<MlItemForTemplate>(
    accountId,
    `/items/${encodeURIComponent(mlItemId)}?include_attributes=all&include_internal_attributes=true`,
  );
}

/** Completa o payload salvo com a ficha técnica da categoria (campos secundários vazios inclusive). */
export async function hydrateListingTemplatePayloadForDisplay(
  accountId: string,
  payload: ListingTemplatePayload,
  sourceMlItemId?: string | null,
): Promise<ListingTemplatePayload> {
  try {
    if (sourceMlItemId) {
      const item = await fetchMlItemForTemplate(accountId, sourceMlItemId);
      const live = await resolveTemplateAttributes(accountId, item);
      const storedById = new Map((payload.attributes ?? []).map((a) => [a.id, a]));
      const attributes = live.map((attr) => {
        const stored = storedById.get(attr.id);
        if (!stored) return attr;
        return {
          ...attr,
          value_name: stored.value_name?.trim() ? stored.value_name : attr.value_name,
          ...(stored.value_id || attr.value_id
            ? { value_id: stored.value_id || attr.value_id }
            : {}),
        };
      });
      const used = new Set(attributes.map((a) => a.id));
      for (const stored of payload.attributes ?? []) {
        if (!used.has(stored.id)) attributes.push(stored);
      }
      return {
        ...payload,
        attributes,
        domainId: item.domain_id ?? payload.domainId,
      };
    }

    if (!payload.categoryId) return payload;
    let categoryAttrs = await getTechnicalSpecsInputAttributes(
      accountId,
      payload.categoryId,
      payload.domainId,
    );
    if (categoryAttrs.length === 0) {
      categoryAttrs = await getCategoryAttributes(accountId, payload.categoryId);
    }
    if (categoryAttrs.length === 0) return payload;
    return {
      ...payload,
      attributes: mergeTemplateAttributes(categoryAttrs, payload.attributes ?? []),
    };
  } catch (err) {
    logger.warn({ err, accountId, sourceMlItemId }, "Failed to hydrate listing template attributes");
    return payload;
  }
}

export async function syncListingTemplateForProduct(params: {
  userId: string;
  accountId: string;
  productId: string;
  mlItemId: string;
}): Promise<string> {
  const item = await fetchMlItemForTemplate(params.accountId, params.mlItemId);
  const description = await getMlItemDescription(params.accountId, params.mlItemId);
  return upsertListingTemplateFromMlItem({
    userId: params.userId,
    accountId: params.accountId,
    productId: params.productId,
    item,
    description,
  });
}

export type SyncListingTemplatesResult = {
  synced: number;
  failed: number;
  errors: Array<{ mlItemId: string; message: string }>;
};

async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;

  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/** Busca todos os anúncios da conta no banco e grava/atualiza modelos com campos completos do ML. */
export async function syncListingTemplatesForAccount(
  accountId: string,
  userId: string,
): Promise<SyncListingTemplatesResult> {
  const db = getDb();
  const products = await db
    .select({
      id: productsTable.id,
      mlItemId: productsTable.mlItemId,
    })
    .from(productsTable)
    .where(eq(productsTable.accountId, accountId));

  const result: SyncListingTemplatesResult = { synced: 0, failed: 0, errors: [] };

  if (products.length === 0) return result;

  logger.info({ accountId, count: products.length }, "Starting listing templates sync");

  await mapPool(products, TEMPLATE_SYNC_CONCURRENCY, async (product) => {
    if (!product.mlItemId) {
      return;
    }
    try {
      await syncListingTemplateForProduct({
        userId,
        accountId,
        productId: product.id,
        mlItemId: product.mlItemId,
      });
      result.synced += 1;
    } catch (err) {
      result.failed += 1;
      const message = err instanceof Error ? err.message : "Unknown error";
      result.errors.push({ mlItemId: product.mlItemId, message });
      logger.warn(
        { err, accountId, mlItemId: product.mlItemId },
        "Failed to sync listing template",
      );
    }
  });

  logger.info(
    { accountId, synced: result.synced, failed: result.failed },
    "Listing templates sync complete",
  );
  return result;
}

export async function syncListingTemplatesForUser(userId: string): Promise<{
  accounts: number;
  synced: number;
  failed: number;
}> {
  const db = getDb();
  const accounts = await db
    .select({ id: accountsTable.id, platform: accountsTable.platform })
    .from(accountsTable)
    .where(
      and(
        eq(accountsTable.userId, userId),
        or(eq(accountsTable.isActive, true), eq(accountsTable.platform, "amazon"))!,
      ),
    );

  let synced = 0;
  let failed = 0;
  for (const account of accounts) {
    const result = await syncListingTemplatesForAccount(account.id, userId);
    synced += result.synced;
    failed += result.failed;
  }
  return { accounts: accounts.length, synced, failed };
}

export function serializeListingTemplate(
  row: typeof listingTemplatesTable.$inferSelect,
  options?: { includePayload?: boolean; sku?: string | null },
) {
  const base = {
    id: row.id,
    userId: row.userId,
    sourceAccountId: row.sourceAccountId,
    sourceProductId: row.sourceProductId,
    sourceMlItemId: row.sourceMlItemId,
    sku: options?.sku ?? null,
    name: row.name,
    thumbnail: row.thumbnail,
    categoryId: row.categoryId,
    listingTypeId: row.listingTypeId,
    condition: row.condition,
    sourceStatus: row.sourceStatus,
    isFull: row.isFull,
    isCatalog: row.isCatalog,
    hasVariations: row.hasVariations,
    lastSyncedAt: row.lastSyncedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  if (options?.includePayload) {
    return { ...base, payload: row.payloadJson as ListingTemplatePayload };
  }
  return base;
}

export async function listListingTemplatesForUser(params: {
  userId: string;
  accountId?: string;
  search?: string;
  page?: number;
  limit?: number;
}) {
  const db = getDb();
  const page = Math.max(1, params.page ?? 1);
  const limit = Math.min(100, Math.max(1, params.limit ?? 20));
  const offset = (page - 1) * limit;

  const conditions = [eq(listingTemplatesTable.userId, params.userId)];
  if (params.accountId) {
    conditions.push(eq(listingTemplatesTable.sourceAccountId, params.accountId));
  }
  if (params.search?.trim()) {
    // Mesma lógica de /products: várias palavras = AND; cada token casa título, MLB ou SKU.
    const tokens = params.search
      .trim()
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    for (const token of tokens) {
      const pat = `%${escapeIlikePattern(token)}%`;
      conditions.push(
        sql`(
          coalesce(${listingTemplatesTable.name}, '') ILIKE ${pat} ESCAPE '\\'
          OR coalesce(${listingTemplatesTable.sourceMlItemId}, '') ILIKE ${pat} ESCAPE '\\'
          OR coalesce(${listingTemplatesTable.payloadJson}::text, '') ILIKE ${pat} ESCAPE '\\'
          OR coalesce(${productsTable.sku}, '') ILIKE ${pat} ESCAPE '\\'
          OR coalesce(${productsTable.title}, '') ILIKE ${pat} ESCAPE '\\'
          OR coalesce(${productsTable.variationsJson}::text, '') ILIKE ${pat} ESCAPE '\\'
        )`,
      );
    }
  }

  const where = and(...conditions);

  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(listingTemplatesTable)
    .leftJoin(
      productsTable,
      eq(listingTemplatesTable.sourceProductId, productsTable.id),
    )
    .where(where);

  const rows = await db
    .select({
      template: listingTemplatesTable,
      sku: productsTable.sku,
    })
    .from(listingTemplatesTable)
    .leftJoin(
      productsTable,
      eq(listingTemplatesTable.sourceProductId, productsTable.id),
    )
    .where(where)
    .orderBy(desc(listingTemplatesTable.updatedAt))
    .limit(limit)
    .offset(offset);

  return {
    data: rows.map((row) => serializeListingTemplate(row.template, { sku: row.sku })),
    pagination: {
      page,
      limit,
      total: countRow?.count ?? 0,
      totalPages: Math.max(1, Math.ceil((countRow?.count ?? 0) / limit)),
    },
  };
}

export async function getListingTemplateForUser(userId: string, templateId: string) {
  const db = getDb();
  const [row] = await db
    .select({
      template: listingTemplatesTable,
      sku: productsTable.sku,
    })
    .from(listingTemplatesTable)
    .leftJoin(productsTable, eq(listingTemplatesTable.sourceProductId, productsTable.id))
    .where(and(eq(listingTemplatesTable.id, templateId), eq(listingTemplatesTable.userId, userId)))
    .limit(1);
  return row ?? null;
}

export type ListingTemplateFamilyMember = {
  templateId: string | null;
  productId: string | null;
  mlItemId: string;
  name: string;
  sku: string | null;
  thumbnail: string | null;
  isCurrent: boolean;
  isCatalog: boolean;
  isFull: boolean;
};

export type ListingTemplateFamily = {
  familyId: string | null;
  familyName: string | null;
  members: ListingTemplateFamilyMember[];
};

type MlFamilyPayload = {
  family_id?: string | number | null;
  id?: string | number | null;
  name?: string | null;
  family_name?: string | null;
  user_products_ids?: string[] | null;
  user_products?: Array<{ id?: string | null; user_product_id?: string | null }> | null;
};

type MlUserProductFamily = {
  family_id?: string | number | null;
  family_name?: string | null;
};

type MlItemIdSearch = {
  results?: string[];
  paging?: { total?: number; limit?: number; offset?: number };
};

function siteIdFromMlItemId(itemId: string): string {
  const site = itemId.slice(0, 3).toUpperCase();
  return /^ML[A-Z]$/.test(site) ? site : "MLB";
}

function payloadFamilyMeta(payload: unknown): { familyId: string; familyName: string } {
  const row = payload as { familyId?: unknown; familyName?: unknown } | null;
  const familyId = row && typeof row.familyId === "string" ? row.familyId.trim() : "";
  const familyName = row && typeof row.familyName === "string" ? row.familyName.trim() : "";
  return { familyId, familyName };
}

function collectUserProductIds(family: MlFamilyPayload): string[] {
  const fromList = (family.user_products_ids ?? []).map((id) => id.trim()).filter(Boolean);
  const fromObjects = (family.user_products ?? [])
    .map((row) => (row.id ?? row.user_product_id ?? "").trim())
    .filter(Boolean);
  return [...new Set([...fromList, ...fromObjects])];
}

async function searchItemIdsByUserProducts(
  accountId: string,
  sellerId: string,
  userProductIds: string[],
): Promise<string[]> {
  const found = new Set<string>();
  const chunkSize = 15;
  for (let i = 0; i < userProductIds.length; i += chunkSize) {
    const chunk = userProductIds.slice(i, i + chunkSize);
    let offset = 0;
    for (let page = 0; page < 8; page++) {
      const path =
        `/users/${encodeURIComponent(sellerId)}/items/search` +
        `?user_product_id=${chunk.join(",")}` +
        `&status=active,paused,under_review,inactive&limit=50&offset=${offset}`;
      const search = await ml.get<MlItemIdSearch>(accountId, path);
      const ids = search.results ?? [];
      for (const id of ids) {
        if (id) found.add(id);
      }
      const total = search.paging?.total ?? ids.length;
      offset += ids.length || 50;
      if (ids.length === 0 || offset >= total) break;
    }
  }
  return [...found];
}

async function resolveFamilyListingIds(
  accountId: string,
  sellerId: string | null,
  item: MlItemForTemplate,
): Promise<{ familyId: string | null; familyName: string | null; itemIds: string[] }> {
  let familyId =
    item.family_id != null && String(item.family_id).trim() ? String(item.family_id).trim() : null;
  let familyName = item.family_name?.trim() || null;
  const itemIds = new Set<string>([item.id]);

  if (!familyId && item.user_product_id) {
    try {
      const up = await ml.get<MlUserProductFamily>(
        accountId,
        `/user-products/${encodeURIComponent(item.user_product_id)}`,
      );
      if (up.family_id != null && String(up.family_id).trim()) familyId = String(up.family_id).trim();
      if (!familyName && up.family_name?.trim()) familyName = up.family_name.trim();
    } catch (err) {
      logger.warn(
        { err, accountId, userProductId: item.user_product_id },
        "Listing template family: user product lookup failed",
      );
    }
  }

  if (!familyId || !sellerId) {
    return { familyId, familyName, itemIds: [...itemIds] };
  }

  try {
    const siteId = siteIdFromMlItemId(item.id);
    const family = await ml.get<MlFamilyPayload>(
      accountId,
      `/sites/${siteId}/user-products-families/${encodeURIComponent(familyId)}`,
    );
    if (!familyName) familyName = family.family_name?.trim() || family.name?.trim() || null;
    const upIds = collectUserProductIds(family);
    if (upIds.length > 0) {
      const ids = await searchItemIdsByUserProducts(accountId, sellerId, upIds);
      for (const id of ids) itemIds.add(id);
    }
  } catch (err) {
    logger.warn({ err, accountId, familyId }, "Listing template family: family lookup failed");
  }

  return { familyId, familyName, itemIds: [...itemIds] };
}

export async function listListingTemplateFamily(
  userId: string,
  templateId: string,
): Promise<ListingTemplateFamily | null> {
  const found = await getListingTemplateForUser(userId, templateId);
  if (!found) return null;

  const template = found.template;
  const accountId = template.sourceAccountId;
  const currentMlItemId = template.sourceMlItemId;
  const stored = payloadFamilyMeta(template.payloadJson);

  let familyId = stored.familyId || null;
  let familyName = stored.familyName || null;
  const itemIds = new Set<string>([currentMlItemId]);

  if (accountId) {
    try {
      const db = getDb();
      const [account] = await db
        .select({ mlUserId: accountsTable.mlUserId })
        .from(accountsTable)
        .where(eq(accountsTable.id, accountId))
        .limit(1);
      const item = await fetchMlItemForTemplate(accountId, currentMlItemId);
      const resolved = await resolveFamilyListingIds(accountId, account?.mlUserId ?? null, item);
      if (resolved.familyId) familyId = resolved.familyId;
      if (resolved.familyName) familyName = resolved.familyName;
      for (const id of resolved.itemIds) itemIds.add(id);
    } catch (err) {
      logger.warn(
        { err, templateId, mlItemId: currentMlItemId },
        "Listing template family: source item lookup failed",
      );
    }
  }

  const db = getDb();
  const templateRows = accountId
    ? await db
        .select({
          id: listingTemplatesTable.id,
          sourceMlItemId: listingTemplatesTable.sourceMlItemId,
          sourceProductId: listingTemplatesTable.sourceProductId,
          name: listingTemplatesTable.name,
          thumbnail: listingTemplatesTable.thumbnail,
          isCatalog: listingTemplatesTable.isCatalog,
          isFull: listingTemplatesTable.isFull,
          payloadJson: listingTemplatesTable.payloadJson,
          sku: productsTable.sku,
        })
        .from(listingTemplatesTable)
        .leftJoin(productsTable, eq(listingTemplatesTable.sourceProductId, productsTable.id))
        .where(
          and(eq(listingTemplatesTable.userId, userId), eq(listingTemplatesTable.sourceAccountId, accountId)),
        )
    : [];

  if (itemIds.size <= 1 && (familyId || familyName)) {
    const wantedName = familyName?.toLowerCase() ?? "";
    for (const row of templateRows) {
      const meta = payloadFamilyMeta(row.payloadJson);
      const sameId = !!familyId && meta.familyId === familyId;
      const sameName = !!wantedName && meta.familyName.toLowerCase() === wantedName;
      if (sameId || sameName) itemIds.add(row.sourceMlItemId);
    }
  }

  const ids = [...itemIds];
  const productRows =
    accountId && ids.length > 0
      ? await db
          .select({
            id: productsTable.id,
            mlItemId: productsTable.mlItemId,
            title: productsTable.title,
            sku: productsTable.sku,
            thumbnail: productsTable.thumbnail,
            catalogListing: productsTable.catalogListing,
            isFull: productsTable.isFull,
          })
          .from(productsTable)
          .where(and(eq(productsTable.accountId, accountId), inArray(productsTable.mlItemId, ids)))
      : [];

  const templateByItem = new Map(templateRows.map((row) => [row.sourceMlItemId, row]));
  const productByItem = new Map(
    productRows.filter((row) => row.mlItemId).map((row) => [row.mlItemId as string, row]),
  );

  const members: ListingTemplateFamilyMember[] = [];
  for (const mlItemId of ids) {
    const sibling = templateByItem.get(mlItemId);
    const product = productByItem.get(mlItemId);
    const isCurrent = mlItemId === currentMlItemId;
    if (!sibling && !product && !isCurrent) continue;
    members.push({
      templateId: sibling?.id ?? (isCurrent ? template.id : null),
      productId: sibling?.sourceProductId ?? product?.id ?? (isCurrent ? template.sourceProductId : null),
      mlItemId,
      name: sibling?.name ?? product?.title ?? (isCurrent ? template.name : mlItemId),
      sku: sibling?.sku ?? product?.sku ?? (isCurrent ? found.sku : null),
      thumbnail: sibling?.thumbnail ?? product?.thumbnail ?? (isCurrent ? template.thumbnail : null),
      isCurrent,
      isCatalog: sibling?.isCatalog ?? product?.catalogListing ?? (isCurrent ? template.isCatalog : false),
      isFull: sibling?.isFull ?? product?.isFull ?? (isCurrent ? template.isFull : false),
    });
  }

  members.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    return a.name.localeCompare(b.name, "pt");
  });

  return { familyId, familyName, members };
}

export async function deleteListingTemplateForUser(userId: string, templateId: string): Promise<boolean> {
  const db = getDb();
  const deleted = await db
    .delete(listingTemplatesTable)
    .where(and(eq(listingTemplatesTable.id, templateId), eq(listingTemplatesTable.userId, userId)))
    .returning({ id: listingTemplatesTable.id });
  return deleted.length > 0;
}

export async function publishListingTemplate(params: {
  userId: string;
  templateId: string;
  targetAccountId: string;
  overrides?: Partial<CreateMlListingInput>;
}): Promise<{ itemId: string; productId: string }> {
  const db = getDb();
  const found = await getListingTemplateForUser(params.userId, params.templateId);
  if (!found) {
    throw new MlListingError("Modelo de anúncio não encontrado.", "TEMPLATE_NOT_FOUND");
  }
  const template = found.template;

  const [account] = await db
    .select({ id: accountsTable.id })
    .from(accountsTable)
    .where(
      and(
        eq(accountsTable.id, params.targetAccountId),
        eq(accountsTable.userId, params.userId),
        eq(accountsTable.isActive, true),
      ),
    )
    .limit(1);

  if (!account) {
    throw new MlListingError("Conta de destino não encontrada.", "ACCOUNT_NOT_FOUND");
  }

  if (template.isCatalog) {
    throw new MlListingError(
      "Modelos de catálogo compartilhado não podem ser publicados automaticamente. Use um anúncio tradicional.",
      "CATALOG_LISTING",
    );
  }

  const payload = template.payloadJson as ListingTemplatePayload;
  const input: CreateMlListingInput = {
    ...templatePayloadToCreateInput(payload),
    ...params.overrides,
  };

  // Prefer public URLs so pictures work across accounts.
  if (input.pictureSources?.length) {
    input.pictures = [];
  }

  // Full (Fulfillment) templates are content-only: publish as a traditional listing,
  // never carry over fulfillment shipping to the new item.
  if (template.isFull) {
    delete input.shipping;
  }

  const created = await createMlItem(params.targetAccountId, input);
  const productId = await upsertProductFromMlItem(params.targetAccountId, created);
  return { itemId: created.id, productId };
}

export const LISTING_TEMPLATE_PROPAGATE_FIELDS = [
  "title",
  "familyName",
  "price",
  "pictures",
  "description",
  "attributes",
  "saleTerms",
  "videoId",
  "condition",
  "listingTypeId",
  "categoryId",
] as const;

export type ListingTemplatePropagateField = (typeof LISTING_TEMPLATE_PROPAGATE_FIELDS)[number];

export type ListingTemplateSkuTargets = {
  total: number;
  full: number;
  traditional: number;
  closed: number;
};

export type PropagateListingTemplateResultItem = {
  productId: string;
  mlItemId: string;
  accountId: string;
  accountLabel: string | null;
  isFull: boolean;
  status: "updated" | "skipped" | "failed";
  reason: string | null;
};

export type PropagateListingTemplateResult = {
  sku: string;
  fields: ListingTemplatePropagateField[];
  attributeIds: string[];
  saleTermIds: string[];
  updated: number;
  skipped: number;
  failed: number;
  results: PropagateListingTemplateResultItem[];
};

const PROPAGATE_CONCURRENCY = 3;
const PROPAGATE_RETRY_MAX = 3;
const PROPAGATE_RETRY_BASE_MS = 400;

function sleepMs(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function isRetryablePropagateError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /429|503|ECONNRESET|ETIMEDOUT|timeout|temporar/i.test(msg);
}

function normalizePropagateFields(fields: string[]): ListingTemplatePropagateField[] {
  const allowed = new Set<string>(LISTING_TEMPLATE_PROPAGATE_FIELDS);
  const unique: ListingTemplatePropagateField[] = [];
  for (const raw of fields) {
    if (!allowed.has(raw)) continue;
    const field = raw as ListingTemplatePropagateField;
    if (!unique.includes(field)) unique.push(field);
  }
  return unique;
}

function normalizeIdList(ids: string[] | undefined): string[] | undefined {
  if (!Array.isArray(ids)) return undefined;
  const unique: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (!id) continue;
    if (!unique.some((x) => x.toLowerCase() === id.toLowerCase())) unique.push(id);
  }
  return unique;
}

function filterAttrsByIds(
  rows: MlListingAttributeInput[],
  ids: string[],
): MlListingAttributeInput[] {
  const wanted = new Set(ids.map((id) => id.toLowerCase()));
  return rows.filter((row) => wanted.has(row.id.toLowerCase()));
}

function asAttributeInputs(rows: unknown): MlListingAttributeInput[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((a): a is Record<string, unknown> => !!a && typeof a === "object")
    .filter((a) => typeof a.id === "string" && a.id)
    .map((a) => ({
      id: a.id as string,
      value_name:
        typeof a.value_name === "string"
          ? a.value_name
          : typeof a.valueName === "string"
            ? a.valueName
            : "",
      ...(typeof a.value_id === "string" && a.value_id
        ? { value_id: a.value_id }
        : typeof a.valueId === "string" && a.valueId
          ? { value_id: a.valueId }
          : {}),
    }))
    .filter((a) => a.value_name.trim() || a.value_id);
}

function mergeTemplatePayload(
  current: ListingTemplatePayload,
  overrides?: Partial<CreateMlListingInput>,
): ListingTemplatePayload {
  if (!overrides) return current;
  return {
    ...current,
    ...overrides,
    pictures: overrides.pictures ?? current.pictures,
    pictureSources: overrides.pictureSources ?? current.pictureSources,
    attributes: overrides.attributes ?? current.attributes,
    saleTerms: overrides.saleTerms ?? current.saleTerms,
    shipping: overrides.shipping ?? current.shipping,
    variations: overrides.variations ?? current.variations,
  };
}

export async function resolveTemplateSku(params: {
  userId: string;
  template: typeof listingTemplatesTable.$inferSelect;
  joinedSku?: string | null;
}): Promise<string | null> {
  if (params.joinedSku?.trim()) return params.joinedSku.trim();
  const db = getDb();
  if (params.template.sourceProductId) {
    const [product] = await db
      .select({ sku: productsTable.sku })
      .from(productsTable)
      .innerJoin(accountsTable, eq(productsTable.accountId, accountsTable.id))
      .where(
        and(
          eq(productsTable.id, params.template.sourceProductId),
          eq(accountsTable.userId, params.userId),
        ),
      )
      .limit(1);
    if (product?.sku?.trim()) return product.sku.trim();
  }
  if (params.template.sourceMlItemId && params.template.sourceAccountId) {
    const [product] = await db
      .select({ sku: productsTable.sku })
      .from(productsTable)
      .innerJoin(accountsTable, eq(productsTable.accountId, accountsTable.id))
      .where(
        and(
          eq(productsTable.mlItemId, params.template.sourceMlItemId),
          eq(productsTable.accountId, params.template.sourceAccountId),
          eq(accountsTable.userId, params.userId),
        ),
      )
      .limit(1);
    if (product?.sku?.trim()) return product.sku.trim();
  }
  return null;
}

type MlSkuListingTarget = {
  productId: string;
  mlItemId: string;
  accountId: string;
  accountLabel: string | null;
  isFull: boolean;
  hasVariations: boolean;
  status: string | null;
  categoryId: string | null;
};

async function listMlListingsBySku(userId: string, sku: string): Promise<MlSkuListingTarget[]> {
  const db = getDb();
  const rows = await db
    .select({
      productId: productsTable.id,
      mlItemId: productsTable.mlItemId,
      accountId: productsTable.accountId,
      accountLabel: accountsTable.mlNickname,
      isFull: productsTable.isFull,
      variationsJson: productsTable.variationsJson,
      status: productsTable.status,
      categoryId: productsTable.mlCategoryId,
    })
    .from(productsTable)
    .innerJoin(accountsTable, eq(productsTable.accountId, accountsTable.id))
    .where(
      and(
        eq(accountsTable.userId, userId),
        eq(accountsTable.isActive, true),
        or(eq(accountsTable.platform, "mercadolivre"), sql`${accountsTable.platform} is null`)!,
        productsMatchSellerSkuIncludingVariations(sku),
      ),
    );

  return rows
    .filter((row): row is typeof row & { mlItemId: string } => Boolean(row.mlItemId))
    .map((row) => ({
      productId: row.productId,
      mlItemId: row.mlItemId,
      accountId: row.accountId,
      accountLabel: row.accountLabel,
      isFull: row.isFull,
      hasVariations: Array.isArray(row.variationsJson) && row.variationsJson.length > 0,
      status: row.status,
      categoryId: row.categoryId,
    }));
}

export async function summarizeMlSkuTargets(
  userId: string,
  sku: string,
): Promise<ListingTemplateSkuTargets> {
  const listings = await listMlListingsBySku(userId, sku);
  let full = 0;
  let traditional = 0;
  let closed = 0;
  for (const listing of listings) {
    if (listing.status === "closed") {
      closed += 1;
      continue;
    }
    if (listing.isFull) full += 1;
    else traditional += 1;
  }
  return {
    total: listings.length,
    full,
    traditional,
    closed,
  };
}

function errorMessage(err: unknown): string {
  if (err instanceof MlListingError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return "Falha ao atualizar o anúncio no Mercado Livre.";
}

async function buildPropagatePatch(params: {
  accountId: string;
  categoryId: string | null;
  payload: ListingTemplatePayload;
  fields: ListingTemplatePropagateField[];
  attributeIds?: string[];
  saleTermIds?: string[];
  hasVariations: boolean;
}): Promise<{ patch: UpdateMlListingInput; notes: string[] }> {
  const notes: string[] = [];
  const patch: UpdateMlListingInput = {};

  if (params.fields.includes("title")) {
    patch.title = params.payload.title.trim();
  }
  if (params.fields.includes("familyName")) {
    patch.familyName = (params.payload.familyName ?? params.payload.title).trim();
  }

  if (params.fields.includes("price")) {
    if (params.hasVariations) {
      notes.push("Preço não aplicado: anúncio com variações (preço por variação).");
    } else if (typeof params.payload.price === "number" && params.payload.price > 0) {
      patch.price = params.payload.price;
    }
  }

  if (params.fields.includes("pictures")) {
    const sources = (params.payload.pictureSources ?? []).map((u) => u.trim()).filter(Boolean);
    if (sources.length > 0) {
      patch.pictureSources = sources;
    } else {
      notes.push("Fotos ignoradas: o modelo não tem URLs públicas.");
    }
  }

  if (params.fields.includes("description")) {
    patch.description = params.payload.description?.trim() ?? "";
  }

  const applyAllAttributes = params.fields.includes("attributes") && params.attributeIds === undefined;
  const selectedAttrIds = params.attributeIds ?? [];
  if (applyAllAttributes || selectedAttrIds.length > 0) {
    const raw = asAttributeInputs(params.payload.attributes);
    const filtered = applyAllAttributes ? raw : filterAttrsByIds(raw, selectedAttrIds);
    if (filtered.length === 0) {
      notes.push("Nenhum atributo selecionado pôde ser aplicado.");
    } else {
      const categoryId = params.categoryId || params.payload.categoryId || "";
      patch.attributes = await sanitizeAttributesForCreate(params.accountId, categoryId, filtered, {
        keepUnknownIds: true,
        hasVariations: params.hasVariations,
      });
    }
  }

  const applyAllSaleTerms = params.fields.includes("saleTerms") && params.saleTermIds === undefined;
  const selectedSaleIds = params.saleTermIds ?? [];
  if (applyAllSaleTerms || selectedSaleIds.length > 0) {
    const raw = asAttributeInputs(params.payload.saleTerms).filter((t) =>
      WRITABLE_SALE_TERM_IDS.has(t.id),
    );
    const filtered = applyAllSaleTerms ? raw : filterAttrsByIds(raw, selectedSaleIds);
    if (filtered.length === 0) {
      notes.push("Nenhuma condição de venda selecionada pôde ser aplicada.");
    } else {
      patch.saleTerms = filtered;
    }
  }

  if (params.fields.includes("videoId")) {
    patch.videoId = params.payload.videoId?.trim() ? params.payload.videoId.trim() : null;
  }
  if (params.fields.includes("condition") && (params.payload.condition === "new" || params.payload.condition === "used")) {
    patch.condition = params.payload.condition;
  }
  if (params.fields.includes("listingTypeId") && params.payload.listingTypeId) {
    patch.listingTypeId = params.payload.listingTypeId;
  }
  if (params.fields.includes("categoryId") && params.payload.categoryId) {
    patch.categoryId = params.payload.categoryId;
  }

  return { patch, notes };
}

async function applyPropagatePatch(
  accountId: string,
  mlItemId: string,
  patch: UpdateMlListingInput,
  isFull: boolean,
): Promise<void> {
  const putOnce = async (input: UpdateMlListingInput) => {
    await updateMlItem(accountId, mlItemId, input, { isFull, omitStock: true });
  };

  let working = { ...patch };
  try {
    await putOnce(working);
    return;
  } catch (firstErr) {
    const blockedIds = extractBlockedFieldIdsFromMlError(firstErr);
    if (blockedIds.length === 0) throw firstErr;
    const blocked = new Set(blockedIds);
    working = {
      ...working,
      attributes: working.attributes?.filter((a) => !blocked.has(a.id)),
      saleTerms: working.saleTerms?.filter((t) => !blocked.has(t.id)),
    };
    logger.warn(
      { accountId, mlItemId, blockedIds },
      "Listing template propagate: retrying without blocked ML fields",
    );
    await putOnce(working);
  }
}

export async function propagateListingTemplate(params: {
  userId: string;
  templateId: string;
  fields: string[];
  attributeIds?: string[];
  saleTermIds?: string[];
  overrides?: Partial<CreateMlListingInput>;
}): Promise<PropagateListingTemplateResult> {
  const attributeIds = normalizeIdList(params.attributeIds);
  const saleTermIds = normalizeIdList(params.saleTermIds);
  const requested = new Set(params.fields);
  const scalarFields = normalizePropagateFields(params.fields).filter(
    (field) => field !== "attributes" && field !== "saleTerms",
  );
  const applyAllAttributes = requested.has("attributes") && attributeIds === undefined;
  const applyAllSaleTerms = requested.has("saleTerms") && saleTermIds === undefined;
  const selectedAttributeIds = attributeIds ?? [];
  const selectedSaleTermIds = saleTermIds ?? [];

  if (
    scalarFields.length === 0 &&
    !applyAllAttributes &&
    selectedAttributeIds.length === 0 &&
    !applyAllSaleTerms &&
    selectedSaleTermIds.length === 0
  ) {
    throw new MlListingError(
      "Selecione ao menos um campo para espelhar (estoque não é alterado).",
      "MISSING_FIELDS",
    );
  }

  const fields: ListingTemplatePropagateField[] = [...scalarFields];
  if (applyAllAttributes || selectedAttributeIds.length > 0) fields.push("attributes");
  if (applyAllSaleTerms || selectedSaleTermIds.length > 0) fields.push("saleTerms");

  const found = await getListingTemplateForUser(params.userId, params.templateId);
  if (!found) {
    throw new MlListingError("Modelo de anúncio não encontrado.", "TEMPLATE_NOT_FOUND");
  }

  const sku = await resolveTemplateSku({
    userId: params.userId,
    template: found.template,
    joinedSku: found.sku,
  });
  if (!sku) {
    throw new MlListingError(
      "Este modelo não tem SKU. Sincronize o anúncio de origem e tente de novo.",
      "MISSING_SKU",
    );
  }

  const currentPayload = found.template.payloadJson as ListingTemplatePayload;
  const payload = mergeTemplatePayload(currentPayload, params.overrides);

  const db = getDb();
  await db
    .update(listingTemplatesTable)
    .set({
      payloadJson: payload,
      name: payload.title || found.template.name,
      categoryId: payload.categoryId ?? found.template.categoryId,
      listingTypeId: payload.listingTypeId ?? found.template.listingTypeId,
      condition: payload.condition ?? found.template.condition,
      updatedAt: new Date(),
    })
    .where(eq(listingTemplatesTable.id, found.template.id));

  const listings = await listMlListingsBySku(params.userId, sku);
  const results = await mapPool(listings, PROPAGATE_CONCURRENCY, async (listing) => {
    const base: PropagateListingTemplateResultItem = {
      productId: listing.productId,
      mlItemId: listing.mlItemId,
      accountId: listing.accountId,
      accountLabel: listing.accountLabel,
      isFull: listing.isFull,
      status: "failed",
      reason: null,
    };

    if (listing.status === "closed") {
      return { ...base, status: "skipped" as const, reason: "Anúncio encerrado." };
    }

    let lastErr: unknown;
    for (let attempt = 0; attempt < PROPAGATE_RETRY_MAX; attempt++) {
      try {
        const { patch, notes } = await buildPropagatePatch({
          accountId: listing.accountId,
          categoryId: listing.categoryId,
          payload,
          fields,
          attributeIds: applyAllAttributes ? undefined : selectedAttributeIds,
          saleTermIds: applyAllSaleTerms ? undefined : selectedSaleTermIds,
          hasVariations: listing.hasVariations,
        });

        const hasBody =
          patch.title !== undefined ||
          patch.familyName !== undefined ||
          patch.price !== undefined ||
          patch.pictureSources !== undefined ||
          patch.pictures !== undefined ||
          patch.attributes !== undefined ||
          patch.description !== undefined ||
          patch.saleTerms !== undefined ||
          patch.videoId !== undefined ||
          patch.condition !== undefined ||
          patch.listingTypeId !== undefined ||
          patch.categoryId !== undefined;

        if (!hasBody) {
          return {
            ...base,
            status: "skipped" as const,
            reason: notes[0] ?? "Nenhum campo aplicável neste anúncio.",
          };
        }

        await applyPropagatePatch(listing.accountId, listing.mlItemId, patch, listing.isFull);

        try {
          const fresh = await ml.get<MlItem>(
            listing.accountId,
            `/items/${encodeURIComponent(listing.mlItemId)}`,
          );
          await upsertProductFromMlItem(listing.accountId, fresh);
        } catch (err) {
          logger.warn(
            { err, accountId: listing.accountId, mlItemId: listing.mlItemId },
            "Listing template propagate: item updated but local snapshot refresh failed",
          );
        }

        return {
          ...base,
          status: "updated" as const,
          reason: notes.length ? notes.join(" ") : null,
        };
      } catch (err) {
        lastErr = err;
        if (attempt === PROPAGATE_RETRY_MAX - 1 || !isRetryablePropagateError(err)) break;
        await sleepMs(PROPAGATE_RETRY_BASE_MS * 2 ** attempt);
      }
    }

    return { ...base, status: "failed" as const, reason: errorMessage(lastErr) };
  });

  return {
    sku,
    fields,
    attributeIds: selectedAttributeIds,
    saleTermIds: selectedSaleTermIds,
    updated: results.filter((r) => r.status === "updated").length,
    skipped: results.filter((r) => r.status === "skipped").length,
    failed: results.filter((r) => r.status === "failed").length,
    results,
  };
}
