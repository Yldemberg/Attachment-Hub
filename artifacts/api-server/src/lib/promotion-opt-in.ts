/** Tipos cujo POST de participação exige offer_id. Campanha própria e tradicional não entram. */
export const PROMOTION_TYPES_REQUIRING_OFFER_ID = new Set([
  "SMART",
  "SMART_LIGHTNING",
  "PRE_NEGOTIATED",
  "PRICE_MATCHING",
  "PRICE_MATCHING_MELI_ALL",
  "UNHEALTHY_STOCK",
  "BANK",
]);

export type PromotionOptInBody = {
  promotionId: string;
  promotionType: string;
  dealPrice?: number | null;
  topDealPrice?: number | null;
  stock?: number | null;
  offerId?: string | null;
  needsPrice: boolean;
};

/**
 * Corpo do POST /seller-promotions/items/{id}.
 * Relâmpago não leva promotion_id. offer_id só vai nos tipos que o ML exige.
 */
export function buildPromotionOptInPayload(body: PromotionOptInBody): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    promotion_type: body.promotionType,
  };
  if (body.promotionType !== "LIGHTNING") {
    payload.promotion_id = body.promotionId;
    if (PROMOTION_TYPES_REQUIRING_OFFER_ID.has(body.promotionType) && body.offerId) {
      payload.offer_id = body.offerId;
    }
  }
  if (body.needsPrice && body.dealPrice != null) payload.deal_price = body.dealPrice;
  if (body.promotionType !== "LIGHTNING" && body.topDealPrice != null) {
    payload.top_deal_price = body.topDealPrice;
  }
  if (body.stock != null) payload.stock = body.stock;
  return payload;
}

export type PromotionWindow = {
  id?: string | null;
  type?: string | null;
  status?: string | null;
  name?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  price?: number | null;
};

const BLOCKING_STATUSES = new Set([
  "started",
  "active",
  "pending",
  "programmed",
  "sync_requested",
]);

const ACTIVE_STATUSES = new Set(["started", "active"]);

function timestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}

function rangesOverlap(
  leftStart: string | null | undefined,
  leftEnd: string | null | undefined,
  rightStart: string | null | undefined,
  rightEnd: string | null | undefined,
): boolean {
  const startA = timestamp(leftStart) ?? Number.NEGATIVE_INFINITY;
  const endA = timestamp(leftEnd) ?? Number.POSITIVE_INFINITY;
  const startB = timestamp(rightStart) ?? Number.NEGATIVE_INFINITY;
  const endB = timestamp(rightEnd) ?? Number.POSITIVE_INFINITY;
  return startA <= endB && startB <= endA;
}

function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString("pt-BR", {
    day: "numeric",
    month: "short",
    timeZone: "America/Sao_Paulo",
  });
}

function periodText(offer: PromotionWindow): string | null {
  if (offer.startDate && offer.endDate) {
    return `de ${formatDay(offer.startDate)} a ${formatDay(offer.endDate)}`;
  }
  if (offer.endDate) return `até ${formatDay(offer.endDate)}`;
  if (offer.startDate) return `a partir de ${formatDay(offer.startDate)}`;
  return null;
}

/**
 * Oferta já ativa ou programada que cruza a campanha e impede o ML de aceitar o candidato.
 * Sem conflito de período, devolve null para manter a mensagem genérica.
 */
export function overlappingPromotionMessage(input: {
  campaignId: string;
  campaignType: string;
  campaignStart?: string | null;
  campaignEnd?: string | null;
  offers: PromotionWindow[];
  typeLabels: Record<string, string>;
}): string | null {
  const blocking = input.offers.filter((offer) => {
    const status = (offer.status ?? "").toLowerCase();
    if (!BLOCKING_STATUSES.has(status)) return false;
    if (offer.id && offer.id === input.campaignId && offer.type === input.campaignType) return false;
    return rangesOverlap(
      input.campaignStart,
      input.campaignEnd,
      offer.startDate,
      offer.endDate,
    );
  });
  if (blocking.length === 0) return null;

  const offer =
    blocking.find((item) => ACTIVE_STATUSES.has((item.status ?? "").toLowerCase())) ?? blocking[0];
  if (!offer) return null;

  const type = offer.type ?? "";
  const label = input.typeLabels[type] ?? (type || "outra promoção");
  const name = offer.name?.trim();
  const title = name && name.toLowerCase() !== label.toLowerCase() ? `${name} (${label})` : label;
  const status = ACTIVE_STATUSES.has((offer.status ?? "").toLowerCase()) ? "ativa" : "programada";
  const period = periodText(offer);
  const when = period ? `${status} ${period}` : status;
  const price =
    typeof offer.price === "number" && Number.isFinite(offer.price)
      ? ` a ${offer.price.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}`
      : "";
  const lead = `Este anúncio já tem a oferta ${title}${price}, ${when}`;
  const closed = lead.endsWith(".") ? lead : `${lead}.`;
  return `${closed} O Mercado Livre não aceita a entrada enquanto essa oferta estiver vigente.`;
}

/** Desconto individual ativo que cobre a campanha. É o que o ML recusa na entrada. */
export function blockingPriceDiscounts(input: {
  campaignStart?: string | null;
  campaignEnd?: string | null;
  offers: PromotionWindow[];
}): PromotionWindow[] {
  return input.offers.filter((offer) => {
    if (offer.type !== "PRICE_DISCOUNT") return false;
    if (!ACTIVE_STATUSES.has((offer.status ?? "").toLowerCase())) return false;
    return rangesOverlap(input.campaignStart, input.campaignEnd, offer.startDate, offer.endDate);
  });
}
