import { getDb } from "./db";
import { accountsTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { logger } from "./logger";
import { sellerSkusEqual } from "./product-sku";
import { areaFromCall, resourceIdFromPath } from "./integration-error-log-pure";
import { recordIhubError } from "./integration-error-log";

const ML_BASE_URL = "https://api.mercadolibre.com";
const ML_AUTH_URL = "https://auth.mercadolivre.com.br";
const ML_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 3;

export function getMlAuthUrl(state: string, redirectUri?: string): string {
  const clientId = process.env.ML_CLIENT_ID;
  const resolvedRedirectUri = redirectUri ?? process.env.ML_REDIRECT_URI;
  if (!clientId || !resolvedRedirectUri) {
    throw new Error("ML_CLIENT_ID and ML_REDIRECT_URI must be set");
  }
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: resolvedRedirectUri,
    state,
  });
  return `${ML_AUTH_URL}/authorization?${params.toString()}`;
}

export async function exchangeCodeForTokens(code: string, redirectUri?: string): Promise<{
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user_id: number;
  token_type: string;
  scope: string;
}> {
  const clientId = process.env.ML_CLIENT_ID;
  const clientSecret = process.env.ML_CLIENT_SECRET;
  const resolvedRedirectUri = redirectUri ?? process.env.ML_REDIRECT_URI;
  if (!clientId || !clientSecret || !resolvedRedirectUri) {
    throw new Error("ML credentials not configured");
  }
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: resolvedRedirectUri,
  });
  const res = await fetch(`${ML_BASE_URL}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`ML token exchange failed: ${res.status} ${text}`);
  }
  return res.json() as Promise<{
    access_token: string;
    refresh_token: string;
    expires_in: number;
    user_id: number;
    token_type: string;
    scope: string;
  }>;
}

async function refreshAccessToken(accountId: string): Promise<string> {
  const db = getDb();
  const [account] = await db
    .select()
    .from(accountsTable)
    .where(eq(accountsTable.id, accountId));

  if (!account?.refreshToken) {
    throw new Error("No refresh token available");
  }

  const clientId = process.env.ML_CLIENT_ID;
  const clientSecret = process.env.ML_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("ML credentials not configured");
  }

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: account.refreshToken,
  });

  const res = await fetch(`${ML_BASE_URL}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!res.ok) {
    const text = await res.text();
    logger.warn({ accountId, status: res.status }, "ML token refresh failed");
    await db
      .update(accountsTable)
      .set({ isActive: false })
      .where(eq(accountsTable.id, accountId));
    throw new Error(`ML token refresh failed: ${res.status} ${text}`);
  }

  const data = (await res.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
  };

  const expiresAt = new Date(Date.now() + data.expires_in * 1000);
  await db
    .update(accountsTable)
    .set({
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      tokenExpiresAt: expiresAt,
    })
    .where(eq(accountsTable.id, accountId));

  return data.access_token;
}

/** OAuth access token for ML/MP API calls on behalf of a connected seller account. */
export async function getMlAccessToken(accountId: string): Promise<string> {
  return getValidToken(accountId);
}

async function getValidToken(accountId: string): Promise<string> {
  const db = getDb();
  const [account] = await db
    .select()
    .from(accountsTable)
    .where(eq(accountsTable.id, accountId));

  if (!account) throw new Error("Account not found");
  if (!account.isActive) throw new Error("Account is inactive");

  const fiveMinFromNow = new Date(Date.now() + 5 * 60 * 1000);
  if (!account.tokenExpiresAt || account.tokenExpiresAt < fiveMinFromNow) {
    return refreshAccessToken(accountId);
  }

  return account.accessToken!;
}

type MlFetchMeta<T> = { data: T; headers: Headers };

async function mlFetchMeta<T>(
  accountId: string,
  path: string,
  options: RequestInit = {},
  retries = MAX_RETRIES,
): Promise<MlFetchMeta<T>> {
  const token = await getValidToken(accountId);
  const url = path.startsWith("http") ? path : `${ML_BASE_URL}${path}`;

  let lastError: Error | null = null;
  let logged = false;
  const logFinal = (err: unknown) => {
    if (logged) return;
    logged = true;
    const method = typeof options.method === "string" ? options.method : "GET";
    const body = typeof options.body === "string" ? options.body : undefined;
    void recordIhubError({
      area: areaFromCall(path, body),
      route: `${method} ${path.split("?")[0]}`,
      accountId,
      resourceId: resourceIdFromPath(path),
      requestBody: body ?? null,
      error: err,
    });
  };

  for (let attempt = 0; attempt < retries; attempt++) {
    if (attempt > 0) {
      const delay = Math.min(1000 * Math.pow(2, attempt - 1), 30000);
      await new Promise((r) => setTimeout(r, delay));
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), ML_TIMEOUT_MS);

    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "Accept-Language": "pt-BR",
      };
      // DELETE/GET without a body: sending Content-Type: application/json makes some
      // ML endpoints (Flex opt-out) reject the request while parsing an empty body.
      if (options.body != null && options.body !== "") {
        headers["Content-Type"] = "application/json";
      }
      if (options.headers) {
        Object.assign(headers, options.headers as Record<string, string>);
      }

      const res = await fetch(url, {
        ...options,
        headers,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (res.status === 429) {
        lastError = new Error("Rate limited by Mercado Livre");
        continue;
      }

      if (!res.ok) {
        const text = await res.text();
        const error = new Error(`ML API ${res.status}: ${text}`) as Error & { noRetry?: boolean };
        if (res.status >= 400 && res.status < 500) error.noRetry = true;
        throw error;
      }

      if (res.status === 204) {
        return { data: undefined as T, headers: res.headers };
      }

      const text = await res.text();
      if (!text) {
        return { data: undefined as T, headers: res.headers };
      }

      return { data: JSON.parse(text) as T, headers: res.headers };
    } catch (err) {
      clearTimeout(timeoutId);
      const typed = err as Error & { noRetry?: boolean };
      if (typed.noRetry) {
        logFinal(typed);
        throw typed;
      }
      lastError = typed;
      if (typed.name === "AbortError") {
        lastError = new Error("ML API request timed out");
      }
      if (attempt === retries - 1) break;
    }
  }

  const failed = lastError ?? new Error("ML API request failed");
  logFinal(failed);
  throw failed;
}

async function mlFetch<T>(
  accountId: string,
  path: string,
  options: RequestInit = {},
  retries = MAX_RETRIES,
): Promise<T> {
  const { data } = await mlFetchMeta<T>(accountId, path, options, retries);
  return data;
}

export const ml = {
  get: <T>(accountId: string, path: string) =>
    mlFetch<T>(accountId, path, { method: "GET" }),

  getWithHeaders: <T>(accountId: string, path: string, extraHeaders: Record<string, string>) =>
    mlFetch<T>(accountId, path, { method: "GET", headers: extraHeaders }),

  post: <T>(accountId: string, path: string, body?: unknown) =>
    mlFetch<T>(accountId, path, {
      method: "POST",
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),

  put: <T>(accountId: string, path: string, body: unknown) =>
    mlFetch<T>(accountId, path, {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  getMeta: <T>(accountId: string, path: string) =>
    mlFetchMeta<T>(accountId, path, { method: "GET" }),

  putWithHeaders: <T>(
    accountId: string,
    path: string,
    body: unknown,
    extraHeaders: Record<string, string>,
  ) =>
    mlFetch<T>(accountId, path, {
      method: "PUT",
      body: JSON.stringify(body),
      headers: extraHeaders,
    }),

  delete: <T>(accountId: string, path: string) =>
    mlFetch<T>(accountId, path, { method: "DELETE" }),
};

export type MlUser = {
  id: number;
  nickname: string;
  email: string;
};

/** Item or variation attribute row (e.g. id SELLER_SKU, value_name = SKU). */
export type MlAttributeRow = {
  id?: string;
  name?: string;
  value_id?: string | null;
  value_name?: string | null;
  value_struct?: { number?: number | null; unit?: string | null } | null;
  values?: Array<{ id?: string | null; name?: string | null }> | null;
};

export type MlItem = {
  id: string;
  title: string;
  price: number;
  original_price?: number | null;
  /** Reference price before deals; often present when `price` is a promotional sale price. */
  base_price?: number | null;
  available_quantity: number;
  sold_quantity: number;
  status: string;
  listing_type_id: string;
  shipping: {
    logistic_type: string;
    /** Shipping-level tags — "self_service_in" signals Flex/Coleta logistics. */
    tags?: string[] | null;
    /** True when the buyer does not pay shipping. */
    free_shipping?: boolean | null;
  };
  seller_custom_field?: string | null;
  /** Root-level attributes on GET /items/{id} (SELLER_SKU for listings without variations). */
  attributes?: MlAttributeRow[] | null;
  thumbnail: string;
  pictures?: Array<{ id: string; secure_url?: string; url?: string }>;
  permalink: string;
  category_id: string;
  /** Catalog domain, e.g. MLB-HANDBAGS — used for technical_specs (secondary characteristics). */
  domain_id?: string | null;
  /** User Products family id — attributes may live here instead of only on the item. */
  user_product_id?: string | null;
  /** Groups the separate listings that Mercado Livre treats as variations of one product. */
  family_id?: string | number | null;
  family_name?: string | null;
  /** Present on GET /items — true for user products linked to Mercado Livre catalog. */
  catalog_listing?: boolean;
  /** Product video clip on the listing; null/absent when there is no clip. */
  video_id?: string | null;
  /** Fulfillment inventory id (Envios Full) — present when item is in Full. */
  inventory_id?: string | null;
  variations?: MlVariation[];
};

/**
 * Fallback list price from GET /items (not /prices) when syncing DB `original_price`.
 */
export function getMlOriginalListPrice(item: {
  price: number;
  original_price?: number | null;
  base_price?: number | null;
}): string | null {
  const sale = item.price;
  if (item.original_price != null && item.original_price > sale) {
    return item.original_price.toString();
  }
  if (item.base_price != null && item.base_price > sale) {
    return item.base_price.toString();
  }
  return null;
}

/** Row from GET https://api.mercadolibre.com/items/{ITEM_ID}/prices → `prices[]`. */
export type MlItemPriceRow = {
  id?: string;
  type?: string | null;
  amount?: number | null;
  regular_amount?: number | null;
  currency_id?: string | null;
  conditions?: {
    context_restrictions?: string[] | null;
    start_time?: string | null;
    end_time?: string | null;
  } | null;
};

export type MlItemPricesResponse = {
  id?: string;
  prices?: MlItemPriceRow[] | null;
};

function mlPriceRowAppliesToMarketplace(row: MlItemPriceRow): boolean {
  const restrictions = row.conditions?.context_restrictions;
  if (!restrictions || restrictions.length === 0) return true;
  return restrictions.includes("channel_marketplace");
}

function isMlPromotionPriceRow(row: MlItemPriceRow): boolean {
  const a = row.amount;
  const r = row.regular_amount;
  return typeof a === "number" && typeof r === "number" && r > a;
}

/**
 * Derives DB columns `amount` and `regular_amount` from
 * GET /items/{id}/prices → `prices[].amount` and `prices[].regular_amount`
 * (marketplace context; best promotion = lowest `amount`).
 */
export function resolveProductPricesFromMlPricesApi(
  data: MlItemPricesResponse,
): { amount: string; regularAmount: string | null } | null {
  const applicable = (data.prices ?? []).filter(mlPriceRowAppliesToMarketplace);
  if (applicable.length === 0) return null;

  // Any price row with regular_amount > amount is a strike-through vs sale listing for
  // this restriction context — not only rows labeled type "promotion" (ML may use other types).
  const promos = applicable.filter((row) => isMlPromotionPriceRow(row));

  if (promos.length > 0) {
    const best = promos.reduce((a, b) => ((a.amount as number) <= (b.amount as number) ? a : b));
    return {
      amount: String(best.amount),
      regularAmount: String(best.regular_amount),
    };
  }

  const standard = applicable.find(
    (row) => row.type === "standard" && typeof row.amount === "number",
  );
  if (standard && typeof standard.amount === "number") {
    return { amount: String(standard.amount), regularAmount: null };
  }

  const anyAmount = applicable.find((row) => typeof row.amount === "number");
  if (anyAmount && typeof anyAmount.amount === "number") {
    return { amount: String(anyAmount.amount), regularAmount: null };
  }

  return null;
}

export async function fetchMlItemPrices(
  accountId: string,
  itemId: string,
): Promise<MlItemPricesResponse> {
  return ml.get<MlItemPricesResponse>(
    accountId,
    `/items/${encodeURIComponent(itemId)}/prices`,
  );
}

export type MlVariation = {
  id: number;
  price: number;
  available_quantity: number;
  sold_quantity: number;
  seller_custom_field?: string | null;
  /** Some API responses expose SKU here. */
  seller_sku?: string | null;
  /** Fulfillment inventory id for this variation (Envios Full). */
  inventory_id?: string | null;
  /** User Product id — stock locations (Full e depósito do vendedor) ficam neste recurso. */
  user_product_id?: string | null;
  /**
   * Per-variation attributes from GET /items/{id}/variations (e.g. SELLER_SKU).
   * Multiget /items?ids= often omits these.
   */
  attributes?: MlAttributeRow[] | null;
  attribute_combinations?: Array<{
    id: string;
    name: string;
    value_id: string;
    value_name: string;
  }>;
  picture_ids?: string[];
};

/** GET /inventories/{inventory_id}/stock/fulfillment */
export type MlFulfillmentStock = {
  inventory_id: string;
  total?: number;
  available_quantity: number;
  not_available_quantity: number;
  not_available_detail?: Array<{ status?: string; quantity?: number }>;
  external_references?: Array<{
    type?: string;
    id?: string;
    variation_id?: number;
  }>;
};

export async function fetchMlFulfillmentStock(
  accountId: string,
  inventoryId: string,
): Promise<MlFulfillmentStock> {
  return ml.get<MlFulfillmentStock>(
    accountId,
    `/inventories/${encodeURIComponent(inventoryId)}/stock/fulfillment`,
  );
}

function trimNonEmpty(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > 0 ? t : null;
}

/**
 * Derive all applicable logistic types for storage/display.
 * A product can simultaneously have a shipping.logistic_type (e.g. "fulfillment")
 * AND the "self_service_in" tag. Both are collected and returned as a
 * comma-separated string so multiple badges can be rendered.
 * Examples: "fulfillment" | "self_service_in" | "fulfillment,self_service_in"
 */
export function getMlEffectiveLogisticType(item: MlItem): string | null {
  const types: string[] = [];
  const shippingType = item.shipping?.logistic_type;
  if (shippingType) types.push(shippingType);
  // "self_service_in" lives in shipping.tags, not root-level tags.
  if (Array.isArray(item.shipping?.tags) && item.shipping.tags!.includes("self_service_in")) {
    if (!types.includes("self_service_in")) types.push("self_service_in");
  }
  return types.length > 0 ? types.join(",") : null;
}

/** GET /shipments/:id (`x-format-new`) — formato usado pelo ML para o envio concretizado na venda. */
export type MlShipmentApi = {
  /** Ex.: pending, handling, ready_to_ship, shipped, delivered … */
  status?: string | null;
  /** Ex.: printed, ready_to_print, out_for_delivery … */
  substatus?: string | null;
  logistic?: {
    direction?: string;
    mode?: string | null;
    /** Ex.: fulfillment, drop_off, cross_docking, xd_drop_off, self_service … */
    type?: string | null;
  } | null;
  tags?: string[] | null;
};

export type MlShipmentOrderDetails = {
  saleLogisticType: string | null;
  status: string | null;
  substatus: string | null;
};

function trimShipmentText(v: unknown): string | null {
  if (v == null) return null;
  const s = typeof v === "string" ? v.trim() : String(v).trim();
  return s.length > 0 ? s : null;
}

/**
 * Um único GET /shipments/:id — status/substatus vindos daqui costumam ser completos,
 * ao contrário do objeto `shipping` embutido em GET /orders (muitas vezes só `{ id }`).
 */
export async function fetchMlShipmentOrderDetails(
  accountId: string,
  shippingId: number | bigint | null | undefined,
): Promise<MlShipmentOrderDetails> {
  if (shippingId == null) {
    return { saleLogisticType: null, status: null, substatus: null };
  }
  try {
    const sid = typeof shippingId === "bigint" ? Number(shippingId) : shippingId;
    const shipment = await ml.getWithHeaders<MlShipmentApi>(
      accountId,
      `/shipments/${sid}`,
      { "x-format-new": "true" },
    );
    return {
      saleLogisticType: getMlSaleLogisticTypeFromShipment(shipment),
      status: trimShipmentText(shipment.status),
      substatus: trimShipmentText(shipment.substatus),
    };
  } catch (err) {
    logger.warn({ err, shippingId }, "ML fetch shipment order details failed");
    return { saleLogisticType: null, status: null, substatus: null };
  }
}

type MlShipmentCostsApi = {
  gross_amount?: number | null;
  receiver?: { cost?: number | null } | null;
  senders?: Array<{ user_id?: number; cost?: number | null }> | null;
};

/**
 * Custo de envio do vendedor (Frete/Op.) — `GET /shipments/{id}/costs` → soma de `senders[].cost`.
 * Em frete grátis o `payments.shipping_cost` costuma ser 0; este endpoint traz o valor real cobrado do seller.
 */
export async function fetchMlShipmentSellerCost(
  accountId: string,
  shippingId: number | bigint | null | undefined,
): Promise<number | null> {
  if (shippingId == null) return null;
  try {
    const sid = typeof shippingId === "bigint" ? Number(shippingId) : shippingId;
    const costs = await ml.getWithHeaders<MlShipmentCostsApi>(
      accountId,
      `/shipments/${sid}/costs`,
      { "x-format-new": "true" },
    );
    const senders = costs.senders ?? [];
    if (senders.length === 0) return 0;
    let total = 0;
    for (const s of senders) {
      const c = Number(s.cost ?? 0);
      if (Number.isFinite(c)) total += c;
    }
    return Math.round(total * 100) / 100;
  } catch (err) {
    logger.warn({ err, shippingId }, "ML fetch shipment seller cost failed");
    return null;
  }
}

/**
 * Modalidade de envio efetiva desta compra (shipment), em chaves compatíveis com badges de logística dos anúncios.
 */
export function getMlSaleLogisticTypeFromShipment(shipment: MlShipmentApi | null | undefined): string | null {
  if (!shipment?.logistic && !Array.isArray(shipment?.tags)) return null;
  const types: string[] = [];
  const raw = shipment?.logistic?.type;
  if (raw) {
    if (raw === "xd_drop_off") types.push("cross_docking");
    else types.push(raw);
  }
  if (Array.isArray(shipment.tags) && shipment.tags.includes("self_service_in") && !types.includes("self_service_in")) {
    types.push("self_service_in");
  }
  return types.length > 0 ? types.join(",") : null;
}

/** Busca shipment da venda para saber Flex/Full/Padrão efetivos no checkout (não só o que o anúncio oferece). */
export async function fetchMlShipmentSaleLogisticType(accountId: string, shippingId: number | bigint | null | undefined): Promise<string | null> {
  const details = await fetchMlShipmentOrderDetails(accountId, shippingId);
  return details.saleLogisticType;
}

/**
 * Estoque mandatário: rejeita só envio Fulfillment (armazém ML). Demais modalidades (ME `drop_off`, Flex, CD, …) entram.
 */
export function shipmentEligibleForSkuMandate(shipment: MlShipmentApi | null | undefined): boolean {
  if (!shipment) return false;
  const tRaw = shipment.logistic?.type;
  const t = typeof tRaw === "string" ? tRaw.trim().toLowerCase() : "";
  if (!t) return false;
  return t !== "fulfillment";
}

export async function fetchShipmentEligibleForSkuMandate(
  accountId: string,
  shippingId: number | bigint | null | undefined,
): Promise<boolean> {
  if (shippingId == null) return false;
  try {
    const sid = typeof shippingId === "bigint" ? Number(shippingId) : shippingId;
    const shipment = await ml.getWithHeaders<MlShipmentApi>(
      accountId,
      `/shipments/${sid}`,
      { "x-format-new": "true" },
    );
    return shipmentEligibleForSkuMandate(shipment);
  } catch (err) {
    logger.warn({ err, shippingId }, "ML fetch shipment for mandate eligibility failed");
    return false;
  }
}

const SKU_ATTR_ID = "SELLER_SKU";
/** Names that ML uses in different locales/contexts for the seller SKU attribute. */
const SKU_ATTR_NAME_RE = /\bSKU\b|SELLER[_ ]?SKU|SKU\s*do\s*vendedor|C[oó]digo\s*(SKU|do\s*vendedor)/i;

export function getMlSellerSkuFromAttributes(attrs?: MlAttributeRow[] | null): string | null {
  if (!attrs) return null;
  // First pass: strict id match — the most reliable signal
  for (const a of attrs) {
    if (a.id === SKU_ATTR_ID) {
      const s = trimNonEmpty(a.value_name);
      if (s) return s;
    }
  }
  // Second pass: name-based match for accounts where ML returns a different attribute id
  for (const a of attrs) {
    if (a.name && SKU_ATTR_NAME_RE.test(a.name)) {
      const s = trimNonEmpty(a.value_name);
      if (s) return s;
    }
  }
  return null;
}

/**
 * ML stores the stock code in seller_custom_field and/or the SELLER_SKU attribute
 * (variation `attributes` or `attribute_combinations`). These are not interchangeable in their API.
 */
export function getMlVariationSku(v: MlVariation): string | null {
  const fromCustom = trimNonEmpty(v.seller_custom_field);
  if (fromCustom) return fromCustom;
  const fromSellerSku = trimNonEmpty(v.seller_sku);
  if (fromSellerSku) return fromSellerSku;
  // Check per-variation attributes (available from /items/{id}/variations endpoint)
  const fromAttrs = getMlSellerSkuFromAttributes(v.attributes ?? undefined);
  if (fromAttrs) return fromAttrs;
  // Check attribute_combinations by strict id first, then name-based fallback
  const combos = v.attribute_combinations ?? [];
  const byId = combos.find((x) => x.id === SKU_ATTR_ID);
  if (byId) return trimNonEmpty(byId.value_name);
  // Name-based fallback for attribute_combinations (handles name === value_name ML quirk)
  const byName = combos.find((x) => x.name && SKU_ATTR_NAME_RE.test(x.name));
  return trimNonEmpty(byName?.value_name) ?? null;
}

/** User-product family that groups separate listings as variations of one product. */
export function getMlFamilyMeta(item: Pick<MlItem, "family_id" | "family_name">): {
  familyId: string | null;
  familyName: string | null;
} {
  const raw = item.family_id;
  const familyId = raw != null && String(raw).trim() ? String(raw).trim() : null;
  const familyName = item.family_name?.trim() ? item.family_name.trim() : null;
  return { familyId, familyName };
}

/** Item-level custom field, SELLER_SKU on the item, or first variation SKU. */
export function getMlItemRepresentativeSku(item: MlItem): string | null {
  const fromCustom = trimNonEmpty(item.seller_custom_field);
  if (fromCustom) return fromCustom;
  const fromAttr = getMlSellerSkuFromAttributes(item.attributes ?? undefined);
  if (fromAttr) return fromAttr;
  const vars = item.variations;
  if (!Array.isArray(vars) || vars.length === 0) return null;
  for (const v of vars) {
    const s = getMlVariationSku(v);
    if (s) return s;
  }
  return null;
}

/** Prefer detailed variation payload (from /items/{id}/variations) for SKU-related fields. */
export function mergeMlVariation(batch: MlVariation, detailed?: MlVariation): MlVariation {
  if (!detailed) return batch;
  const combinations =
    detailed.attribute_combinations?.length ? detailed.attribute_combinations : batch.attribute_combinations;
  return {
    ...batch,
    ...detailed,
    attribute_combinations: combinations,
  };
}

/**
 * GET /items/{id}/variations returns each variation with `attributes` (SELLER_SKU), which multiget often skips.
 */
export async function fetchMlItemVariations(accountId: string, itemId: string): Promise<MlVariation[]> {
  const path = `/items/${encodeURIComponent(itemId)}/variations`;
  try {
    const data = await ml.get<unknown>(accountId, path);
    if (Array.isArray(data)) return data as MlVariation[];
    if (
      data &&
      typeof data === "object" &&
      "variations" in data &&
      Array.isArray((data as { variations: unknown }).variations)
    ) {
      return (data as { variations: MlVariation[] }).variations;
    }
    return [];
  } catch (err) {
    logger.warn({ err, itemId }, "ML fetch /items/.../variations failed");
    return [];
  }
}

/** Multiget may omit item `attributes`; fetch full item when we still have no SKU (no variations). */
export async function enrichMlItemForSellerSku(accountId: string, item: MlItem): Promise<MlItem> {
  const hasVariations = Array.isArray(item.variations) && item.variations.length > 0;
  if (hasVariations) return item;
  if (getMlItemRepresentativeSku(item) !== null) return item;
  try {
    return await ml.get<MlItem>(accountId, `/items/${encodeURIComponent(item.id)}`);
  } catch (err) {
    logger.warn({ err, itemId: item.id }, "ML fetch full item for SELLER_SKU failed");
    return item;
  }
}

/**
 * The multiget batch endpoint (/items?ids=...) does not return the `tags` field.
 * When `tags` is missing (null/undefined) on an item, fetch the individual endpoint
 * to obtain it. Returns the full individual item (which has tags) or the original
 * item on failure.
 */
export async function enrichMlItemWithTags(accountId: string, item: MlItem): Promise<MlItem> {
  // shipping.tags is the correct field (self_service_in lives there, not root-level tags).
  // Batch endpoint may strip shipping.tags; fetch individual if missing.
  if (Array.isArray(item.shipping?.tags)) return item;
  try {
    return await ml.get<MlItem>(accountId, `/items/${encodeURIComponent(item.id)}`);
  } catch (err) {
    logger.warn({ err, itemId: item.id }, "ML fetch full item for tags failed");
    return item;
  }
}

/**
 * Multiget GET /items?ids= often omits `catalog_listing` (always falsy via !!undefined in DB).
 * GET /items/{id} includes it. No-op when the batch payload already has `true`.
 */
export async function enrichMlItemCatalogListing(accountId: string, item: MlItem): Promise<MlItem> {
  if (item.catalog_listing === true) return item;
  try {
    const full = await ml.get<MlItem>(accountId, `/items/${encodeURIComponent(item.id)}`);
    return { ...item, catalog_listing: full.catalog_listing };
  } catch (err) {
    logger.warn({ err, itemId: item.id }, "ML fetch full item for catalog_listing failed");
    return item;
  }
}

/**
 * Consolidates enrichMlItemWithTags + enrichMlItemCatalogListing into a single
 * GET /items/{id} call when either field is missing, avoiding duplicate fetches.
 */
export async function enrichMlItem(accountId: string, item: MlItem): Promise<MlItem> {
  const needsTags = !Array.isArray(item.shipping?.tags);
  const needsLogisticType = !item.shipping?.logistic_type;
  const needsFreeShipping = typeof item.shipping?.free_shipping !== "boolean";
  const needsCatalog = item.catalog_listing !== true;
  if (!needsTags && !needsLogisticType && !needsFreeShipping && !needsCatalog) return item;
  try {
    const full = await ml.get<MlItem>(accountId, `/items/${encodeURIComponent(item.id)}`);
    const needsShipping = needsTags || needsLogisticType || needsFreeShipping;
    return {
      ...item,
      ...(needsShipping ? { shipping: full.shipping ?? item.shipping } : {}),
      ...(needsCatalog ? { catalog_listing: full.catalog_listing } : {}),
    };
  } catch (err) {
    logger.warn({ err, itemId: item.id }, "ML fetch full item for enrichment failed");
    return item;
  }
}

/** Buyer-paid vs free shipping from GET /items. Null when the payload omitted the flag. */
export function getMlFreeShipping(item: {
  shipping?: { free_shipping?: boolean | null } | null;
}): boolean | null {
  const value = item.shipping?.free_shipping;
  return typeof value === "boolean" ? value : null;
}

/** True when shipping logistic includes Mercado Envios Full (fulfillment). */
export function itemIsMlFull(item: MlItem): boolean {
  if (item.shipping?.logistic_type === "fulfillment") return true;
  const effective = getMlEffectiveLogisticType(item);
  if (!effective) return false;
  return effective
    .split(",")
    .map((s) => s.trim())
    .includes("fulfillment");
}

/**
 * Batch-fetch prices from GET /items/prices?ids=... (up to 20 IDs per call).
 * Returns a Map of itemId → { amount, regularAmount } as decimal strings,
 * using the same promotion-aware resolution logic as the individual endpoint.
 * Falls back to empty map entries on error so sync continues uninterrupted.
 */
export async function fetchMlItemPricesBatch(
  accountId: string,
  itemIds: string[],
): Promise<Map<string, { amount: string | null; regularAmount: string | null }>> {
  const out = new Map<string, { amount: string | null; regularAmount: string | null }>();
  if (itemIds.length === 0) return out;
  try {
    const data = await ml.get<MlItemPricesResponse[]>(
      accountId,
      `/items/prices?ids=${itemIds.join(",")}`,
    );
    for (const entry of data) {
      if (!entry.id) continue;
      const resolved = resolveProductPricesFromMlPricesApi(entry);
      out.set(entry.id, {
        amount: resolved?.amount ?? null,
        regularAmount: resolved?.regularAmount ?? null,
      });
    }
  } catch (err) {
    logger.warn({ err, itemIds }, "ML fetch /items/prices batch failed");
  }
  return out;
}

export type MlOrder = {
  id: number;
  status: string;
  total_amount: number;
  currency_id: string;
  buyer: { id: number; nickname: string };
  shipping?: { id: number; status?: string } | null;
  date_created: string;
  date_closed: string;
  order_items: Array<{
    item: { id: string; title: string; variation_id?: number | null };
    quantity: number;
    unit_price: number;
  }>;
  /** Presente em GET /orders/:id — taxas, frete e ID do pagamento no Mercado Pago. */
  payments?: Array<{
    id?: number | null;
    status?: string | null;
    marketplace_fee?: number | null;
    shipping_cost?: number | null;
  }>;
};

/**
 * After a sale/cancel, reads the authoritative remaining stock for the sold line:
 * variation-level quantity when `variation_id` or SKU match applies; otherwise root `available_quantity`.
 */
export async function resolveStockPropagationSource(
  accountId: string,
  mlItemId: string,
  orderLineItem: { variation_id?: number | null },
  dbFallbackSku: string | null,
): Promise<{ effectiveSku: string; newStock: number; mlItem: MlItem } | null> {
  const mlItem = await ml.get<MlItem>(accountId, `/items/${encodeURIComponent(mlItemId)}`);
  let effectiveSku = trimNonEmpty(dbFallbackSku) ?? getMlItemRepresentativeSku(mlItem);
  let newStock = mlItem.available_quantity;

  const hasVars = Array.isArray(mlItem.variations) && mlItem.variations.length > 0;
  if (!hasVars) {
    if (!effectiveSku) return null;
    return { effectiveSku, newStock, mlItem };
  }

  const detailed = await fetchMlItemVariations(accountId, mlItemId);
  const byId = new Map(detailed.map((d) => [d.id, d]));
  const merged = mlItem.variations!.map((v) => mergeMlVariation(v, byId.get(v.id)));

  const vid = orderLineItem.variation_id;
  if (vid != null) {
    const soldVar = merged.find((v) => v.id === vid);
    if (!soldVar) return null;
    const s = getMlVariationSku(soldVar);
    if (!s) return null;
    return { effectiveSku: s, newStock: soldVar.available_quantity, mlItem };
  } else if (dbFallbackSku) {
    const soldVar = merged.find((v) => sellerSkusEqual(getMlVariationSku(v), dbFallbackSku));
    if (!soldVar) return null;
    newStock = soldVar.available_quantity;
    effectiveSku = getMlVariationSku(soldVar) ?? dbFallbackSku;
  } else {
    return null;
  }

  if (!effectiveSku) return null;
  return { effectiveSku, newStock, mlItem };
}

/** One row of `products.variations_json` (items webhook / sync). */
export type MlProductVariationsJsonRow = {
  id: number;
  sku: string | null;
  price: number;
  available_quantity: number;
  sold_quantity: number;
  picture_url: string | null;
  attributes: Array<{ name: string; value: string | undefined }>;
};

export function getMlVariationPictureUrl(item: MlItem, variation: MlVariation): string | null {
  const pictureId = variation.picture_ids?.[0];
  const picture = pictureId ? item.pictures?.find((p) => p.id === pictureId) : undefined;
  return picture?.secure_url ?? picture?.url ?? null;
}

/**
 * SKU representativo + `variations_json` com o mesmo mapeamento do webhook `topic === "items"`.
 */
export async function buildMlItemProductRowSnapshot(
  accountId: string,
  item: MlItem,
): Promise<{ sku: string | null; variationsJson: MlProductVariationsJsonRow[] | null }> {
  const hasVariations = Array.isArray(item.variations) && item.variations.length > 0;
  let workItem: MlItem = item;
  if (hasVariations) {
    const detailed = await fetchMlItemVariations(accountId, item.id);
    if (detailed.length > 0) {
      const byId = new Map(detailed.map((d) => [d.id, d]));
      workItem = {
        ...item,
        variations: item.variations!.map((v) => mergeMlVariation(v, byId.get(v.id))),
      };
    }
  } else {
    workItem = await enrichMlItemForSellerSku(accountId, item);
  }
  const sku = getMlItemRepresentativeSku(workItem);
  const variationsJson = hasVariations
    ? workItem.variations!.map((v) => ({
        id: v.id,
        sku: getMlVariationSku(v),
        price: v.price,
        available_quantity: v.available_quantity,
        sold_quantity: v.sold_quantity,
         picture_url: getMlVariationPictureUrl(item, v),
        attributes: (v.attribute_combinations ?? []).map((a) => ({ name: a.name, value: a.value_name })),
      }))
    : null;
  return { sku, variationsJson };
}

/**
 * Sets stock for a listing identified by seller SKU. Items with variations need a `variations` PUT
 * (root-only `available_quantity` does not reliably update each variant on ML).
 */
export async function putMlItemStockForSellerSku(
  accountId: string,
  mlItemId: string,
  sellerSku: string,
  quantity: number,
): Promise<"user_product" | "item"> {
  const local = await putMlFullLocalStockForSellerSku(accountId, mlItemId, sellerSku, quantity);
  if (local.status === "updated") return "user_product";
  if (local.code === "ambiguous") {
    throw new Error(local.reason);
  }

  const item = await ml.get<MlItem>(accountId, `/items/${encodeURIComponent(mlItemId)}`);
  const hasVars = Array.isArray(item.variations) && item.variations.length > 0;
  if (!hasVars) {
    await ml.put(accountId, `/items/${encodeURIComponent(mlItemId)}`, { available_quantity: quantity });
    return "item";
  }

  const detailed = await fetchMlItemVariations(accountId, mlItemId);
  const byId = new Map(detailed.map((d) => [d.id, d]));
  const merged = item.variations!.map((v) => mergeMlVariation(v, byId.get(v.id)));
  const matched = merged.filter((v) => sellerSkusEqual(getMlVariationSku(v), sellerSku));
  if (matched.length === 0) {
    throw new Error(`SKU ${sellerSku} não encontrado nas variações do anúncio ${mlItemId}`);
  }

  const payloadVars = merged.map((v) => ({
    id: v.id,
    available_quantity: sellerSkusEqual(getMlVariationSku(v), sellerSku) ? quantity : v.available_quantity,
  }));
  await ml.put(accountId, `/items/${encodeURIComponent(mlItemId)}`, { variations: payloadVars });
  return "item";
}

/** Saldo do SKU no anúncio: quantidade da variação quando há variações, senão a raiz. Nunca a soma. */
export async function readMlSellerSkuQuantity(
  accountId: string,
  mlItemId: string,
  sellerSku: string,
): Promise<number> {
  const item = await ml.get<MlItem>(accountId, `/items/${encodeURIComponent(mlItemId)}`);
  const hasVars = Array.isArray(item.variations) && item.variations.length > 0;
  if (!hasVars) return item.available_quantity;

  const detailed = await fetchMlItemVariations(accountId, mlItemId);
  const byId = new Map(detailed.map((d) => [d.id, d]));
  const merged = item.variations!.map((v) => mergeMlVariation(v, byId.get(v.id)));
  const matched = merged.filter((v) => sellerSkusEqual(getMlVariationSku(v), sellerSku));
  if (matched.length === 0) {
    throw new Error(`SKU ${sellerSku} não encontrado nas variações do anúncio ${mlItemId}`);
  }
  return Math.min(...matched.map((v) => v.available_quantity));
}

export type MlUserProductStockLocation = {
  type?: string;
  quantity?: number;
  store_id?: string | number;
  network_node_id?: string | number;
};

export type MlUserProductStock = {
  locations?: MlUserProductStockLocation[] | null;
  id?: string;
  user_id?: number;
};

export type MlFullLocalStockResult =
  | { status: "updated" }
  | { status: "skipped"; reason: string; code: "unavailable" | "not_found" | "ambiguous" };

const FULL_LOCAL_UNAVAILABLE =
  "Anúncio Full sem estoque local habilitado. O saldo do centro Full não é alterado por aqui.";

function sameSellerSku(a: string | null | undefined, b: string): boolean {
  return sellerSkusEqual(a, b);
}

function mlStockLocationId(value: string | number | null | undefined): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}

function mlStockErrorIsMissingLocalOption(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("ml api 404") ||
    m.includes("fulfillment only") ||
    m.includes("without inventory id") ||
    m.includes("full inbound") ||
    m.includes("cannot modify selling address")
  );
}

/** Saldo que o vendedor controla no mesmo anúncio Full (depósito local), sem o estoque do centro Full. */
export function mlFullLocalQuantity(stock: MlUserProductStock): number | null {
  const locations = stock.locations ?? [];
  const selling = locations.find((loc) => loc.type === "selling_address");
  if (selling && typeof selling.quantity === "number") return selling.quantity;
  const warehouses = locations.filter((loc) => loc.type === "seller_warehouse");
  if (warehouses.length === 1 && typeof warehouses[0]?.quantity === "number") {
    return warehouses[0].quantity;
  }
  return null;
}

async function listUserProductIdsForSellerSku(
  accountId: string,
  mlItemId: string,
  sellerSku: string,
): Promise<{ ids: string[]; reason: string | null }> {
  const item = await ml.get<MlItem>(accountId, `/items/${encodeURIComponent(mlItemId)}`);
  const hasVars = Array.isArray(item.variations) && item.variations.length > 0;
  if (!hasVars) {
    const id = trimNonEmpty(item.user_product_id);
    return id
      ? { ids: [id], reason: null }
      : { ids: [], reason: "Anúncio sem user product para atualizar o estoque do depósito." };
  }

  const detailed = await fetchMlItemVariations(accountId, mlItemId);
  const byId = new Map(detailed.map((d) => [d.id, d]));
  const merged = item.variations!.map((v) => mergeMlVariation(v, byId.get(v.id)));
  const matched = merged.filter((v) => sameSellerSku(getMlVariationSku(v), sellerSku));
  if (matched.length === 0) {
    return { ids: [], reason: "SKU não encontrado nas variações deste anúncio." };
  }
  const ids = [
    ...new Set(
      matched.map((v) => trimNonEmpty(v.user_product_id)).filter((id): id is string => !!id),
    ),
  ];
  if (ids.length === 0) {
    return { ids: [], reason: "Variação deste SKU sem user product para atualizar o depósito." };
  }
  return { ids, reason: null };
}

async function fetchUserProductStock(
  accountId: string,
  userProductId: string,
): Promise<{ stock: MlUserProductStock; version: string | null }> {
  const { data, headers } = await ml.getMeta<MlUserProductStock>(
    accountId,
    `/user-products/${encodeURIComponent(userProductId)}/stock`,
  );
  return { stock: data, version: headers.get("x-version") };
}

async function writeUserProductLocalStock(
  accountId: string,
  userProductId: string,
  quantity: number,
  attempt = 0,
): Promise<MlFullLocalStockResult> {
  try {
  const { stock, version } = await fetchUserProductStock(accountId, userProductId);
  const locations = stock.locations ?? [];
  const hasSellingAddress = locations.some((loc) => loc.type === "selling_address");
  const warehouses = locations.filter((loc) => loc.type === "seller_warehouse");

  if (!hasSellingAddress && warehouses.length === 0) {
    return { status: "skipped", code: "unavailable", reason: FULL_LOCAL_UNAVAILABLE };
  }
  if (!hasSellingAddress && warehouses.length > 1) {
    return {
      status: "skipped",
      code: "ambiguous",
      reason:
        "Anúncio com mais de um depósito local. O estoque mandatário é um saldo único por SKU.",
    };
  }
  if (!version) {
    throw new Error("Mercado Livre não retornou o header x-version do estoque");
  }

  const warehouse = warehouses[0];
  const storeId = mlStockLocationId(warehouse?.store_id);
  const networkNodeId = mlStockLocationId(warehouse?.network_node_id);
  if (!hasSellingAddress && (!storeId || !networkNodeId)) {
    return {
      status: "skipped",
      code: "ambiguous",
      reason: "Depósito local sem identificador para atualizar o estoque.",
    };
  }

  const path = hasSellingAddress
    ? `/user-products/${encodeURIComponent(userProductId)}/stock/type/selling_address`
    : `/user-products/${encodeURIComponent(userProductId)}/stock/type/seller_warehouse`;
  const body = hasSellingAddress
    ? { quantity }
    : {
        locations: [
          {
            store_id: storeId,
            network_node_id: networkNodeId,
            quantity,
          },
        ],
      };

    await ml.putWithHeaders(accountId, path, body, { "x-version": version });
    return { status: "updated" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (attempt === 0 && message.includes("409")) {
      return writeUserProductLocalStock(accountId, userProductId, quantity, 1);
    }
    if (mlStockErrorIsMissingLocalOption(message)) {
      return { status: "skipped", code: "unavailable", reason: FULL_LOCAL_UNAVAILABLE };
    }
    throw err;
  }
}

/**
 * Atualiza o estoque do depósito do vendedor em um anúncio Full que também vende estoque local.
 * Não altera `meli_facility` (saldo do centro Full).
 */
export async function putMlFullLocalStockForSellerSku(
  accountId: string,
  mlItemId: string,
  sellerSku: string,
  quantity: number,
): Promise<MlFullLocalStockResult> {
  const { ids: userProductIds, reason } = await listUserProductIdsForSellerSku(
    accountId,
    mlItemId,
    sellerSku,
  );
  if (userProductIds.length === 0) {
    return {
      status: "skipped",
      code: "not_found",
      reason: reason ?? "Anúncio sem user product para este SKU.",
    };
  }

  let updatedAny = false;
  let lastSkip: MlFullLocalStockResult = {
    status: "skipped",
    code: "unavailable",
    reason: FULL_LOCAL_UNAVAILABLE,
  };
  for (const userProductId of userProductIds) {
    const result = await writeUserProductLocalStock(accountId, userProductId, quantity);
    if (result.status === "updated") updatedAny = true;
    else lastSkip = result;
  }
  return updatedAny ? { status: "updated" } : lastSkip;
}

/** Quantidade atual do depósito local no anúncio Full, quando a opção existe. */
export async function readMlFullLocalStockQuantity(
  accountId: string,
  mlItemId: string,
  sellerSku: string,
): Promise<number | null> {
  const { ids: userProductIds } = await listUserProductIdsForSellerSku(accountId, mlItemId, sellerSku);
  const quantities: number[] = [];
  for (const userProductId of userProductIds) {
    const { stock } = await fetchUserProductStock(accountId, userProductId);
    const qty = mlFullLocalQuantity(stock);
    if (qty != null) quantities.push(qty);
  }
  if (quantities.length === 0) return null;
  return Math.min(...quantities);
}

export type MlQuestion = {
  id: number;
  item_id: string;
  text: string;
  status: string;
  from: { id: number; nickname: string };
  answer?: { text: string; date_created: string };
  date_created: string;
};
