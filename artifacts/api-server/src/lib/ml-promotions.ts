import { ml } from "./mercadolivre";
import { logger } from "./logger";
import { getDb } from "./db";
import { productsTable, inventorySkuFinancialsTable, accountsTable } from "@workspace/db/schema";
import { eq, and, inArray, or, sql, isNotNull, ilike } from "drizzle-orm";
import { loadListingStock, sellableQuantity } from "./listing-stock";
import { collectPromotionItemPages } from "./promotion-item-pages";
import {
  isOutOfStock,
  itemCandidateInboxEntries,
  itemCandidateKey,
  pickActivationOfferId,
  type ItemCandidateSource,
} from "./promotion-item-candidates";
import { recordIntegrationError } from "./integration-error-log";
import { snapshotItemPromotions } from "./integration-error-log-pure";
import {
  buildPromotionOptInPayload,
  blockingPriceDiscounts,
  overlappingPromotionMessage,
  PROMOTION_TYPES_REQUIRING_OFFER_ID,
} from "./promotion-opt-in";
import {
  isDiscountCeiling,
  ML_MINIMUM_DISCOUNT_MESSAGE,
  resolveCandidateDealPrice,
  traditionalCampaignDiscountMessage,
} from "./promotion-suggested-price";

export { PROMOTION_TYPES_REQUIRING_OFFER_ID };

const ME2_LOGISTIC_TYPES = new Set([
  "fulfillment",
  "cross_docking",
  "xd_drop_off",
  "drop_off",
  "self_service",
  "turbo",
]);

/** Normaliza logistic_type do produto (pode vir "fulfillment,self_service_in"). */
export function normalizePrimaryLogisticType(
  logisticType: string | null | undefined,
): string | null {
  if (!logisticType) return null;
  const primary = logisticType.split(",")[0]?.trim();
  if (!primary) return null;
  if (primary === "self_service_in") return "self_service";
  return primary;
}

/** shipping_mode exigido pelo listing_prices para o fixed_fee/custo operacional correto. */
export function resolveMlShippingMode(logisticType: string | null | undefined): string | null {
  const primary = normalizePrimaryLogisticType(logisticType);
  if (!primary) return null;
  if (ME2_LOGISTIC_TYPES.has(primary)) return "me2";
  if (primary === "default") return "me1";
  if (primary === "custom") return "custom";
  if (primary === "not_specified") return "not_specified";
  return "me2";
}

const CACHE_TTL_MS = 3 * 60 * 1000;

type CacheEntry<T> = { data: T; expiresAt: number };
const promotionsListCache = new Map<string, CacheEntry<MlPromotion[]>>();
const promotionItemsCache = new Map<string, CacheEntry<MlPromotionItem[]>>();
const liveOffersCache = new Map<string, CacheEntry<LivePromotionOffer[]>>();

export const PROMOTION_TYPES = [
  "DEAL",
  "MARKETPLACE_CAMPAIGN",
  "VOLUME",
  "LIGHTNING",
  "DOD",
  "SELLER_CAMPAIGN",
  "PRICE_DISCOUNT",
  "PRE_NEGOTIATED",
  "SMART",
  "PRICE_MATCHING",
  "UNHEALTHY_STOCK",
  "SELLER_COUPON_CAMPAIGN",
] as const;

export const PROMOTION_TYPE_LABELS: Record<string, string> = {
  DEAL: "Campanha tradicional",
  MARKETPLACE_CAMPAIGN: "Co-fondeada ML",
  VOLUME: "Desconto por volume",
  LIGHTNING: "Oferta relâmpago",
  DOD: "Oferta do dia",
  SELLER_CAMPAIGN: "Campanha própria",
  PRICE_DISCOUNT: "Desconto individual",
  PRE_NEGOTIATED: "Pré-acordado",
  SMART: "Campanha automática",
  PRICE_MATCHING: "Preço competitivo",
  UNHEALTHY_STOCK: "Liquidação Full",
  SELLER_COUPON_CAMPAIGN: "Cupom do vendedor",
};

export type MlPromotionBenefits = {
  type?: string;
  meli_percent?: number;
  seller_percent?: number;
  name?: string;
  buy_quantity?: number;
  pay_quantity?: number;
  item_discount_percent?: number;
};

export type MlPromotion = {
  id: string;
  type: string;
  status: string;
  start_date?: string | null;
  finish_date?: string | null;
  deadline_date?: string | null;
  name?: string | null;
  benefits?: MlPromotionBenefits | null;
  sub_type?: string | null;
};

/** Campanha aberta para participação (equivalente ao hub do ML). */
export function isPromotionCurrentlyOpen(promo: MlPromotion): boolean {
  if (promo.status === "finished") return false;
  if (promo.status !== "started" && promo.status !== "pending") return false;

  const now = Date.now();
  if (promo.finish_date) {
    const end = new Date(promo.finish_date).getTime();
    if (!Number.isNaN(end) && end < now) return false;
  }
  if (promo.deadline_date) {
    const deadline = new Date(promo.deadline_date).getTime();
    if (!Number.isNaN(deadline) && deadline < now) return false;
  }
  return true;
}

export function matchesPromotionStatusFilter(promo: MlPromotion, status?: string): boolean {
  if (!status || status === "active") return isPromotionCurrentlyOpen(promo);
  if (status === "all") return true;
  return promo.status === status;
}

/** Anúncio ainda não ativado na campanha (elegível para participação). */
export function isPromotionItemCandidate(status: string | null | undefined): boolean {
  return status === "candidate";
}

/** Promoção já criada e ainda vigente, mesmo que o prazo para entrar já tenha passado. */
export function isPromotionStillRunning(promo: MlPromotion): boolean {
  if (promo.status === "finished") return false;
  if (promo.status !== "started" && promo.status !== "pending") return false;
  if (promo.finish_date) {
    const end = new Date(promo.finish_date).getTime();
    if (!Number.isNaN(end) && end < Date.now()) return false;
  }
  return true;
}

const PARTICIPATING_ITEM_STATUSES = ["started", "pending", "sync_requested"] as const;

function isParticipatingPromotionItem(status: string | null | undefined): boolean {
  return PARTICIPATING_ITEM_STATUSES.some((value) => value === status);
}

export type MlPromotionItemStock =
  | number
  | {
      min?: number | null;
      max?: number | null;
      remaining_stock?: number | null;
    }
  | null;

export type MlNetProceeds = {
  amount?: number | string | null;
  currency?: string | null;
  currency_id?: string | null;
  selling_fee?: number | string | null;
  shipping_fee?: number | string | null;
};

export type MlPromotionItem = {
  id: string;
  status: string;
  price?: number | null;
  original_price?: number | null;
  max_original_price?: number | null;
  min_discounted_price?: number | null;
  max_discounted_price?: number | null;
  suggested_discounted_price?: number | null;
  top_deal_price?: number | null;
  discount_percentage?: number | null;
  start_date?: string | null;
  end_date?: string | null;
  sub_type?: string | null;
  currency?: string | null;
  stock?: MlPromotionItemStock;
  net_proceeds?: MlNetProceeds | number | null;
  offer_id?: string | null;
  meli_percentage?: number | null;
  seller_percentage?: number | null;
  boosted_offer?: boolean | null;
  discount_meli_boosted_percentage?: number | null;
  discount_meli_boost_amount?: number | null;
  total_price_for_boosted_offer?: number | null;
};

/** Contexto de promoção retornado por GET /seller-promotions/items/{itemId}. */
export type MlItemPromotionContext = {
  id?: string | null;
  type?: string | null;
  status?: string | null;
  price?: number | null;
  original_price?: number | null;
  min_discounted_price?: number | null;
  max_discounted_price?: number | null;
  suggested_discounted_price?: number | null;
  net_proceeds?: MlNetProceeds | number | null;
  stock?: MlPromotionItemStock;
  start_date?: string | null;
  end_date?: string | null;
  finish_date?: string | null;
  name?: string | null;
  /** Identificador da oferta quando o ML manda o campo explícito. */
  offer_id?: string | null;
  ref_id?: string | null;
  meli_percentage?: number | null;
  seller_percentage?: number | null;
  discount_percentage?: number | null;
  boosted_offer?: boolean | null;
  discount_meli_boosted_percentage?: number | null;
  discount_meli_boost_amount?: number | null;
  total_price_for_boosted_offer?: number | null;
};

export function normalizeNetProceeds(
  value: MlNetProceeds | number | null | undefined,
): { amount: number; currency: string | null } | null {
  if (value == null) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? { amount: value, currency: null } : null;
  }
  if (value.amount == null) return null;
  const amount = typeof value.amount === "number" ? value.amount : Number(value.amount);
  if (!Number.isFinite(amount)) return null;
  return { amount, currency: value.currency ?? value.currency_id ?? null };
}

function positiveAmount(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

/** Preço da oferta já aceita. Ignora o preço cheio quando o ML também manda o valor com desconto. */
export function pickParticipatingDealPrice(
  prices: Array<number | null | undefined>,
  original: number | null | undefined,
): number | null {
  const positive = prices
    .map((value) => positiveAmount(value))
    .filter((value): value is number => value != null);
  if (positive.length === 0) return null;
  if (original != null && original > 0) {
    const discounted = positive.filter((value) => value < original - 0.009);
    if (discounted.length > 0) return Math.min(...discounted);
  }
  return Math.min(...positive);
}

const LIVE_OFFER_STATUSES = new Set(["started", "active"]);

/** Oferta que o comprador já paga. "Programada" (pending) fica de fora. */
export function isLiveOfferStatus(status: string | null | undefined): boolean {
  return LIVE_OFFER_STATUSES.has((status ?? "").trim().toLowerCase());
}

export function offerWindowStillOpen(
  end: string | null | undefined,
  now = Date.now(),
): boolean {
  if (!end) return true;
  const time = new Date(end).getTime();
  return Number.isNaN(time) || time >= now;
}

/**
 * Preço que a oferta ativa cobra. No desconto por porcentagem o ML manda esse
 * valor em `price` (não no sugerido do candidato).
 */
export function liveOfferDealPrice(context: MlItemPromotionContext): number | null {
  const price = positiveAmount(context.price);
  if (price == null) return null;
  const original = context.original_price;
  if (original != null && original > 0 && price >= original - 0.009) return null;
  return price;
}

export function selectLiveItemOffers(
  contexts: MlItemPromotionContext[],
  now = Date.now(),
): MlItemPromotionContext[] {
  return contexts.filter((context) => {
    if (!isLiveOfferStatus(context.status)) return false;
    if (!offerWindowStillOpen(context.finish_date ?? context.end_date, now)) return false;
    return liveOfferDealPrice(context) != null;
  });
}

function finiteMoney(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** "Você recebe" da oferta. Usa o valor do ML; se só vierem as tarifas, desconta do preço. */
export function resolveContextNetProceeds(
  context: MlItemPromotionContext,
  dealPrice: number,
): { amount: number; currency: string | null } | null {
  const direct = normalizeNetProceeds(context.net_proceeds);
  if (direct) return direct;
  if (!context.net_proceeds || typeof context.net_proceeds !== "object") return null;
  const selling = finiteMoney(context.net_proceeds.selling_fee);
  const shipping = finiteMoney(context.net_proceeds.shipping_fee);
  if (!((selling != null && selling > 0) || (shipping != null && shipping > 0))) return null;
  const amount = Math.round((dealPrice - (selling ?? 0) - (shipping ?? 0)) * 100) / 100;
  if (!Number.isFinite(amount)) return null;
  return {
    amount,
    currency: context.net_proceeds.currency ?? context.net_proceeds.currency_id ?? null,
  };
}


/**
 * Subsídio de tarifas por venda.
 * 1) `discount_meli_boost_amount` quando boost ativo
 * 2) senão contribuição ML: original_price × meli_percentage / 100
 *    (co-funding SMART/PRICE_MATCHING/MARKETPLACE_CAMPAIGN)
 */
export function resolveFeeSubsidyAmount(
  item: Pick<
    MlPromotionItem,
    | "discount_meli_boost_amount"
    | "boosted_offer"
    | "meli_percentage"
    | "original_price"
  >,
): number | null {
  const boost = item.discount_meli_boost_amount;
  if (boost != null && boost > 0 && item.boosted_offer !== false) {
    return boost;
  }
  const meliPct = item.meli_percentage;
  const original = item.original_price;
  if (meliPct != null && meliPct > 0 && original != null && original > 0) {
    return Math.round(original * meliPct) / 100;
  }
  return null;
}

/**
 * Preço sugerido pelo ML para candidatos.
 * - LIGHTNING: docs oficiais — com status `candidate`, `price` é o preço sugerido.
 * - DEAL e demais: `suggested_discounted_price`; `price` costuma ser 0 ou o teto (`max_discounted_price`).
 */
export function resolveMlSuggestedPrice(
  item: Pick<
    MlPromotionItem,
    | "status"
    | "price"
    | "suggested_discounted_price"
    | "max_discounted_price"
    | "min_discounted_price"
    | "original_price"
    | "discount_percentage"
    | "seller_percentage"
    | "meli_percentage"
  >,
  promotionType?: string,
): number | null {
  // Oferta já ativada: `price` é o valor que o comprador paga, não a sugestão do candidato.
  if (isParticipatingPromotionItem(item.status)) {
    return pickParticipatingDealPrice(
      [item.price, item.suggested_discounted_price],
      item.original_price,
    );
  }

  // Relâmpago ignora o teto. Campanha tradicional usa o teto quando ele é a única oferta.
  return resolveCandidateDealPrice(item, promotionType);
}

const PRICE_DISCOUNT_BLOCKING_STATUSES = new Set(["started", "pending", "sync_requested"]);

/** Anúncio que o ML aceita em desconto por porcentagem (PRICE_DISCOUNT status candidate). */
export function isPriceDiscountCandidate(contexts: MlItemPromotionContext[]): boolean {
  const priceDiscounts = contexts.filter((context) => context.type === "PRICE_DISCOUNT");
  if (priceDiscounts.some((context) => PRICE_DISCOUNT_BLOCKING_STATUSES.has(String(context.status ?? "")))) {
    return false;
  }
  return priceDiscounts.some((context) => context.status === "candidate");
}

export async function listPriceDiscountCandidateIds(
  accounts: Array<{ id: string }>,
  items: Array<{ accountId: string; itemId: string }>,
): Promise<string[]> {
  const allowed = new Set(accounts.map((account) => account.id));
  const owned = items.filter((item) => allowed.has(item.accountId) && item.itemId.length > 0);
  const found: string[] = [];
  const seen = new Set<string>();
  const chunkSize = 5;

  for (let i = 0; i < owned.length; i += chunkSize) {
    const chunk = owned.slice(i, i + chunkSize);
    await Promise.all(
      chunk.map(async (item) => {
        if (seen.has(item.itemId)) return;
        try {
          const contexts = await fetchMlItemPromotions(item.accountId, item.itemId);
          if (!isPriceDiscountCandidate(contexts)) return;
          if (seen.has(item.itemId)) return;
          seen.add(item.itemId);
          found.push(item.itemId);
        } catch {
          // sem contexto do ML, o anúncio não entra como candidato
        }
      }),
    );
  }

  return found;
}

export async function fetchMlItemPromotions(
  accountId: string,
  itemId: string,
): Promise<MlItemPromotionContext[]> {
  const path = `/seller-promotions/items/${encodeURIComponent(itemId)}?app_version=v2`;
  const res = await ml.get<
    MlItemPromotionContext[] | MlItemPromotionContext | { results?: MlItemPromotionContext[] }
  >(accountId, path);
  if (Array.isArray(res)) return res;
  if (res && typeof res === "object" && "results" in res && Array.isArray(res.results)) {
    return res.results;
  }
  if (res && typeof res === "object" && ("type" in res || "ref_id" in res || "offer_id" in res)) {
    return [res];
  }
  return [];
}

function positivePrice(value: number | null | undefined): number | null {
  return value != null && value > 0 ? value : null;
}

/**
 * Para candidato, o teto não esconde a proposta.
 * O primeiro argumento ganha quando é um preço real; senão vale o segundo, se for real.
 */
function preferCandidatePrice(
  primary: number | null | undefined,
  fallback: number | null | undefined,
  maxDiscounted: number | null | undefined,
): number | null | undefined {
  const primaryPrice = positivePrice(primary);
  const fallbackPrice = positivePrice(fallback);
  if (primaryPrice != null && !isDiscountCeiling(primaryPrice, maxDiscounted)) return primaryPrice;
  if (fallbackPrice != null && !isDiscountCeiling(fallbackPrice, maxDiscounted)) return fallbackPrice;
  return undefined;
}

/** "Você recebe" só entra quando o ML calculou esse líquido no mesmo preço da proposta. */
function netProceedsForDeal(
  net: MlPromotionItem["net_proceeds"],
  netPrice: number | null | undefined,
  dealPrice: number | null,
): { amount: number; currency: string | null } | null {
  const normalized = normalizeNetProceeds(net);
  if (normalized == null || dealPrice == null || netPrice == null) return null;
  if (Math.abs(netPrice - dealPrice) >= 0.02) return null;
  return normalized;
}

/** Preço em que o ML calculou o líquido: o preço do contexto, ou o teto quando a oferta é esse teto. */
function dealNetAnchor(
  prices: Array<number | null | undefined>,
  dealPrice: number | null,
): number | null {
  if (dealPrice == null) return null;
  for (const price of prices) {
    if (price != null && price > 0 && Math.abs(price - dealPrice) < 0.02) return price;
  }
  return null;
}

export function mergePromotionItemWithContext(
  item: MlPromotionItem,
  context: MlItemPromotionContext | undefined,
): MlPromotionItem {
  if (!context) return item;

  const original = context.original_price ?? item.original_price;
  const participating =
    isParticipatingPromotionItem(item.status) || isParticipatingPromotionItem(context.status);
  const deal = participating
    ? pickParticipatingDealPrice(
        [item.price, context.price, item.suggested_discounted_price, context.suggested_discounted_price],
        original,
      )
    : null;
  const maxDiscounted = context.max_discounted_price ?? item.max_discounted_price ?? null;
  const listPriceIsCeiling = isDiscountCeiling(item.price, maxDiscounted);

  return {
    ...item,
    status: isParticipatingPromotionItem(item.status) ? item.status : (context.status ?? item.status),
    suggested_discounted_price: participating
      ? (deal ?? context.suggested_discounted_price ?? item.suggested_discounted_price)
      : preferCandidatePrice(
          context.suggested_discounted_price,
          item.suggested_discounted_price,
          maxDiscounted,
        ),
    min_discounted_price: context.min_discounted_price ?? item.min_discounted_price,
    max_discounted_price: maxDiscounted,
    original_price: original,
    stock: context.stock ?? item.stock,
    net_proceeds: context.net_proceeds ?? item.net_proceeds,
    start_date: context.start_date ?? item.start_date,
    end_date: context.end_date ?? item.end_date,
    price: participating
      ? (deal ?? (item.price != null && item.price > 0 ? item.price : context.price))
      : preferCandidatePrice(
          listPriceIsCeiling ? context.price : item.price,
          listPriceIsCeiling ? item.price : context.price,
          maxDiscounted,
        ),
    offer_id: preferPromotionOfferId(item.offer_id, context.offer_id, context.ref_id) ?? null,
    meli_percentage: context.meli_percentage ?? item.meli_percentage,
    seller_percentage: context.seller_percentage ?? item.seller_percentage,
    discount_percentage: context.discount_percentage ?? item.discount_percentage,
    boosted_offer: context.boosted_offer ?? item.boosted_offer,
    discount_meli_boosted_percentage:
      context.discount_meli_boosted_percentage ?? item.discount_meli_boosted_percentage,
    discount_meli_boost_amount:
      context.discount_meli_boost_amount ?? item.discount_meli_boost_amount,
    total_price_for_boosted_offer:
      context.total_price_for_boosted_offer ?? item.total_price_for_boosted_offer,
  };
}

export function parsePromotionStockBounds(stock?: MlPromotionItemStock): {
  stockMin: number | null;
  stockMax: number | null;
} {
  if (stock == null) return { stockMin: null, stockMax: null };
  // Número isolado = teto (não piso). Antes tratávamos como min=1 e o lote enviava stock:1.
  if (typeof stock === "number") return { stockMin: null, stockMax: stock };
  return {
    stockMin: stock.min ?? null,
    stockMax: stock.max ?? null,
  };
}

/** Tipos que exigem estoque reservado na ativação. */
export const PROMOTION_TYPES_REQUIRING_STOCK = new Set(["LIGHTNING", "UNHEALTHY_STOCK"]);

/**
 * Calcula o estoque a reservar na ativação.
 * Oferta relâmpago (ML): em geral maior que 5 e menor que 11 → 6–10.
 * Regra de negócio: com availableQuantity > 5, tenta ativar com valor válido na faixa.
 */
export function resolveActivationStock(params: {
  promotionType: string;
  availableQuantity?: number | null;
  stockMin?: number | null;
  stockMax?: number | null;
  requestedStock?: number | null;
}): { stock: number } | { error: string } {
  const { promotionType, availableQuantity, requestedStock } = params;
  const hasAvailable = availableQuantity != null;
  const available = availableQuantity ?? 0;

  if (promotionType === "LIGHTNING") {
    // Preferir faixa retornada pelo ML (`stock.min` / `stock.max`). Fallback 6–10 só se a API não informar.
    let min = params.stockMin;
    let max = params.stockMax;
    if (min == null && max == null) {
      min = 6;
      max = 10;
    } else {
      min = min ?? 1;
      if (max == null || max < min) max = min;
    }
    if (hasAvailable) max = Math.min(max, available);

    if (hasAvailable && available < min) {
      return {
        error: `Estoque insuficiente: a Oferta relâmpago exige entre ${min} e ${params.stockMax ?? max} unidades (disponível: ${available}).`,
      };
    }

    if (hasAvailable && max < min) {
      return {
        error: `Estoque insuficiente: a Oferta relâmpago exige entre ${min} e ${params.stockMax ?? max} unidades (disponível: ${available}).`,
      };
    }

    let stock = requestedStock ?? min;
    if (stock < min || stock > max) stock = min;
    stock = Math.min(Math.max(stock, min), max);
    return { stock };
  }

  if (!PROMOTION_TYPES_REQUIRING_STOCK.has(promotionType) && promotionType !== "DOD") {
    if (requestedStock != null && requestedStock >= 1) return { stock: requestedStock };
    return { error: "Quantidade de estoque não informada" };
  }

  const min = params.stockMin ?? 1;
  let max = params.stockMax ?? (hasAvailable && available > 0 ? available : min);
  if (hasAvailable && available > 0) max = Math.min(max, available);

  if (hasAvailable && available > 0 && available < min) {
    return {
      error: `Estoque insuficiente: necessário no mínimo ${min} unidade(s) (disponível: ${available}).`,
    };
  }

  let stock = requestedStock ?? min;
  if (stock < min || stock > max) stock = min;
  stock = Math.min(Math.max(stock, min), max);
  if (stock < 1) return { error: "Quantidade de estoque não informada" };
  return { stock };
}

async function loadItemStockContext(
  accountId: string,
  itemId: string,
  promotionId: string,
  promotionType: string,
  options?: { skipAvailableQuantity?: boolean },
): Promise<{
  stockMin: number | null;
  stockMax: number | null;
  availableQuantity: number | null;
  suggestedPrice: number | null;
  minDiscountedPrice: number | null;
  maxDiscountedPrice: number | null;
  originalPrice: number | null;
  offerId?: string;
}> {
  let stockMin: number | null = null;
  let stockMax: number | null = null;
  let suggestedPrice: number | null = null;
  let minDiscountedPrice: number | null = null;
  let maxDiscountedPrice: number | null = null;
  let originalPrice: number | null = null;
  let offerId: string | undefined;

  try {
    const [items, contexts] = await Promise.all([
      listPromotionItems(accountId, promotionId, promotionType, {
        itemId,
        bypassCache: true,
      }),
      fetchMlItemPromotions(accountId, itemId),
    ]);
    const fromList = items.find((x) => x.id === itemId);
    const ctx = findPromotionItemContext(contexts, promotionId, promotionType, {
      preferStatus: fromList?.status ?? "candidate",
    });
    const merged = fromList
      ? mergePromotionItemWithContext(fromList, ctx)
      : ctx
        ? mergePromotionItemWithContext(
            {
              id: itemId,
              status: "candidate",
              original_price: ctx.original_price,
              price: ctx.price,
              suggested_discounted_price: ctx.suggested_discounted_price,
              min_discounted_price: ctx.min_discounted_price,
              max_discounted_price: ctx.max_discounted_price,
              seller_percentage: ctx.seller_percentage,
              meli_percentage: ctx.meli_percentage,
              discount_percentage: ctx.discount_percentage,
              total_price_for_boosted_offer: ctx.total_price_for_boosted_offer,
              offer_id: ctx.ref_id ?? null,
              stock: ctx.stock,
            },
            ctx,
          )
        : null;

    if (merged) {
      const bounds = parsePromotionStockBounds(merged.stock);
      stockMin = bounds.stockMin;
      stockMax = bounds.stockMax;
      suggestedPrice = resolveMlSuggestedPrice(merged, promotionType);
      minDiscountedPrice = merged.min_discounted_price ?? null;
      maxDiscountedPrice = merged.max_discounted_price ?? null;
      originalPrice = merged.original_price ?? null;
      offerId =
        pickActivationOfferId(contexts, promotionId, promotionType) ??
        resolveOfferIdFromMlItem(merged);
    }
  } catch {
    // enriquecimento opcional
  }

  let availableQuantity: number | null = null;
  if (!options?.skipAvailableQuantity) {
    try {
      const enriched = await enrichItemsWithProducts(accountId, [{ id: itemId, status: "candidate" }]);
      availableQuantity = enriched[0]?.availableQuantity ?? null;
    } catch {
      // opcional
    }
  }

  return {
    stockMin,
    stockMax,
    availableQuantity,
    suggestedPrice,
    minDiscountedPrice,
    maxDiscountedPrice,
    originalPrice,
    offerId,
  };
}

/** Mantém deal_price dentro da faixa credível do ML. */
function clampDealPriceToCredibilityBounds(
  price: number,
  bounds: { min: number | null; max: number | null },
): number {
  let next = Math.round(price * 100) / 100;
  if (bounds.max != null && next > bounds.max) next = bounds.max;
  if (bounds.min != null && next < bounds.min) next = bounds.min;
  return Math.round(next * 100) / 100;
}

/**
 * Resolve o deal_price a enviar ao ML:
 * 1) preço sugerido fresco quando o cliente não enviou preço (ativação em massa)
 * 2) preço do cliente limitado à faixa fresca min/max_discounted
 * 3) se ainda inválido, cai no sugerido fresco
 *
 * Para LIGHTNING, o sugerido (`price` do candidato) é enviado sem arredondar para fora
 * do valor exato retornado pelo ML — a credibilidade exige o valor sugerido.
 */
function resolveFreshDealPrice(
  requested: number | null | undefined,
  ctx: {
    suggestedPrice: number | null;
    minDiscountedPrice: number | null;
    maxDiscountedPrice: number | null;
    originalPrice: number | null;
  },
  promotionType?: string,
): number | null {
  const bounds = {
    min: ctx.minDiscountedPrice,
    max: ctx.maxDiscountedPrice ?? ctx.originalPrice,
  };

  const suggestedRaw =
    ctx.suggestedPrice != null && ctx.suggestedPrice > 0 ? ctx.suggestedPrice : null;

  // LIGHTNING: preferir o sugerido fresco sem clamp agressivo (evita ERROR_CREDIBILITY).
  if (promotionType === "LIGHTNING") {
    if (requested == null) {
      return suggestedRaw != null ? Math.round(suggestedRaw * 100) / 100 : null;
    }
    const clamped = clampDealPriceToCredibilityBounds(requested, bounds);
    if (
      suggestedRaw != null &&
      ((bounds.max != null && requested > bounds.max) ||
        (bounds.min != null && requested < bounds.min))
    ) {
      return Math.round(suggestedRaw * 100) / 100;
    }
    return clamped;
  }

  const suggested =
    suggestedRaw != null ? clampDealPriceToCredibilityBounds(suggestedRaw, bounds) : null;

  // Ativação em massa / sem preço: sempre preferir sugerido fresco do ML
  if (requested == null) {
    return suggested;
  }

  const clamped = clampDealPriceToCredibilityBounds(requested, bounds);
  // Se o preço do card/cliente ficou fora da faixa e há sugerido, use o sugerido
  if (
    suggested != null &&
    ((bounds.max != null && requested > bounds.max) ||
      (bounds.min != null && requested < bounds.min))
  ) {
    return suggested;
  }
  return clamped;
}

export type EnrichedPromotionItem = MlPromotionItem & {
  productId?: string | null;
  title?: string | null;
  sku?: string | null;
  thumbnail?: string | null;
  permalink?: string | null;
  availableQuantity?: number | null;
  mlCategoryId?: string | null;
  listingType?: string | null;
  logisticType?: string | null;
  isFull?: boolean | null;
  isFlex?: boolean | null;
  /** Inventário geral / Custos (relatórios) — por SKU do usuário */
  taxPercent?: number | null;
  purchasePrice?: number | null;
};

export type SkuFinancials = {
  taxPercent: number | null;
  purchasePrice: number | null;
};

/** Imposto (%) e preço de compra salvos em Inventário Geral / Custos (relatórios). */
export async function loadInventorySkuFinancialsMap(
  userId: string,
  skus: string[],
): Promise<Map<string, SkuFinancials>> {
  const unique = [...new Set(skus.map((s) => s.trim()).filter(Boolean))];
  const map = new Map<string, SkuFinancials>();
  if (unique.length === 0) return map;

  try {
    const db = getDb();
    const rows = await db
      .select({
        sku: inventorySkuFinancialsTable.sku,
        taxPercent: inventorySkuFinancialsTable.taxPercent,
        purchasePrice: inventorySkuFinancialsTable.purchasePrice,
      })
      .from(inventorySkuFinancialsTable)
      .where(
        and(
          eq(inventorySkuFinancialsTable.userId, userId),
          inArray(inventorySkuFinancialsTable.sku, unique),
        ),
      );

    for (const row of rows) {
      map.set(row.sku, {
        taxPercent: row.taxPercent != null ? Number(row.taxPercent) : null,
        purchasePrice: row.purchasePrice != null ? Number(row.purchasePrice) : null,
      });
    }
  } catch {
    // migração ausente ou tabela indisponível — não quebra promoções
  }

  return map;
}

export async function attachInventorySkuFinancials<T extends { sku?: string | null }>(
  userId: string,
  rows: T[],
): Promise<(T & SkuFinancials)[]> {
  const map = await loadInventorySkuFinancialsMap(
    userId,
    rows.map((r) => r.sku ?? "").filter(Boolean),
  );
  return rows.map((row) => {
    const fin = row.sku ? map.get(row.sku) : undefined;
    return {
      ...row,
      taxPercent: fin?.taxPercent ?? null,
      purchasePrice: fin?.purchasePrice ?? null,
    };
  });
}


export type InboxEntry = {
  itemId: string;
  promotionId: string;
  promotionType: string;
  promotionName?: string | null;
  promotionStatus?: string | null;
  deadlineDate?: string | null;
  itemStatus: string;
  accountId: string;
  accountNickname?: string | null;
  originalPrice?: number | null;
  suggestedDiscountedPrice?: number | null;
  minDiscountedPrice?: number | null;
  maxDiscountedPrice?: number | null;
  maxOriginalPrice?: number | null;
  stockMin?: number | null;
  stockMax?: number | null;
  startDate?: string | null;
  endDate?: string | null;
  title?: string | null;
  sku?: string | null;
  thumbnail?: string | null;
  permalink?: string | null;
  availableQuantity?: number | null;
  discountPercent?: number | null;
  offerId?: string | null;
  netProceeds?: { amount: number; currency?: string | null } | null;
  feeSubsidyAmount?: number | null;
  taxPercent?: number | null;
  purchasePrice?: number | null;
  /** Preço cru da lista da campanha. Só serve para o enriquecimento; não vai na resposta. */
  candidatePrice?: number | null;
  candidateSuggestedPrice?: number | null;
  candidateDiscountPercentage?: number | null;
  candidateSellerPercentage?: number | null;
  candidateMeliPercentage?: number | null;
  logisticType?: string | null;
  isFull?: boolean | null;
  isFlex?: boolean | null;
};

export type PromotionSummary = {
  totalCampaigns: number;
  activeCampaigns: number;
  candidateItems: number;
  expiringToday: number;
  accounts: Array<{
    accountId: string;
    nickname: string | null;
    campaigns: number;
    candidates: number;
  }>;
};

export type ActivatePromotionItemBody = {
  promotionId: string;
  promotionType: string;
  dealPrice?: number;
  topDealPrice?: number;
  stock?: number;
  offerId?: string;
  /** Confirmado pelo vendedor: encerra o desconto individual ativo e tenta a campanha de novo. */
  replaceBlockingPriceDiscount?: boolean;
};

export function normalizePromotionOfferId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim();
  if (!id || id === "null") return undefined;
  return id;
}

/** O DELETE do ML só aceita o id da oferta ativa (OFFER-…). CANDIDATE-… é recusado como se faltasse o id. */
export function isDeletablePromotionOfferId(value: string): boolean {
  return value.startsWith("OFFER-");
}

/** No ML, a oferta ativa repete o sufixo do candidato: CANDIDATE-MLB1-99 vira OFFER-MLB1-99. */
export function candidateIdToOfferId(value: string): string | undefined {
  if (!value.startsWith("CANDIDATE-")) return undefined;
  const offerId = `OFFER-${value.slice("CANDIDATE-".length)}`;
  return isDeletablePromotionOfferId(offerId) ? offerId : undefined;
}

export function collectOfferIdsDeep(value: unknown, depth = 0): string[] {
  if (depth > 4 || value == null) return [];
  if (typeof value === "string") {
    const direct = normalizePromotionOfferId(value);
    const matches = value.match(/\b(?:OFFER|CANDIDATE)-[A-Z]{3}\d+-\d+\b/g) ?? [];
    return [direct, ...matches].filter((id): id is string => {
      const normalized = normalizePromotionOfferId(id);
      return normalized != null && (normalized.startsWith("OFFER-") || normalized.startsWith("CANDIDATE-"));
    }).map((id) => normalizePromotionOfferId(id)!);
  }
  if (Array.isArray(value)) return value.flatMap((entry) => collectOfferIdsDeep(entry, depth + 1));
  if (typeof value === "object") {
    return Object.values(value).flatMap((entry) => collectOfferIdsDeep(entry, depth + 1));
  }
  return [];
}

/** Ordem de tentativa no DELETE: oferta ativa, gêmea do candidato e qualquer outro id. */
export function offerIdsForDeletion(ids: Iterable<string>): string[] {
  const unique = [...new Set([...ids].map((id) => normalizePromotionOfferId(id)).filter((id): id is string => id != null))];
  const offers = unique.filter(isDeletablePromotionOfferId);
  const twins = unique
    .map(candidateIdToOfferId)
    .filter((id): id is string => id != null);
  const others = unique.filter((id) => !id.startsWith("OFFER-") && !id.startsWith("CANDIDATE-"));
  return [...new Set([...offers, ...twins, ...others])];
}

export function preferPromotionOfferId(...values: unknown[]): string | undefined {
  const ids = values
    .flatMap((value) => collectOfferIdsDeep(value))
    .filter((id, index, all) => all.indexOf(id) === index);
  return ids.find(isDeletablePromotionOfferId) ?? ids[0];
}

export function resolveOfferIdFromMlItem(item: Pick<MlPromotionItem, "offer_id">): string | undefined {
  return normalizePromotionOfferId(item.offer_id);
}

export function findPromotionItemContext(
  contexts: MlItemPromotionContext[],
  promotionId: string,
  promotionType: string,
  options?: { preferStatus?: string | null },
): MlItemPromotionContext | undefined {
  const sameType = contexts.filter((c) => c.type === promotionType);
  if (sameType.length === 0) return undefined;
  const sameId = sameType.filter((c) => c.id === promotionId);
  const blankId = sameType.filter((c) => c.id == null || c.id === "");
  // Sem o id desta campanha, não usar a oferta iniciada de outra campanha do mesmo tipo.
  const pool = sameId.length > 0 ? sameId : blankId;
  if (pool.length === 0) return undefined;
  const prefer = options?.preferStatus;
  if (prefer) {
    const match = pool.find((c) => c.status === prefer);
    if (match) return match;
  }
  return (
    pool.find((c) => c.status === "started") ??
    pool.find((c) => c.status === "pending" || c.status === "sync_requested") ??
    pool[0]
  );
}

const PARTICIPATING_CONTEXT_STATUSES = new Set([
  "started",
  "pending",
  "sync_requested",
  "active",
  "programmed",
]);

function contextStatus(context: MlItemPromotionContext): string {
  const status = context.status;
  if (typeof status === "string") return status.toLowerCase();
  return "";
}

function collectContextOfferIds(
  contexts: MlItemPromotionContext[],
  promotionId: string,
  promotionType: string,
): string[] {
  const sameType = contexts.filter((context) => !context.type || context.type === promotionType);
  const participating = (context: MlItemPromotionContext) =>
    PARTICIPATING_CONTEXT_STATUSES.has(contextStatus(context));
  const ranked = [
    ...sameType.filter((context) => context.id === promotionId && participating(context)),
    ...sameType.filter(participating),
    ...sameType.filter((context) => context.id === promotionId),
    ...sameType,
    ...contexts,
  ];
  return ranked.flatMap((context) => collectOfferIdsDeep(context));
}

export async function resolvePromotionOfferId(
  accountId: string,
  itemId: string,
  promotionId: string,
  promotionType: string,
  seed?: MlPromotionItem | null,
): Promise<string | undefined> {
  try {
    const contexts = await fetchMlItemPromotions(accountId, itemId);
    const picked = pickActivationOfferId(contexts, promotionId, promotionType);
    if (picked) return picked;
  } catch {
    // a lista do anúncio é a fonte do convite; segue para a campanha
  }

  const fromSeed = seed ? resolveOfferIdFromMlItem(seed) : undefined;
  if (fromSeed?.startsWith("CANDIDATE-")) return fromSeed;

  try {
    const items = await listPromotionItems(accountId, promotionId, promotionType, {
      itemId,
      status: "candidate",
      bypassCache: true,
    });
    const match = items.find((item) => !item.id || item.id === itemId);
    const id = match ? resolveOfferIdFromMlItem(match) : undefined;
    if (id) return id;
  } catch {
    // sem oferta desta campanha
  }

  return fromSeed;
}

async function resolvePromotionOfferIdsForDeletion(
  accountId: string,
  itemId: string,
  promotionId: string,
  promotionType: string,
  hintedOfferId?: string | null,
): Promise<string[]> {
  const found = collectOfferIdsDeep(hintedOfferId);
  const [startedResult, pendingResult, anyResult, contextsResult] = await Promise.allSettled([
    listPromotionItems(accountId, promotionId, promotionType, {
      itemId,
      status: "started",
      bypassCache: true,
    }),
    listPromotionItems(accountId, promotionId, promotionType, {
      itemId,
      status: "pending",
      bypassCache: true,
    }),
    listPromotionItems(accountId, promotionId, promotionType, {
      itemId,
      bypassCache: true,
    }),
    fetchMlItemPromotions(accountId, itemId),
  ]);

  for (const result of [startedResult, pendingResult, anyResult]) {
    if (result.status !== "fulfilled") continue;
    for (const item of result.value) {
      if (item.id && item.id !== itemId) continue;
      found.push(...collectOfferIdsDeep(item));
    }
  }
  if (contextsResult.status === "fulfilled") {
    found.push(...collectContextOfferIds(contextsResult.value, promotionId, promotionType));
  }

  if (!offerIdsForDeletion(found).some(isDeletablePromotionOfferId)) {
    try {
      const started = await listAllPromotionItems(accountId, promotionId, promotionType, {
        status: "started",
        bypassCache: true,
      });
      const match = started.find((item) => item.id === itemId);
      if (match) found.push(...collectOfferIdsDeep(match));
    } catch {
      // a lista filtrada por item já foi tentada
    }
  }

  return offerIdsForDeletion(found);
}

function mlErrorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isRetryableOfferIdError(err: unknown): boolean {
  const text = mlErrorText(err);
  return /offer id is required|offer_id is required|invalid offer|offer not found|does not exist/i.test(text);
}

export function invalidatePromotionsCache(accountId?: string): void {
  liveOffersCache.clear();
  if (!accountId) {
    promotionsListCache.clear();
    promotionItemsCache.clear();
    return;
  }
  for (const key of [...promotionsListCache.keys()]) {
    if (key.startsWith(`${accountId}:`)) promotionsListCache.delete(key);
  }
  for (const key of [...promotionItemsCache.keys()]) {
    if (key.startsWith(`${accountId}:`)) promotionItemsCache.delete(key);
  }
}

function translateMlStockMessage(message: string): string | null {
  const stockGreaterLess = message.match(
    /Stock must be greater than (\d+) and less than (\d+)/i,
  );
  if (stockGreaterLess) {
    return `O estoque reservado deve ser maior que ${stockGreaterLess[1]} e menor que ${stockGreaterLess[2]}.`;
  }
  const stockBetween = message.match(/Stock must be between (\d+) and (\d+)/i);
  if (stockBetween) {
    return `O estoque reservado deve estar entre ${stockBetween[1]} e ${stockBetween[2]}.`;
  }
  const stockMinOnly = message.match(/Stock must be greater than (\d+)/i);
  if (stockMinOnly) {
    return `O estoque reservado deve ser maior que ${stockMinOnly[1]}.`;
  }
  const stockMaxOnly = message.match(/Stock must be less than (\d+)/i);
  if (stockMaxOnly) {
    return `O estoque reservado deve ser menor que ${stockMaxOnly[1]}.`;
  }
  return null;
}

export function mapMlPromotionError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg === "OFFER_ID_REQUIRED" || msg.includes("Offer id is required")) {
    return "Esta campanha exige o identificador da oferta. Atualize a página e tente novamente.";
  }
  const mlBody = msg.replace(/^ML API \d+: /, "");
  try {
    const parsed = JSON.parse(mlBody) as { message?: string };
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      if (parsed.message === "Offer id is required") {
        return "Esta campanha exige o identificador da oferta. Atualize a página e tente novamente.";
      }
      if (/no candidates found for item/i.test(parsed.message)) {
        return "Este anúncio não é candidato desta campanha no Mercado Livre. Atualize a lista e tente de novo.";
      }
      if (/OFFER_SIBLING_CREATION_IN_PROCESS|sibling offer/i.test(parsed.message)) {
        return "O Mercado Livre ainda está criando outra oferta desta família. Aguarde alguns minutos e tente de novo.";
      }
      const stockPt = translateMlStockMessage(parsed.message);
      if (stockPt) return stockPt;
      return parsed.message;
    }
  } catch {
    // not JSON
  }
  const stockFromRaw = translateMlStockMessage(msg) ?? translateMlStockMessage(mlBody);
  if (stockFromRaw) return stockFromRaw;
  if (msg.includes("ERROR_CREDIBILITY_DISCOUNTED_PRICE") || /discounted price is not credible/i.test(msg)) {
    return "O Mercado Livre rejeitou o preço da oferta por critérios de credibilidade. O candidato pode ter sido recalculado ou perdido a elegibilidade; atualize a lista e tente ativar individualmente para revisar a faixa de preço.";
  }
  if (
    msg.includes("buyer_discount_not_in_range") ||
    /buyers_discount_percentage parameter must be in range/i.test(msg)
  ) {
    return "O desconto deve estar entre 5% e 80%.";
  }
  if (msg.includes("best_buyer_discount") || /loyal.?buyer/i.test(msg)) {
    return "O desconto exclusivo para meli+/níveis 3–6 precisa ser maior que o desconto geral (diferença mínima de 5% até 35%, ou 10% acima disso).";
  }
  if (/no candidates found for item/i.test(msg) || /no candidates found for item/i.test(mlBody)) {
    return "Este anúncio não é candidato desta campanha no Mercado Livre. Atualize a lista e tente de novo.";
  }
  if (
    /OFFER_SIBLING_CREATION_IN_PROCESS/i.test(msg) ||
    /OFFER_SIBLING_CREATION_IN_PROCESS/i.test(mlBody) ||
    /sibling offer/i.test(msg) ||
    /sibling offer/i.test(mlBody)
  ) {
    return "O Mercado Livre ainda está criando outra oferta desta família. Aguarde alguns minutos e tente de novo.";
  }
  if (msg.includes("Preço promocional credível não disponível")) {
    return msg.replace(/^ML API \d+: /, "");
  }
  if (
    msg.includes("MINIMUM_DISCOUNT_PERCENT") ||
    /more than 5 Percent of Initial Price/i.test(msg)
  ) {
    return ML_MINIMUM_DISCOUNT_MESSAGE;
  }
  if (msg.includes("403")) {
    return "Acesso negado. Verifique reputação verde e permissões da conta.";
  }
  if (msg.includes("429") || /rate limited/i.test(msg)) {
    return "Limite de requisições do Mercado Livre. Tente novamente em instantes.";
  }
  return msg.replace(/^ML API \d+: /, "");
}

function calcDiscountPercent(
  original: number | null | undefined,
  discounted: number | null | undefined,
): number | null {
  if (original == null || discounted == null || original <= 0 || discounted >= original) {
    return null;
  }
  return Math.round(((original - discounted) / original) * 100);
}

export async function listSellerPromotions(
  accountId: string,
  mlUserId: string,
  options?: { bypassCache?: boolean },
): Promise<MlPromotion[]> {
  const cacheKey = `${accountId}:list`;
  if (!options?.bypassCache) {
    const cached = promotionsListCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) return cached.data;
  }

  const path = `/seller-promotions/users/${encodeURIComponent(mlUserId)}?app_version=v2`;
  const res = await ml.get<{ results?: MlPromotion[] }>(accountId, path);
  const data = res.results ?? [];

  promotionsListCache.set(cacheKey, { data, expiresAt: Date.now() + CACHE_TTL_MS });
  return data;
}

export async function getPromotionDetail(
  accountId: string,
  promotionId: string,
  promotionType: string,
): Promise<MlPromotion> {
  const path =
    `/seller-promotions/promotions/${encodeURIComponent(promotionId)}` +
    `?promotion_type=${encodeURIComponent(promotionType)}&app_version=v2`;
  return ml.get<MlPromotion>(accountId, path);
}

/** Detalhe da campanha; se GET /promotions/{id} falhar, usa a lista do vendedor (ex.: LIGHTNING). */
export async function resolvePromotionDetail(
  accountId: string,
  mlUserId: string,
  promotionId: string,
  promotionType: string,
  options?: { bypassCache?: boolean },
): Promise<MlPromotion | null> {
  try {
    return await getPromotionDetail(accountId, promotionId, promotionType);
  } catch {
    const promos = await listSellerPromotions(accountId, mlUserId, options);
    return promos.find((p) => p.id === promotionId && p.type === promotionType) ?? null;
  }
}

const ML_PROMOTION_ITEMS_PAGE = 50;
const ML_PROMOTION_ITEMS_MAX_PAGES = 60;

type MlPromotionItemsResponse = {
  results?: MlPromotionItem[];
  paging?: {
    total?: number;
    limit?: number;
    searchAfter?: string | null;
    search_after?: string | null;
  } | unknown[] | null;
};

function readSearchAfter(paging: MlPromotionItemsResponse["paging"]): string | null {
  if (!paging || Array.isArray(paging) || typeof paging !== "object") return null;
  const record = paging as { searchAfter?: unknown; search_after?: unknown };
  const value = record.searchAfter ?? record.search_after;
  return typeof value === "string" && value.length > 0 ? value : null;
}

async function fetchPromotionItemsPage(
  accountId: string,
  promotionId: string,
  promotionType: string,
  filters?: {
    status?: string;
    statusItem?: string;
    itemId?: string;
    limit?: number;
    searchAfter?: string | null;
    bypassCache?: boolean;
  },
): Promise<{ results: MlPromotionItem[]; searchAfter: string | null }> {
  const limit = Math.min(filters?.limit ?? ML_PROMOTION_ITEMS_PAGE, ML_PROMOTION_ITEMS_PAGE);
  const searchAfter = filters?.searchAfter ?? "";
  const cacheKey = `${accountId}:items:${promotionId}:${promotionType}:${filters?.status ?? ""}:${filters?.statusItem ?? ""}:${filters?.itemId ?? ""}:${limit}:${searchAfter}`;
  if (!filters?.bypassCache && !searchAfter) {
    const cached = promotionItemsCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return { results: cached.data, searchAfter: null };
    }
  }

  const params = new URLSearchParams({
    promotion_type: promotionType,
    app_version: "v2",
  });
  if (filters?.status) params.set("status", filters.status);
  if (filters?.statusItem) params.set("status_item", filters.statusItem);
  if (filters?.itemId) params.set("item_id", filters.itemId);
  params.set("limit", String(limit));
  if (searchAfter) params.set("search_after", searchAfter);

  const path =
    `/seller-promotions/promotions/${encodeURIComponent(promotionId)}/items?${params.toString()}`;
  const res = await ml.get<MlPromotionItemsResponse>(accountId, path);
  const results = res.results ?? [];
  const next = readSearchAfter(res.paging);

  if (!filters?.bypassCache && !searchAfter) {
    promotionItemsCache.set(cacheKey, { data: results, expiresAt: Date.now() + CACHE_TTL_MS });
  }
  return { results, searchAfter: next };
}

export async function listPromotionItems(
  accountId: string,
  promotionId: string,
  promotionType: string,
  filters?: {
    status?: string;
    statusItem?: string;
    itemId?: string;
    limit?: number;
    offset?: number;
    bypassCache?: boolean;
  },
): Promise<MlPromotionItem[]> {
  // A API v2 pagina com search_after. offset não avança a lista e repetiria a primeira página.
  if (filters?.offset && filters.offset > 0) return [];
  const page = await fetchPromotionItemsPage(accountId, promotionId, promotionType, filters);
  return page.results;
}

/** Todas as páginas de itens da campanha. O Mercado Livre devolve no máximo 50 por chamada. */
export async function listAllPromotionItems(
  accountId: string,
  promotionId: string,
  promotionType: string,
  filters?: {
    status?: string;
    statusItem?: string;
    itemId?: string;
    bypassCache?: boolean;
  },
): Promise<MlPromotionItem[]> {
  if (filters?.itemId) {
    const page = await fetchPromotionItemsPage(accountId, promotionId, promotionType, filters);
    return page.results;
  }

  const cacheKey = `${accountId}:items-all:${promotionId}:${promotionType}:${filters?.status ?? ""}:${filters?.statusItem ?? ""}`;
  if (!filters?.bypassCache) {
    const cached = promotionItemsCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) return cached.data;
  }

  const pages: Array<{ results: MlPromotionItem[]; searchAfter: string | null }> = [];
  let searchAfter: string | null = null;

  for (let page = 0; page < ML_PROMOTION_ITEMS_MAX_PAGES; page++) {
    const batch = await fetchPromotionItemsPage(accountId, promotionId, promotionType, {
      status: filters?.status,
      statusItem: filters?.statusItem,
      searchAfter,
      bypassCache: true,
    });
    pages.push({ results: batch.results, searchAfter: batch.searchAfter });
    const added =
      collectPromotionItemPages(pages).length -
      collectPromotionItemPages(pages.slice(0, -1)).length;
    if (!batch.searchAfter || batch.results.length === 0 || added === 0) {
      break;
    }
    if (pages.slice(0, -1).some((previous) => previous.searchAfter === batch.searchAfter)) {
      break;
    }
    searchAfter = batch.searchAfter;
  }

  const all = collectPromotionItemPages(pages);

  promotionItemsCache.set(cacheKey, { data: all, expiresAt: Date.now() + CACHE_TTL_MS });
  return all;
}

export async function enrichItemsWithProducts(
  accountId: string,
  items: MlPromotionItem[],
): Promise<EnrichedPromotionItem[]> {
  if (items.length === 0) return [];

  const db = getDb();
  const itemIds = items.map((i) => i.id);
  const prods = await db
    .select({
      id: productsTable.id,
      mlItemId: productsTable.mlItemId,
      title: productsTable.title,
      sku: productsTable.sku,
      thumbnail: productsTable.thumbnail,
      permalink: productsTable.permalink,
      availableQuantity: productsTable.availableQuantity,
      mlCategoryId: productsTable.mlCategoryId,
      listingType: productsTable.listingType,
      logisticType: productsTable.logisticType,
      isFull: productsTable.isFull,
      isFlex: productsTable.isFlex,
    })
    .from(productsTable)
    .where(and(eq(productsTable.accountId, accountId), inArray(productsTable.mlItemId, itemIds)));

  const byItemId = Object.fromEntries(prods.map((p) => [p.mlItemId, p]));
  const [account] = await db
    .select({ userId: accountsTable.userId })
    .from(accountsTable)
    .where(eq(accountsTable.id, accountId))
    .limit(1);
  const stockBundle = account
    ? await loadListingStock(
        account.userId,
        [accountId],
        prods.flatMap((product) =>
          product.id
            ? [
                {
                  id: product.id,
                  sku: product.sku,
                  isFull: product.isFull,
                  isFlex: product.isFlex,
                  logisticType: product.logisticType,
                  availableQuantity: product.availableQuantity,
                },
              ]
            : [],
        ),
      )
    : null;

  return items.map((item) => {
    const p = byItemId[item.id];
    const lines = p?.id ? stockBundle?.linesByProductId.get(p.id) : undefined;
    return {
      ...item,
      productId: p?.id ?? null,
      title: p?.title ?? null,
      sku: p?.sku ?? null,
      thumbnail: p?.thumbnail ?? null,
      permalink: p?.permalink ?? null,
      availableQuantity: lines ? sellableQuantity(lines) : (p?.availableQuantity ?? null),
      mlCategoryId: p?.mlCategoryId ?? null,
      listingType: p?.listingType ?? null,
      logisticType: p?.logisticType ?? null,
      isFull: p?.isFull ?? null,
      isFlex: p?.isFlex ?? null,
    };
  });
}

async function listPromotionItemIdsByStatus(
  accountId: string,
  promotionId: string,
  promotionType: string,
  status: string,
  options?: { bypassCache?: boolean },
): Promise<string[]> {
  const batch = await listAllPromotionItems(accountId, promotionId, promotionType, {
    status,
    bypassCache: options?.bypassCache,
  });
  const ids: string[] = [];
  for (const item of batch) {
    if (!item.id) continue;
    if (!item.status || isParticipatingPromotionItem(item.status)) ids.push(item.id);
  }
  return ids;
}

export type AccountPromotionInbox = {
  entries: InboxEntry[];
  /** MLB que já estão em promoção (criada/ativa), além dos candidatos. */
  activeItemIds: string[];
};

/**
 * A Central do anúncio lista convites que a varredura por campanha não devolve
 * (redução de tarifas e outras ofertas só em GET /seller-promotions/items/{id}).
 */
export async function appendItemLevelCandidates(
  accounts: Array<{ id: string; mlNickname: string | null }>,
  entries: InboxEntry[],
  search: string,
): Promise<InboxEntry[]> {
  const trimmed = search.trim();
  if (!trimmed || accounts.length === 0) return entries;

  const accountIds = accounts.map((account) => account.id);
  const nicknames = new Map(accounts.map((account) => [account.id, account.mlNickname]));
  const pattern = likeContains(trimmed);
  const matches = or(
    ilike(productsTable.sku, pattern),
    ilike(productsTable.mlItemId, pattern),
    ilike(productsTable.title, pattern),
  );
  if (!matches) return entries;

  const db = getDb();
  const products = await db
    .select({
      accountId: productsTable.accountId,
      mlItemId: productsTable.mlItemId,
      title: productsTable.title,
      sku: productsTable.sku,
      thumbnail: productsTable.thumbnail,
      permalink: productsTable.permalink,
      availableQuantity: productsTable.availableQuantity,
      logisticType: productsTable.logisticType,
      isFull: productsTable.isFull,
      isFlex: productsTable.isFlex,
    })
    .from(productsTable)
    .where(
      and(
        inArray(productsTable.accountId, accountIds),
        isNotNull(productsTable.mlItemId),
        matches,
      ),
    );

  const seen = new Set(entries.map((entry) => itemCandidateKey(entry)));
  const additions: InboxEntry[] = [];

  for (let index = 0; index < products.length; index += 5) {
    const chunk = products.slice(index, index + 5);
    await Promise.all(
      chunk.map(async (product) => {
        if (!product.mlItemId) return;
        let contexts: MlItemPromotionContext[] = [];
        try {
          contexts = await fetchMlItemPromotions(product.accountId, product.mlItemId);
        } catch {
          return;
        }
        const source: ItemCandidateSource = {
          itemId: product.mlItemId,
          accountId: product.accountId,
          accountNickname: nicknames.get(product.accountId) ?? null,
          title: product.title,
          sku: product.sku,
          thumbnail: product.thumbnail,
          permalink: product.permalink,
          availableQuantity: product.availableQuantity,
          logisticType: product.logisticType,
          isFull: product.isFull,
          isFlex: product.isFlex,
        };
        for (const entry of itemCandidateInboxEntries(source, contexts, (item, promotionType) =>
          resolveMlSuggestedPrice(
            {
              status: item.status ?? "candidate",
              price: item.price ?? null,
              suggested_discounted_price: item.suggested_discounted_price ?? null,
              min_discounted_price: item.min_discounted_price ?? null,
              max_discounted_price: item.max_discounted_price ?? null,
              original_price: item.original_price ?? null,
              discount_percentage: item.discount_percentage ?? null,
              seller_percentage: item.seller_percentage ?? null,
              meli_percentage: item.meli_percentage ?? null,
            },
            promotionType,
          ),
        )) {
          const key = itemCandidateKey(entry);
          if (seen.has(key)) continue;
          seen.add(key);
          additions.push(entry);
        }
      }),
    );
  }

  return additions.length === 0 ? entries : [...entries, ...additions];
}

export async function aggregateInboxForAccount(
  accountId: string,
  mlUserId: string,
  accountNickname: string | null,
  options?: { bypassCache?: boolean },
): Promise<AccountPromotionInbox> {
  const promotions = await listSellerPromotions(accountId, mlUserId, options);
  const running = promotions.filter(isPromotionStillRunning);

  const inbox: InboxEntry[] = [];
  const activeItemIds: string[] = [];
  const chunkSize = 3;

  for (let i = 0; i < running.length; i += chunkSize) {
    const chunk = running.slice(i, i + chunkSize);
    await Promise.all(
      chunk.map(async (promo) => {
        await Promise.all(
          PARTICIPATING_ITEM_STATUSES.map(async (status) => {
            try {
              const ids = await listPromotionItemIdsByStatus(
                accountId,
                promo.id,
                promo.type,
                status,
                options,
              );
              activeItemIds.push(...ids);
            } catch {
              // este tipo de campanha pode não aceitar o status
            }
          }),
        );

        if (!isPromotionCurrentlyOpen(promo)) return;

        try {
          const items = await listAllPromotionItems(accountId, promo.id, promo.type, {
            status: "candidate",
            bypassCache: options?.bypassCache,
          });
          const enriched = await enrichItemsWithProducts(accountId, items);
          for (const item of enriched) {
            if (!isPromotionItemCandidate(item.status)) continue;
            if (isOutOfStock(item.availableQuantity)) continue;
            const suggested = resolveMlSuggestedPrice(item, promo.type);
            const original = item.original_price;
            const stockBounds = parsePromotionStockBounds(item.stock);
            inbox.push({
              itemId: item.id,
              promotionId: promo.id,
              promotionType: promo.type,
              promotionName: promo.name,
              promotionStatus: promo.status,
              deadlineDate: promo.deadline_date ?? promo.finish_date,
              itemStatus: item.status,
              accountId,
              accountNickname,
              originalPrice: original,
              suggestedDiscountedPrice: suggested,
              minDiscountedPrice: item.min_discounted_price,
              maxDiscountedPrice: item.max_discounted_price,
              maxOriginalPrice: item.max_original_price,
              stockMin: stockBounds.stockMin,
              stockMax: stockBounds.stockMax,
              startDate: item.start_date ?? promo.start_date,
              endDate: item.end_date ?? promo.finish_date,
              title: item.title,
              sku: item.sku,
              thumbnail: item.thumbnail,
              permalink: item.permalink,
              availableQuantity: item.availableQuantity,
              discountPercent: calcDiscountPercent(original, suggested),
              offerId: resolveOfferIdFromMlItem(item) ?? null,
              netProceeds: normalizeNetProceeds(item.net_proceeds),
              feeSubsidyAmount: resolveFeeSubsidyAmount(item),
              candidatePrice: item.price ?? null,
              candidateSuggestedPrice: item.suggested_discounted_price ?? null,
              candidateDiscountPercentage: item.discount_percentage ?? null,
              candidateSellerPercentage: item.seller_percentage ?? null,
              candidateMeliPercentage: item.meli_percentage ?? null,
              logisticType: item.logisticType ?? null,
              isFull: item.isFull ?? null,
              isFlex: item.isFlex ?? null,
            });
          }
        } catch {
          // skip campaign on ML error
        }
      }),
    );
  }

  return { entries: inbox, activeItemIds: [...new Set(activeItemIds)] };
}

type MlListingPriceRow = {
  listing_type_id?: string;
  sale_fee_amount?: number;
  sale_fee_details?: { fixed_fee?: number | null } | null;
};

/**
 * Custo de envio / operacional que o vendedor paga (aprox. nacional).
 * Usado quando listing_prices não embute fixed_fee (ex.: ME2 não-Flex < TH no MLB).
 */
export async function fetchSellerShippingListCost(
  accountId: string,
  params: {
    mlUserId: string;
    itemId: string;
    price: number;
  },
): Promise<number | null> {
  const { mlUserId, itemId, price } = params;
  if (!mlUserId || !itemId || !(price > 0)) return null;

  try {
    const qs = new URLSearchParams({
      item_id: itemId,
      item_price: String(price),
      verbose: "true",
    });
    const res = await ml.get<{
      coverage?: {
        all_country?: { list_cost?: number | null } | null;
      } | null;
      list_cost?: number | null;
    }>(accountId, `/users/${encodeURIComponent(mlUserId)}/shipping_options/free?${qs.toString()}`);

    const fromCoverage = res.coverage?.all_country?.list_cost;
    const cost = fromCoverage ?? res.list_cost;
    if (cost == null || !Number.isFinite(cost) || cost < 0) return null;
    return Math.round(cost * 100) / 100;
  } catch {
    return null;
  }
}

function pickListingPriceRow(
  res: MlListingPriceRow | MlListingPriceRow[],
  listingType?: string | null,
): MlListingPriceRow | null {
  if (Array.isArray(res)) {
    if (listingType) {
      const match = res.find((r) => r.listing_type_id === listingType);
      if (match) return match;
    }
    return res[0] ?? null;
  }
  return res ?? null;
}

/**
 * Estima "você recebe" via tarifa de listagem ML (+ frete/custo operacional quando aplicável)
 * quando a API de promoções não envia net_proceeds.
 *
 * Importante (MLB desde mar/2026): sem logistic_type/shipping_mode o fixed_fee/custo
 * operacional não bate com a Central de Promoções. Para ME2 (exceto Flex) o custo
 * operacional costuma vir do shipping_options, não do sale_fee.
 */
export async function estimateNetProceedsFromListingPrice(
  accountId: string,
  params: {
    price: number;
    categoryId?: string | null;
    listingType?: string | null;
    logisticType?: string | null;
    feeSubsidyAmount?: number | null;
    siteId?: string;
    itemId?: string | null;
    mlUserId?: string | null;
  },
): Promise<number | null> {
  const {
    price,
    categoryId,
    listingType,
    logisticType,
    feeSubsidyAmount,
    siteId = "MLB",
    itemId,
    mlUserId,
  } = params;
  if (!categoryId || !(price > 0)) return null;

  try {
    const qs = new URLSearchParams({
      price: String(price),
      category_id: categoryId,
      currency_id: siteId === "MLB" ? "BRL" : siteId === "MLA" ? "ARS" : "BRL",
    });
    if (listingType) qs.set("listing_type_id", listingType);

    const primaryLogistic = normalizePrimaryLogisticType(logisticType);
    const shippingMode = resolveMlShippingMode(logisticType);
    if (primaryLogistic) qs.set("logistic_type", primaryLogistic);
    if (shippingMode) qs.set("shipping_mode", shippingMode);

    const res = await ml.get<MlListingPriceRow | MlListingPriceRow[]>(
      accountId,
      `/sites/${siteId}/listing_prices?${qs.toString()}`,
    );

    const row = pickListingPriceRow(res, listingType);
    const fee = row?.sale_fee_amount;
    if (fee == null || !Number.isFinite(fee)) return null;

    const fixedFee = row?.sale_fee_details?.fixed_fee;
    const fixedEmbedded = fixedFee != null && Number.isFinite(fixedFee) && fixedFee > 0;

    // Se o fixed_fee já veio na tarifa, não desconta frete de novo.
    // Caso contrário (comum em ME2 < R$79), busca custo operacional/frete do anúncio.
    let shippingCost = 0;
    if (!fixedEmbedded && itemId && mlUserId) {
      const listCost = await fetchSellerShippingListCost(accountId, {
        mlUserId,
        itemId,
        price,
      });
      if (listCost != null && listCost > 0) {
        shippingCost = listCost;
      }
    }

    const subsidy = feeSubsidyAmount != null && feeSubsidyAmount > 0 ? feeSubsidyAmount : 0;
    return Math.round((price - fee - shippingCost + subsidy) * 100) / 100;
  } catch {
    return null;
  }
}

export type PriceDiscountProfitPreviewInput = {
  accountId: string;
  itemId: string;
  price: number;
};

export type PriceDiscountProfitPreviewRow = {
  itemId: string;
  price: number;
  netProceeds: number | null;
  taxPercent: number | null;
  purchasePrice: number | null;
};

/**
 * Estima "você recebe", imposto e preço de compra para um preço final de desconto do vendedor.
 * Subsídio de campanha fica zerado: PRICE_DISCOUNT não reduz tarifa.
 */
export async function previewPriceDiscountProfits(
  userId: string,
  accounts: Array<{ id: string; mlUserId: string | null }>,
  items: PriceDiscountProfitPreviewInput[],
): Promise<PriceDiscountProfitPreviewRow[]> {
  const allowed = new Map(accounts.map((account) => [account.id, account.mlUserId]));
  const normalized = items.map((item) => ({
    accountId: item.accountId,
    itemId: item.itemId,
    price: Math.round(item.price * 100) / 100,
  }));
  const owned = normalized.filter(
    (item) => allowed.has(item.accountId) && item.itemId.length > 0 && item.price > 0,
  );

  const productMeta = new Map<
    string,
    {
      sku: string | null;
      mlCategoryId: string | null;
      listingType: string | null;
      logisticType: string | null;
    }
  >();
  const byAccount = new Map<string, string[]>();
  for (const item of owned) {
    const list = byAccount.get(item.accountId) ?? [];
    list.push(item.itemId);
    byAccount.set(item.accountId, list);
  }

  if (byAccount.size > 0) {
    const db = getDb();
    for (const [accountId, itemIds] of byAccount) {
      const unique = [...new Set(itemIds)];
      const prods = await db
        .select({
          mlItemId: productsTable.mlItemId,
          sku: productsTable.sku,
          mlCategoryId: productsTable.mlCategoryId,
          listingType: productsTable.listingType,
          logisticType: productsTable.logisticType,
        })
        .from(productsTable)
        .where(and(eq(productsTable.accountId, accountId), inArray(productsTable.mlItemId, unique)));
      for (const product of prods) {
        if (!product.mlItemId) continue;
        productMeta.set(`${accountId}:${product.mlItemId}`, {
          sku: product.sku,
          mlCategoryId: product.mlCategoryId,
          listingType: product.listingType,
          logisticType: product.logisticType,
        });
      }
    }
  }

  const financials = await loadInventorySkuFinancialsMap(
    userId,
    [...productMeta.values()].map((product) => product.sku ?? "").filter(Boolean),
  );

  const resolved = new Map<string, PriceDiscountProfitPreviewRow>();
  const chunkSize = 5;
  for (let i = 0; i < owned.length; i += chunkSize) {
    const chunk = owned.slice(i, i + chunkSize);
    await Promise.all(
      chunk.map(async (item) => {
        const cacheKey = `${item.accountId}:${item.itemId}:${item.price.toFixed(2)}`;
        if (resolved.has(cacheKey)) return;
        const meta = productMeta.get(`${item.accountId}:${item.itemId}`);
        const fin = meta?.sku ? financials.get(meta.sku) : undefined;
        let netProceeds: number | null = null;
        if (meta?.mlCategoryId) {
          netProceeds = await estimateNetProceedsFromListingPrice(item.accountId, {
            price: item.price,
            categoryId: meta.mlCategoryId,
            listingType: meta.listingType,
            logisticType: meta.logisticType,
            feeSubsidyAmount: 0,
            itemId: item.itemId,
            mlUserId: allowed.get(item.accountId) ?? null,
          });
        }
        resolved.set(cacheKey, {
          itemId: item.itemId,
          price: item.price,
          netProceeds,
          taxPercent: fin?.taxPercent ?? null,
          purchasePrice: fin?.purchasePrice ?? null,
        });
      }),
    );
  }

  return normalized.map((item) => {
    const cacheKey = `${item.accountId}:${item.itemId}:${item.price.toFixed(2)}`;
    return (
      resolved.get(cacheKey) ?? {
        itemId: item.itemId,
        price: Number.isFinite(item.price) ? item.price : 0,
        netProceeds: null,
        taxPercent: null,
        purchasePrice: null,
      }
    );
  });
}

/**
 * Enriquece entradas da página atual com GET /seller-promotions/items/{id}
 * (net_proceeds e campos de boost costumam vir só nesse endpoint para candidatos).
 */
export async function enrichInboxEntriesWithItemContext(
  entries: InboxEntry[],
  options?: { chunkSize?: number },
): Promise<InboxEntry[]> {
  if (entries.length === 0) return entries;
  const chunkSize = options?.chunkSize ?? 5;
  const result = [...entries];

  const byAccountItems = new Map<string, string[]>();
  for (const e of result) {
    const list = byAccountItems.get(e.accountId) ?? [];
    list.push(e.itemId);
    byAccountItems.set(e.accountId, list);
  }
  const productMeta = new Map<
    string,
    { mlCategoryId: string | null; listingType: string | null; logisticType: string | null }
  >();
  const accountMlUserIds = new Map<string, string | null>();
  try {
    const db = getDb();
    const accountIds = [...byAccountItems.keys()];
    if (accountIds.length > 0) {
      const accounts = await db
        .select({ id: accountsTable.id, mlUserId: accountsTable.mlUserId })
        .from(accountsTable)
        .where(inArray(accountsTable.id, accountIds));
      for (const a of accounts) {
        accountMlUserIds.set(a.id, a.mlUserId);
      }
    }
    for (const [accountId, itemIds] of byAccountItems) {
      const unique = [...new Set(itemIds)];
      const prods = await db
        .select({
          mlItemId: productsTable.mlItemId,
          mlCategoryId: productsTable.mlCategoryId,
          listingType: productsTable.listingType,
          logisticType: productsTable.logisticType,
        })
        .from(productsTable)
        .where(
          and(eq(productsTable.accountId, accountId), inArray(productsTable.mlItemId, unique)),
        );
      for (const p of prods) {
        productMeta.set(`${accountId}:${p.mlItemId}`, {
          mlCategoryId: p.mlCategoryId,
          listingType: p.listingType,
          logisticType: p.logisticType,
        });
      }
    }
  } catch {
    // meta opcional
  }

  for (let i = 0; i < result.length; i += chunkSize) {
    const chunk = result.slice(i, i + chunkSize);
    await Promise.all(
      chunk.map(async (entry, idx) => {
        let next: InboxEntry = { ...entry };

        const needsNet = next.netProceeds?.amount == null;
        const needsSubsidy = next.feeSubsidyAmount == null || next.feeSubsidyAmount <= 0;
        const needsLightningPrice = entry.promotionType === "LIGHTNING";
        if (needsNet || needsSubsidy || !next.offerId || needsLightningPrice) {
          try {
            const contexts = await fetchMlItemPromotions(entry.accountId, entry.itemId);
            const ctx = findPromotionItemContext(contexts, entry.promotionId, entry.promotionType, {
              preferStatus: entry.itemStatus,
            });
            if (ctx) {
              const merged = mergePromotionItemWithContext(
                {
                  id: entry.itemId,
                  status: entry.itemStatus,
                  original_price: entry.originalPrice,
                  price: entry.candidatePrice ?? null,
                  suggested_discounted_price: entry.candidateSuggestedPrice ?? null,
                  min_discounted_price: entry.minDiscountedPrice,
                  max_discounted_price: entry.maxDiscountedPrice,
                  discount_percentage: entry.candidateDiscountPercentage ?? null,
                  seller_percentage: entry.candidateSellerPercentage ?? null,
                  meli_percentage: entry.candidateMeliPercentage ?? null,
                  offer_id: entry.offerId,
                  net_proceeds: null,
                },
                ctx,
              );
              const suggested =
                resolveMlSuggestedPrice(merged, entry.promotionType) ??
                (needsLightningPrice ? null : next.suggestedDiscountedPrice) ??
                null;
              const contextNet = netProceedsForDeal(
                ctx.net_proceeds ?? merged.net_proceeds,
                dealNetAnchor(
                  [ctx.price, merged.price, ctx.max_discounted_price, merged.max_discounted_price],
                  suggested,
                ),
                suggested,
              );
              const sameDeal =
                suggested != null &&
                entry.suggestedDiscountedPrice != null &&
                Math.abs(suggested - entry.suggestedDiscountedPrice) < 0.02;

              next = {
                ...next,
                netProceeds: contextNet ?? (sameDeal ? next.netProceeds : null),
                feeSubsidyAmount:
                  resolveFeeSubsidyAmount(merged) ?? next.feeSubsidyAmount ?? null,
                offerId: resolveOfferIdFromMlItem(merged) ?? next.offerId ?? null,
                originalPrice: merged.original_price ?? next.originalPrice,
                suggestedDiscountedPrice: suggested,
                minDiscountedPrice: merged.min_discounted_price ?? next.minDiscountedPrice,
                maxDiscountedPrice: merged.max_discounted_price ?? next.maxDiscountedPrice,
                discountPercent: calcDiscountPercent(merged.original_price ?? next.originalPrice, suggested),
              };
            }
          } catch {
            // enriquecimento opcional
          }
        }

        if (next.netProceeds?.amount == null) {
          const meta = productMeta.get(`${entry.accountId}:${entry.itemId}`);
          const price = next.suggestedDiscountedPrice;
          if (price != null && meta?.mlCategoryId) {
            const estimated = await estimateNetProceedsFromListingPrice(entry.accountId, {
              price,
              categoryId: meta.mlCategoryId,
              listingType: meta.listingType,
              logisticType: meta.logisticType,
              feeSubsidyAmount: next.feeSubsidyAmount,
              itemId: entry.itemId,
              mlUserId: accountMlUserIds.get(entry.accountId) ?? null,
            });
            if (estimated != null) {
              next = {
                ...next,
                netProceeds: { amount: estimated, currency: "BRL" },
              };
            }
          }
        }

        result[i + idx] = stripCandidateSource(next);
      }),
    );
  }

  return result;
}

function stripCandidateSource(entry: InboxEntry): InboxEntry {
  const {
    candidatePrice: _candidatePrice,
    candidateSuggestedPrice: _candidateSuggestedPrice,
    candidateDiscountPercentage: _candidateDiscountPercentage,
    candidateSellerPercentage: _candidateSellerPercentage,
    candidateMeliPercentage: _candidateMeliPercentage,
    ...publicEntry
  } = entry;
  return publicEntry;
}

/** Enriquece itens da página com contexto por anúncio (net_proceeds / boost / %). */
export async function enrichPromotionItemsWithItemContext(
  accountId: string,
  promotionId: string,
  promotionType: string,
  items: EnrichedPromotionItem[],
  options?: { chunkSize?: number; mlUserId?: string | null },
): Promise<EnrichedPromotionItem[]> {
  if (items.length === 0) return items;
  const chunkSize = options?.chunkSize ?? 5;
  const result = [...items];
  let mlUserId = options?.mlUserId ?? null;
  if (mlUserId == null) {
    try {
      const db = getDb();
      const [acc] = await db
        .select({ mlUserId: accountsTable.mlUserId })
        .from(accountsTable)
        .where(eq(accountsTable.id, accountId))
        .limit(1);
      mlUserId = acc?.mlUserId ?? null;
    } catch {
      mlUserId = null;
    }
  }

  for (let i = 0; i < result.length; i += chunkSize) {
    const chunk = result.slice(i, i + chunkSize);
    await Promise.all(
      chunk.map(async (item, idx) => {
        let next: EnrichedPromotionItem = { ...item };
        const listPrice = next.price;
        const net = normalizeNetProceeds(next.net_proceeds);
        const subsidy = resolveFeeSubsidyAmount(next);
        const needsLightningPrice = promotionType === "LIGHTNING";
        let contextPrice: number | null | undefined = listPrice;
        let contextHadNet = false;
        if (needsLightningPrice || !(net && subsidy != null && subsidy > 0 && resolveOfferIdFromMlItem(next))) {
          try {
            const contexts = await fetchMlItemPromotions(accountId, item.id);
            const ctx = findPromotionItemContext(contexts, promotionId, promotionType, {
              preferStatus: item.status,
            });
            if (ctx) {
              contextPrice = ctx.price;
              contextHadNet = ctx.net_proceeds != null;
              next = { ...next, ...mergePromotionItemWithContext(next, ctx) };
            }
          } catch {
            // enriquecimento opcional
          }
        }

        const dealPrice =
          resolveMlSuggestedPrice(next, promotionType) ??
          (next.price != null && next.price > 0 ? next.price : null);
        if (needsLightningPrice || contextHadNet) {
          const netAnchor = dealNetAnchor(
            [contextPrice, listPrice, next.max_discounted_price],
            dealPrice,
          );
          next = {
            ...next,
            net_proceeds: netProceedsForDeal(next.net_proceeds, netAnchor, dealPrice),
          };
        }

        if (normalizeNetProceeds(next.net_proceeds) == null) {
          const price = dealPrice;
          const feeSubsidy = resolveFeeSubsidyAmount(next);
          if (price != null && next.mlCategoryId) {
            const estimated = await estimateNetProceedsFromListingPrice(accountId, {
              price,
              categoryId: next.mlCategoryId,
              listingType: next.listingType,
              logisticType: next.logisticType,
              feeSubsidyAmount: feeSubsidy,
              itemId: next.id,
              mlUserId,
            });
            if (estimated != null) {
              next = {
                ...next,
                net_proceeds: { amount: estimated, currency: "BRL" },
              };
            }
          }
        }

        result[i + idx] = next;
      }),
    );
  }

  return result;
}

export async function buildPromotionSummary(
  accounts: Array<{ id: string; mlUserId: string; mlNickname: string | null }>,
  options?: { bypassCache?: boolean },
): Promise<PromotionSummary> {
  let totalCampaigns = 0;
  let activeCampaigns = 0;
  let candidateItems = 0;
  let expiringToday = 0;
  const accountStats: PromotionSummary["accounts"] = [];

  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  for (const acc of accounts) {
    try {
      const promos = await listSellerPromotions(acc.id, acc.mlUserId, options);
      totalCampaigns += promos.length;
      const active = promos.filter(isPromotionCurrentlyOpen);
      activeCampaigns += active.length;

      for (const p of active) {
        if (p.deadline_date) {
          const dl = new Date(p.deadline_date);
          if (dl >= todayStart && dl <= todayEnd) expiringToday++;
        }
      }

      // Conta só candidatos com estoque positivo (mesma regra da inbox / ativação).
      let accCandidates = 0;
      try {
        const inbox = await aggregateInboxForAccount(acc.id, acc.mlUserId, acc.mlNickname, options);
        accCandidates = inbox.entries.length;
      } catch {
        // skip
      }
      candidateItems += accCandidates;
      accountStats.push({
        accountId: acc.id,
        nickname: acc.mlNickname,
        campaigns: promos.length,
        candidates: accCandidates,
      });
    } catch {
      accountStats.push({
        accountId: acc.id,
        nickname: acc.mlNickname,
        campaigns: 0,
        candidates: 0,
      });
    }
  }

  return { totalCampaigns, activeCampaigns, candidateItems, expiringToday, accounts: accountStats };
}

/** Vigência máxima do PRICE_DISCOUNT no ML (dias corridos inclusive). */
export const PRICE_DISCOUNT_MAX_DAYS = 14;
/** Desconto mínimo (%) permitido pelo ML para PRICE_DISCOUNT. */
export const PRICE_DISCOUNT_MIN_PERCENT = 5;
/** Desconto máximo (%) permitido pelo ML para PRICE_DISCOUNT. */
export const PRICE_DISCOUNT_MAX_PERCENT = 80;

export type CreatePriceDiscountBody = {
  dealPrice: number;
  topDealPrice?: number | null;
  startDate: string;
  finishDate: string;
};

function parseLocalDateOnly(value: string): Date | null {
  const day = value.trim().slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return dt;
}

function formatMlStartDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}T00:00:00`;
}

function formatMlFinishDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}T23:59:59`;
}

function daysInclusive(start: Date, finish: Date): number {
  const ms = finish.getTime() - start.getTime();
  return Math.floor(ms / (24 * 60 * 60 * 1000)) + 1;
}

/**
 * Cria desconto individual (PRICE_DISCOUNT) — "Criar Desconto por Porcentagem".
 * POST /seller-promotions/items/{itemId} sem promotion_id.
 */
export async function createPriceDiscount(
  accountId: string,
  itemId: string,
  body: CreatePriceDiscountBody,
): Promise<unknown> {
  if (!(body.dealPrice > 0)) {
    throw new Error("Informe um preço final válido maior que zero.");
  }
  if (body.topDealPrice != null && !(body.topDealPrice > 0)) {
    throw new Error("Preço exclusivo meli+ inválido.");
  }
  if (body.topDealPrice != null && body.topDealPrice >= body.dealPrice) {
    throw new Error(
      "O preço exclusivo para meli+/níveis 3–6 deve ser menor que o preço com desconto geral.",
    );
  }

  const start = parseLocalDateOnly(body.startDate);
  const finish = parseLocalDateOnly(body.finishDate);
  if (!start || !finish) {
    throw new Error("Datas inválidas. Use o formato AAAA-MM-DD.");
  }
  if (finish.getTime() < start.getTime()) {
    throw new Error("A data de fim deve ser igual ou posterior à data de início.");
  }
  const span = daysInclusive(start, finish);
  if (span > PRICE_DISCOUNT_MAX_DAYS) {
    throw new Error(
      `A vigência máxima do desconto por porcentagem é de ${PRICE_DISCOUNT_MAX_DAYS} dias.`,
    );
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (start.getTime() < today.getTime()) {
    throw new Error("A data de início não pode ser anterior a hoje.");
  }

  // Pré-checagem de elegibilidade (evita 400 genérico "No candidates found for item").
  type MlItemLite = {
    id: string;
    status?: string;
    listing_type_id?: string;
    condition?: string;
    sold_quantity?: number;
    price?: number;
    original_price?: number | null;
  };

  let mlItem: MlItemLite | null = null;
  try {
    mlItem = await ml.get<MlItemLite>(accountId, `/items/${encodeURIComponent(itemId)}`);
  } catch {
    throw new Error(
      "Não foi possível carregar o anúncio no Mercado Livre. Confirme se o MLB pertence à conta selecionada.",
    );
  }

  if (mlItem.status && mlItem.status !== "active") {
    throw new Error(
      `O anúncio precisa estar ativo para receber desconto por porcentagem (status atual: ${mlItem.status}).`,
    );
  }

  const listingType = (mlItem.listing_type_id ?? "").toLowerCase();
  if (listingType === "free" || listingType === "bronze") {
    throw new Error(
      "Anúncios com exposição grátis não podem ter desconto por porcentagem. Use anúncio Clássico ou Premium.",
    );
  }

  if (mlItem.condition && mlItem.condition !== "new") {
    throw new Error("Desconto por porcentagem só é permitido para anúncios na condição novo.");
  }

  let priceDiscountContexts: MlItemPromotionContext[] = [];
  let promotionsLoaded = false;
  try {
    const contexts = await fetchMlItemPromotions(accountId, itemId);
    priceDiscountContexts = contexts.filter((c) => c.type === "PRICE_DISCOUNT");
    promotionsLoaded = true;
  } catch {
    // segue para o POST — o ML ainda é a fonte da verdade
  }

  const originalPrice =
    (typeof mlItem.original_price === "number" && mlItem.original_price > 0
      ? mlItem.original_price
      : null) ??
    (typeof mlItem.price === "number" && mlItem.price > 0 ? mlItem.price : null);

  if (originalPrice != null) {
    const pct = ((originalPrice - body.dealPrice) / originalPrice) * 100;
    if (pct < PRICE_DISCOUNT_MIN_PERCENT || pct > PRICE_DISCOUNT_MAX_PERCENT) {
      throw new Error(
        `O desconto deve estar entre ${PRICE_DISCOUNT_MIN_PERCENT}% e ${PRICE_DISCOUNT_MAX_PERCENT}% (atual: ${pct.toFixed(1)}%).`,
      );
    }
  }

  const payload: Record<string, unknown> = {
    deal_price: body.dealPrice,
    start_date: formatMlStartDate(start),
    finish_date: formatMlFinishDate(finish),
    promotion_type: "PRICE_DISCOUNT",
  };
  if (body.topDealPrice != null) {
    payload.top_deal_price = body.topDealPrice;
  }

  const path = `/seller-promotions/items/${encodeURIComponent(itemId)}?app_version=v2`;

  const blocking = priceDiscountContexts.find((c) =>
    ["started", "pending", "sync_requested"].includes(String(c.status ?? "")),
  );
  if (blocking && blocking.status !== "sync_requested") {
    try {
      const updated = await ml.put(accountId, path, payload);
      invalidatePromotionsCache(accountId);
      return { ...(updated && typeof updated === "object" ? updated : {}), updated: true };
    } catch {
      const promotionId = blocking.id?.trim() || blocking.ref_id?.trim() || "PRICE_DISCOUNT";
      await deletePromotionItem(accountId, itemId, promotionId, "PRICE_DISCOUNT");
      const created = await ml.post(accountId, path, payload);
      invalidatePromotionsCache(accountId);
      return { ...(created && typeof created === "object" ? created : {}), updated: true };
    }
  }
  if (blocking) {
    throw new Error(
      "Este anúncio já possui um desconto individual em processamento. Aguarde alguns minutos e tente de novo.",
    );
  }

  const candidate = priceDiscountContexts.find((c) => c.status === "candidate");
  if (promotionsLoaded && !candidate) {
    throw new Error(
      "Este anúncio não está elegível para desconto por porcentagem no Mercado Livre.",
    );
  }

  const result = await ml.post(accountId, path, payload);
  invalidatePromotionsCache(accountId);
  return result;
}

function isNoCandidatesError(err: unknown): boolean {
  return /no candidates found for item/i.test(mlErrorText(err));
}

/** Oferta vigente que cruza a campanha e faz o ML recusar o candidato. */
async function explainBlockedCandidate(
  accountId: string,
  itemId: string,
  promotionId: string,
  promotionType: string,
  knownContexts?: MlItemPromotionContext[],
): Promise<string | null> {
  let contexts = knownContexts ?? [];
  if (!knownContexts) {
    try {
      contexts = await fetchMlItemPromotions(accountId, itemId);
    } catch {
      return null;
    }
  }

  const own = contexts.find(
    (context) => context.type === promotionType && context.id === promotionId,
  );
  let campaignStart = own?.start_date ?? null;
  let campaignEnd = own?.finish_date ?? own?.end_date ?? null;
  if (!campaignStart && !campaignEnd) {
    try {
      const promo = await getPromotionDetail(accountId, promotionId, promotionType);
      campaignStart = promo.start_date ?? null;
      campaignEnd = promo.finish_date ?? promo.deadline_date ?? null;
    } catch {
      // sem as datas da campanha, a mensagem genérica continua valendo
    }
  }

  return overlappingPromotionMessage({
    campaignId: promotionId,
    campaignType: promotionType,
    campaignStart,
    campaignEnd,
    offers: contexts.map((context) => ({
      id: context.id,
      type: context.type,
      status: context.status,
      name: context.name,
      startDate: context.start_date,
      endDate: context.finish_date ?? context.end_date,
      price: context.price,
    })),
    typeLabels: PROMOTION_TYPE_LABELS,
  });
}

async function removeOverlappingPriceDiscounts(
  accountId: string,
  itemId: string,
  promotionId: string,
  promotionType: string,
  knownContexts: MlItemPromotionContext[],
): Promise<number> {
  const own = knownContexts.find(
    (context) => context.type === promotionType && context.id === promotionId,
  );
  let campaignStart = own?.start_date ?? null;
  let campaignEnd = own?.finish_date ?? own?.end_date ?? null;
  if (!campaignStart && !campaignEnd) {
    try {
      const promo = await getPromotionDetail(accountId, promotionId, promotionType);
      campaignStart = promo.start_date ?? null;
      campaignEnd = promo.finish_date ?? promo.deadline_date ?? null;
    } catch {
      // sem as datas, o desconto ativo ainda é o bloqueio visto no log
    }
  }

  const blocking = blockingPriceDiscounts({
    campaignStart,
    campaignEnd,
    offers: knownContexts.map((context) => ({
      id: context.id,
      type: context.type,
      status: context.status,
      startDate: context.start_date,
      endDate: context.finish_date ?? context.end_date,
      price: context.price,
    })),
  });

  let removed = 0;
  for (const offer of blocking) {
    const discountId = offer.id?.trim() || "PRICE_DISCOUNT";
    await deletePromotionItem(accountId, itemId, discountId, "PRICE_DISCOUNT");
    removed += 1;
  }
  return removed;
}

export async function activatePromotionItem(
  accountId: string,
  itemId: string,
  body: ActivatePromotionItemBody,
): Promise<unknown> {
  const noPriceTypes = new Set([
    "VOLUME",
    "MARKETPLACE_CAMPAIGN",
    "SMART",
    "PRICE_MATCHING",
    "PRE_NEGOTIATED",
    "SELLER_COUPON_CAMPAIGN",
    "UNHEALTHY_STOCK",
  ]);
  const needsPrice = !noPriceTypes.has(body.promotionType);
  const requiresOfferId = PROMOTION_TYPES_REQUIRING_OFFER_ID.has(body.promotionType);
  const needsStockResolution =
    PROMOTION_TYPES_REQUIRING_STOCK.has(body.promotionType) || body.promotionType === "DOD";

  let offerId = requiresOfferId ? body.offerId : undefined;
  let dealPrice = needsPrice ? body.dealPrice : undefined;
  let stock = body.stock;
  let activationOriginal: number | null = null;
  let activationMax: number | null = null;

  // Preço: sempre consulta o ML para obter suggested/min/max frescos (evita CREDIBILITY com preço do card).
  // Estoque / offer_id: só quando necessário.
  const needsMlContext = needsPrice || needsStockResolution || (requiresOfferId && !offerId);

  if (needsMlContext) {
    const ctx = await loadItemStockContext(
      accountId,
      itemId,
      body.promotionId,
      body.promotionType,
      { skipAvailableQuantity: !needsStockResolution },
    );
    if (requiresOfferId && (ctx.offerId?.startsWith("CANDIDATE-") || !offerId)) {
      offerId = ctx.offerId;
    }
    activationOriginal = ctx.originalPrice;
    activationMax = ctx.maxDiscountedPrice;

    if (needsPrice) {
      dealPrice = resolveFreshDealPrice(dealPrice, ctx, body.promotionType) ?? undefined;
    }

    if (PROMOTION_TYPES_REQUIRING_STOCK.has(body.promotionType)) {
      const resolved = resolveActivationStock({
        promotionType: body.promotionType,
        availableQuantity: ctx.availableQuantity,
        stockMin: ctx.stockMin,
        stockMax: ctx.stockMax,
        requestedStock: stock,
      });
      if ("error" in resolved) {
        throw new Error(resolved.error);
      }
      stock = resolved.stock;
    } else if (body.promotionType === "DOD" && stock == null) {
      const resolved = resolveActivationStock({
        promotionType: body.promotionType,
        availableQuantity: ctx.availableQuantity,
        stockMin: ctx.stockMin,
        stockMax: ctx.stockMax,
        requestedStock: stock,
      });
      if ("stock" in resolved) stock = resolved.stock;
    }
  }

  // offer_id só vai nos tipos que o ML exige (SMART, preço competitivo, etc.).
  if (!requiresOfferId) {
    offerId = undefined;
  } else if (!offerId) {
    offerId = await resolvePromotionOfferId(accountId, itemId, body.promotionId, body.promotionType);
    if (!offerId) throw new Error("OFFER_ID_REQUIRED");
  }

  if (needsPrice && (dealPrice == null || !(dealPrice > 0))) {
    const minimumDiscount =
      body.promotionType === "DEAL" || body.promotionType === "SELLER_CAMPAIGN"
        ? traditionalCampaignDiscountMessage({
            original_price: activationOriginal,
            max_discounted_price: activationMax,
          })
        : null;
    throw new Error(
      minimumDiscount ??
        "Preço promocional credível não disponível neste anúncio. Atualize a lista e tente novamente.",
    );
  }

  const payload = buildPromotionOptInPayload({
    promotionId: body.promotionId,
    promotionType: body.promotionType,
    dealPrice,
    topDealPrice: body.topDealPrice,
    stock,
    offerId,
    needsPrice,
  });

  const path = `/seller-promotions/items/${encodeURIComponent(itemId)}?app_version=v2`;
  try {
    const result = await ml.post(accountId, path, payload);
    invalidatePromotionsCache(accountId);
    return result;
  } catch (err) {
    let contexts: MlItemPromotionContext[] = [];
    let itemPromotions: unknown = null;
    try {
      contexts = await fetchMlItemPromotions(accountId, itemId);
      itemPromotions = snapshotItemPromotions(contexts);
    } catch (listErr) {
      itemPromotions = {
        error: listErr instanceof Error ? listErr.message : String(listErr),
      };
    }
    await recordIntegrationError({
      route: "POST /seller-promotions/items/:itemId",
      accountId,
      itemId,
      promotionId: body.promotionId,
      promotionType: body.promotionType,
      requestBody: payload,
      error: err,
      itemPromotions,
    });
    if (body.replaceBlockingPriceDiscount && isNoCandidatesError(err)) {
      const removed = await removeOverlappingPriceDiscounts(
        accountId,
        itemId,
        body.promotionId,
        body.promotionType,
        contexts,
      );
      if (removed > 0) {
        const result = await ml.post(accountId, path, payload);
        invalidatePromotionsCache(accountId);
        return result;
      }
    }
    if (isNoCandidatesError(err)) {
      const explained = await explainBlockedCandidate(
        accountId,
        itemId,
        body.promotionId,
        body.promotionType,
        contexts,
      );
      if (explained) throw new Error(explained);
    }
    throw err;
  }
}

export async function updatePromotionItem(
  accountId: string,
  itemId: string,
  body: ActivatePromotionItemBody,
): Promise<unknown> {
  const payload: Record<string, unknown> = {
    promotion_id: body.promotionId,
    promotion_type: body.promotionType,
  };
  if (body.dealPrice != null) payload.deal_price = body.dealPrice;
  if (body.topDealPrice != null) payload.top_deal_price = body.topDealPrice;
  if (body.stock != null) payload.stock = body.stock;

  const path = `/seller-promotions/items/${encodeURIComponent(itemId)}?app_version=v2`;
  const result = await ml.put(accountId, path, payload);
  invalidatePromotionsCache(accountId);
  return result;
}

export async function deletePromotionItem(
  accountId: string,
  itemId: string,
  promotionId: string,
  promotionType: string,
  offerId?: string | null,
): Promise<unknown> {
  const requiresOfferId = PROMOTION_TYPES_REQUIRING_OFFER_ID.has(promotionType);
  let attempts = requiresOfferId
    ? await resolvePromotionOfferIdsForDeletion(
        accountId,
        itemId,
        promotionId,
        promotionType,
        offerId,
      )
    : offerIdsForDeletion(collectOfferIdsDeep(offerId));

  const tryDelete = (resolvedOfferId?: string) => {
    const params = new URLSearchParams({
      promotion_type: promotionType,
      promotion_id: promotionId,
      app_version: "v2",
    });
    if (resolvedOfferId) params.set("offer_id", resolvedOfferId);
    const path = `/seller-promotions/items/${encodeURIComponent(itemId)}?${params.toString()}`;
    return ml.delete(accountId, path);
  };

  if (!requiresOfferId) {
    try {
      const result = await tryDelete(attempts.find(isDeletablePromotionOfferId));
      invalidatePromotionsCache(accountId);
      return result;
    } catch (err) {
      if (!isRetryableOfferIdError(err)) throw err;
      attempts = await resolvePromotionOfferIdsForDeletion(
        accountId,
        itemId,
        promotionId,
        promotionType,
        offerId,
      );
    }
  }

  if (attempts.length === 0) {
    logger.warn(
      { itemId, promotionId, promotionType },
      "Saída da promoção sem offer_id no Mercado Livre",
    );
    throw new Error("OFFER_ID_REQUIRED");
  }

  let lastError: unknown;
  for (const resolvedOfferId of attempts) {
    try {
      const result = await tryDelete(resolvedOfferId);
      invalidatePromotionsCache(accountId);
      return result;
    } catch (err) {
      lastError = err;
      if (!isRetryableOfferIdError(err)) throw err;
    }
  }

  logger.warn(
    { itemId, promotionId, promotionType, attempts, error: mlErrorText(lastError) },
    "Mercado Livre recusou os offer_id da saída da promoção",
  );
  throw lastError instanceof Error ? lastError : new Error("OFFER_ID_REQUIRED");
}

export async function bulkActivatePromotionItems(
  accountId: string,
  promotionId: string,
  promotionType: string,
  items: Array<{ itemId: string; dealPrice?: number; topDealPrice?: number; useSuggested?: boolean; stock?: number; offerId?: string }>,
): Promise<Array<{ itemId: string; ok: boolean; error?: string }>> {
  const results: Array<{ itemId: string; ok: boolean; error?: string }> = [];
  const chunkSize = 3;

  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    await Promise.all(
      chunk.map(async (item) => {
        try {
          // Sem dealPrice / useSuggested → activatePromotionItem busca suggested fresco no ML
          const dealPrice =
            item.useSuggested || item.dealPrice == null ? undefined : item.dealPrice;

          await activatePromotionItem(accountId, item.itemId, {
            promotionId,
            promotionType,
            dealPrice,
            topDealPrice: item.topDealPrice,
            stock: item.stock,
            offerId: item.offerId,
          });
          results.push({ itemId: item.itemId, ok: true });
        } catch (err) {
          results.push({ itemId: item.itemId, ok: false, error: mapMlPromotionError(err) });
        }
      }),
    );
  }

  return results;
}

export type MlPromotionCandidate = {
  id: string;
  item_id: string;
  promotion_id: string;
  type: string;
  status: { id: string };
};

export type MlPromotionOffer = {
  id: string;
  item_id: string;
  promotion_id: string;
  type: string;
  status: { id: string };
};

export async function fetchPromotionCandidate(
  accountId: string,
  candidateId: string,
): Promise<MlPromotionCandidate> {
  return ml.get<MlPromotionCandidate>(
    accountId,
    `/seller-promotions/candidates/${encodeURIComponent(candidateId)}?app_version=v2`,
  );
}

export async function fetchPromotionOffer(
  accountId: string,
  offerId: string,
): Promise<MlPromotionOffer> {
  return ml.get<MlPromotionOffer>(
    accountId,
    `/seller-promotions/offers/${encodeURIComponent(offerId)}?app_version=v2`,
  );
}

const LIVE_OFFER_SCAN_LIMIT = 200;

type PromoPricedProduct = {
  id: string;
  accountId: string;
  mlItemId: string | null;
  title: string | null;
  sku: string | null;
  thumbnail: string | null;
  permalink: string | null;
  availableQuantity: number;
  mlCategoryId: string | null;
  listingType: string | null;
  logisticType: string | null;
  isFull: boolean;
  isFlex: boolean;
  price: string | null;
  originalPrice: string | null;
  amount: string | null;
  regularAmount: string | null;
};

function decimalPrice(value: string | null | undefined): number | null {
  if (value == null || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/** Preço que o comprador paga agora, quando a listagem está abaixo do preço cheio. */
export function currentPromotionalSalePrice(product: {
  amount?: string | null;
  price?: string | null;
  regularAmount?: string | null;
  originalPrice?: string | null;
}): number | null {
  const sales = [decimalPrice(product.amount), decimalPrice(product.price)].filter(
    (value): value is number => value != null,
  );
  if (sales.length === 0) return null;
  const lists = [decimalPrice(product.regularAmount), decimalPrice(product.originalPrice)].filter(
    (value): value is number => value != null,
  );
  const discounted = sales.filter((sale) => lists.some((list) => list > sale + 0.009));
  if (discounted.length === 0) return null;
  return Math.min(...discounted);
}

export function currentPromotionalListPrice(
  product: {
    amount?: string | null;
    price?: string | null;
    regularAmount?: string | null;
    originalPrice?: string | null;
  },
  sale: number,
): number | null {
  const lists = [decimalPrice(product.regularAmount), decimalPrice(product.originalPrice)].filter(
    (value): value is number => value != null && value > sale + 0.009,
  );
  if (lists.length === 0) return null;
  return Math.max(...lists);
}

function likeContains(search: string): string {
  return `%${search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

function contextOfferId(context: MlItemPromotionContext): string | null {
  const explicit = context.offer_id?.trim();
  if (explicit) return explicit;
  const ref = context.ref_id?.trim();
  if (ref && (ref.startsWith("OFFER-") || ref.startsWith("CANDIDATE-"))) return ref;
  return null;
}

function contextPromotionId(context: MlItemPromotionContext): string {
  const id = context.id?.trim();
  if (id) return id;
  return context.type?.trim() || "PRICE_DISCOUNT";
}

function liveOfferLabel(type: string, name: string | null | undefined): string | null {
  const trimmed = name?.trim();
  if (trimmed) return trimmed;
  if (type === "PRICE_DISCOUNT") return "Desconto por porcentagem";
  return PROMOTION_TYPE_LABELS[type] ?? null;
}

export type LivePromotionOffer = {
  promotionId: string;
  promotionType: string;
  promotionName: string | null;
  deadlineDate: string | null;
  accountId: string;
  accountNickname: string | null;
  item: EnrichedPromotionItem;
};

function sameMoney(left: number, right: number): boolean {
  return Math.abs(left - right) < 0.05;
}

/**
 * Ofertas já ativas no preço que o comprador paga.
 * Desconto por porcentagem muitas vezes não entra em GET /seller-promotions/users
 * nem em /promotions/{id}/items; ele só aparece em GET /seller-promotions/items/{id}
 * e no preço promocional sincronizado (amount < regular_amount).
 */
export async function listLivePromotionOffers(
  userId: string,
  accounts: Array<{ id: string; mlUserId: string; mlNickname: string | null }>,
  options?: { search?: string; bypassCache?: boolean },
): Promise<LivePromotionOffer[]> {
  if (accounts.length === 0) return [];
  const search = options?.search?.trim() ?? "";
  const cacheKey = `${userId}:${accounts.map((account) => account.id).sort().join(",")}:${search}`;
  if (!options?.bypassCache) {
    const cached = liveOffersCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) return cached.data;
  }

  const db = getDb();
  const accountIds = accounts.map((account) => account.id);
  const nicknames = new Map(accounts.map((account) => [account.id, account.mlNickname]));
  const mlUsers = new Map(accounts.map((account) => [account.id, account.mlUserId]));

  const priceGap = sql`(
      (${productsTable.regularAmount} IS NOT NULL AND ${productsTable.amount} IS NOT NULL AND ${productsTable.regularAmount}::numeric > ${productsTable.amount}::numeric)
      OR (${productsTable.regularAmount} IS NOT NULL AND ${productsTable.price} IS NOT NULL AND ${productsTable.regularAmount}::numeric > ${productsTable.price}::numeric)
      OR (${productsTable.originalPrice} IS NOT NULL AND ${productsTable.amount} IS NOT NULL AND ${productsTable.originalPrice}::numeric > ${productsTable.amount}::numeric)
      OR (${productsTable.originalPrice} IS NOT NULL AND ${productsTable.price} IS NOT NULL AND ${productsTable.originalPrice}::numeric > ${productsTable.price}::numeric)
    )`;
  const conditions = [
    inArray(productsTable.accountId, accountIds),
    eq(productsTable.status, "active"),
    isNotNull(productsTable.mlItemId),
    sql`${productsTable.availableQuantity} > 0`,
  ];
  if (search) {
    const pattern = likeContains(search);
    const matches = or(
      ilike(productsTable.title, pattern),
      ilike(productsTable.sku, pattern),
      ilike(productsTable.mlItemId, pattern),
    );
    if (matches) conditions.push(matches);
  } else {
    conditions.push(priceGap);
  }

  const products = await db
    .select({
      id: productsTable.id,
      accountId: productsTable.accountId,
      mlItemId: productsTable.mlItemId,
      title: productsTable.title,
      sku: productsTable.sku,
      thumbnail: productsTable.thumbnail,
      permalink: productsTable.permalink,
      availableQuantity: productsTable.availableQuantity,
      mlCategoryId: productsTable.mlCategoryId,
      listingType: productsTable.listingType,
      logisticType: productsTable.logisticType,
      isFull: productsTable.isFull,
      isFlex: productsTable.isFlex,
      price: productsTable.price,
      originalPrice: productsTable.originalPrice,
      amount: productsTable.amount,
      regularAmount: productsTable.regularAmount,
    })
    .from(productsTable)
    .where(and(...conditions));

  const ranked = products
    .map((product) => {
      const sale = currentPromotionalSalePrice(product);
      const list = sale == null ? null : currentPromotionalListPrice(product, sale);
      const depth = sale != null && list != null && list > 0 ? (list - sale) / list : 0;
      return { product, sale, list, depth };
    })
    .sort((a, b) => b.depth - a.depth)
    .slice(0, LIVE_OFFER_SCAN_LIMIT);

  const built: LivePromotionOffer[] = [];
  const chunkSize = 5;
  for (let index = 0; index < ranked.length; index += chunkSize) {
    const chunk = ranked.slice(index, index + chunkSize);
    await Promise.all(
      chunk.map(async ({ product, sale, list }) => {
        if (!product.mlItemId) return;
        let contexts: MlItemPromotionContext[] = [];
        try {
          contexts = await fetchMlItemPromotions(product.accountId, product.mlItemId);
        } catch {
          contexts = [];
        }

        const live = selectLiveItemOffers(contexts);
        const fromLive = live.flatMap((context) => {
          const deal = liveOfferDealPrice(context);
          if (deal == null) return [];
          return [
            {
              context,
              deal,
              original: context.original_price ?? list,
            },
          ];
        });
        const matched =
          sale == null
            ? []
            : fromLive.filter((row) => sameMoney(row.deal, sale));
        const priceDiscount = live.find((context) => context.type === "PRICE_DISCOUNT");
        const chosen =
          matched.length > 0
            ? matched
            : sale == null
              ? fromLive
              : [
                    {
                      // O preço sincronizado já é o da oferta ativa. Sem contexto do ML,
                      // estima o "você recebe" nesse preço.
                      context: {
                        id: priceDiscount?.id,
                        type: "PRICE_DISCOUNT",
                        status: "started",
                        price: sale,
                        original_price: list,
                        name: "Desconto por porcentagem",
                      } satisfies MlItemPromotionContext,
                      deal: sale,
                      original: list,
                    },
                  ];

        for (const row of chosen) {
          const type = row.context.type?.trim() || "PRICE_DISCOUNT";
          const deal = row.deal;
          let net = resolveContextNetProceeds(row.context, deal);
          const subsidy = resolveFeeSubsidyAmount({
            discount_meli_boost_amount: row.context.discount_meli_boost_amount,
            boosted_offer: row.context.boosted_offer,
            meli_percentage: row.context.meli_percentage,
            original_price: row.original,
          });
          if (net == null && product.mlCategoryId) {
            const estimated = await estimateNetProceedsFromListingPrice(product.accountId, {
              price: deal,
              categoryId: product.mlCategoryId,
              listingType: product.listingType,
              logisticType: product.logisticType,
              feeSubsidyAmount: subsidy,
              itemId: product.mlItemId,
              mlUserId: mlUsers.get(product.accountId) ?? null,
            });
            if (estimated != null) net = { amount: estimated, currency: "BRL" };
          }

          const end = row.context.finish_date ?? row.context.end_date ?? null;
          built.push({
            promotionId: contextPromotionId(row.context),
            promotionType: type,
            promotionName: liveOfferLabel(type, row.context.name),
            deadlineDate: end,
            accountId: product.accountId,
            accountNickname: nicknames.get(product.accountId) ?? null,
            item: {
              id: product.mlItemId,
              status: "started",
              price: deal,
              original_price: row.original,
              suggested_discounted_price: deal,
              start_date: row.context.start_date ?? null,
              end_date: end,
              net_proceeds: net,
              offer_id: contextOfferId(row.context),
              meli_percentage: row.context.meli_percentage,
              seller_percentage: row.context.seller_percentage,
              boosted_offer: row.context.boosted_offer,
              discount_meli_boosted_percentage: row.context.discount_meli_boosted_percentage,
              discount_meli_boost_amount: row.context.discount_meli_boost_amount,
              productId: product.id,
              title: product.title,
              sku: product.sku,
              thumbnail: product.thumbnail,
              permalink: product.permalink,
              availableQuantity: product.availableQuantity,
              mlCategoryId: product.mlCategoryId,
              listingType: product.listingType,
              logisticType: product.logisticType,
              isFull: product.isFull,
              isFlex: product.isFlex,
            },
          });
        }
      }),
    );
  }

  const withCosts = await attachInventorySkuFinancials(
    userId,
    built.map((row) => row.item),
  );
  const offers = built.map((row, index) => ({
    ...row,
    item: withCosts[index] ?? row.item,
  }));
  liveOffersCache.set(cacheKey, { data: offers, expiresAt: Date.now() + CACHE_TTL_MS });
  return offers;
}
