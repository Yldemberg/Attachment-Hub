import type { PromotionItem, PromotionInboxEntry } from "@workspace/api-client-react";

export type PromotionItemFields = Pick<
  PromotionItem,
  | "originalPrice"
  | "maxOriginalPrice"
  | "minDiscountedPrice"
  | "maxDiscountedPrice"
  | "suggestedDiscountedPrice"
  | "stockMin"
  | "stockMax"
  | "availableQuantity"
  | "startDate"
  | "endDate"
  | "price"
  | "discountPercentage"
  | "status"
  | "netProceeds"
  | "feeSubsidyAmount"
  | "taxPercent"
  | "purchasePrice"
  | "offerId"
>;

export type PromotionActivationConfig = {
  needsPrice: boolean;
  needsStock: boolean;
  stockOptional: boolean;
  needsTopDealPrice: boolean;
  hasPriceSuggestion: boolean;
  confirmOnly: boolean;
};

const NO_PRICE_TYPES = new Set([
  "VOLUME",
  "MARKETPLACE_CAMPAIGN",
  "SMART",
  "PRICE_MATCHING",
  "PRE_NEGOTIATED",
  "SELLER_COUPON_CAMPAIGN",
]);

export function getPromotionActivationConfig(promotionType: string): PromotionActivationConfig {
  if (NO_PRICE_TYPES.has(promotionType)) {
    return {
      needsPrice: false,
      needsStock: false,
      stockOptional: false,
      needsTopDealPrice: false,
      hasPriceSuggestion: false,
      confirmOnly: true,
    };
  }

  if (promotionType === "LIGHTNING") {
    return {
      needsPrice: true,
      needsStock: true,
      stockOptional: false,
      needsTopDealPrice: false,
      hasPriceSuggestion: true,
      confirmOnly: false,
    };
  }

  if (promotionType === "DOD") {
    return {
      needsPrice: true,
      needsStock: true,
      stockOptional: true,
      needsTopDealPrice: false,
      hasPriceSuggestion: true,
      confirmOnly: false,
    };
  }

  if (promotionType === "UNHEALTHY_STOCK") {
    return {
      needsPrice: false,
      needsStock: true,
      stockOptional: false,
      needsTopDealPrice: false,
      hasPriceSuggestion: false,
      confirmOnly: false,
    };
  }

  if (promotionType === "DEAL") {
    return {
      needsPrice: true,
      needsStock: false,
      stockOptional: false,
      needsTopDealPrice: true,
      hasPriceSuggestion: false,
      confirmOnly: false,
    };
  }

  return {
    needsPrice: true,
    needsStock: false,
    stockOptional: false,
    needsTopDealPrice: false,
    hasPriceSuggestion: true,
    confirmOnly: false,
  };
}

/**
 * Faixa de preço promocional permitida pelo ML.
 * - min_discounted_price → piso (desconto máximo)
 * - max_discounted_price → teto credível (desconto mínimo)
 */
export function getPriceBounds(
  _promotionType: string,
  item: PromotionItemFields,
): { min: number | null; max: number | null } {
  const minDiscounted = item.minDiscountedPrice ?? null;
  const maxDiscounted = item.maxDiscountedPrice ?? null;
  const original = item.originalPrice ?? null;

  let min = minDiscounted;
  let max = maxDiscounted ?? original;

  if (min != null && max != null && min > max) {
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    min = lo;
    max = hi;
  }

  return { min, max };
}

/** Ajusta deal_price para a faixa credível do ML (evita ERROR_CREDIBILITY_DISCOUNTED_PRICE). */
export function clampDealPriceToBounds(
  price: number,
  bounds: { min: number | null; max: number | null },
): number {
  let next = Math.round(price * 100) / 100;
  if (bounds.max != null && next > bounds.max) next = bounds.max;
  if (bounds.min != null && next < bounds.min) next = bounds.min;
  return Math.round(next * 100) / 100;
}

export function calcDiscountPercent(original: number, finalPrice: number): number {
  if (original <= 0) return 0;
  return Math.round(((original - finalPrice) / original) * 100);
}

export function calcFinalFromDiscount(original: number, discountPercent: number): number {
  return Math.round((original - calcDiscountAmount(original, discountPercent)) * 100) / 100;
}

export function calcDiscountAmount(original: number, discountPercent: number): number {
  return Math.round((original * (discountPercent / 100)) * 100) / 100;
}

function isDiscountCeiling(
  price: number | null | undefined,
  maxDiscounted: number | null | undefined,
): boolean {
  return price != null && maxDiscounted != null && Math.abs(price - maxDiscounted) < 0.02;
}

/** Preço promocional sugerido pelo ML. Na relâmpago, o teto (`maxDiscountedPrice`) não é a proposta. */
export function resolveSuggestedDealPrice(
  item: PromotionItemFields & { discountPercent?: number | null },
  promotionType?: string,
): number | null {
  // Oferta relâmpago: preço igual ao teto é o desconto mínimo, não a proposta da Central.
  if (promotionType === "LIGHTNING") {
    const original = item.originalPrice ?? null;
    const min = item.minDiscountedPrice ?? null;
    const max = item.maxDiscountedPrice ?? null;
    const proposal = (price: number | null | undefined): price is number => {
      if (price == null || !(price > 0)) return false;
      if (isDiscountCeiling(price, max)) return false;
      if (original != null && original > 0) {
        if (price >= original - 0.009) return false;
        if (!(((original - price) / original) * 100 > 5)) return false;
      }
      if (min != null && price < min - 0.02) return false;
      if (max != null && price > max + 0.02) return false;
      return true;
    };
    if (proposal(item.suggestedDiscountedPrice)) return item.suggestedDiscountedPrice;
    if (proposal(item.price)) return item.price;
    if (original != null && item.discountPercentage != null && item.discountPercentage > 5) {
      const derived = calcFinalFromDiscount(original, item.discountPercentage);
      if (proposal(derived)) return derived;
    }
    return null;
  }

  const maxDiscounted = item.maxDiscountedPrice ?? null;
  const fitsCeiling = (price: number) => maxDiscounted == null || price <= maxDiscounted + 0.009;

  if (
    item.suggestedDiscountedPrice != null &&
    item.suggestedDiscountedPrice > 0 &&
    fitsCeiling(item.suggestedDiscountedPrice)
  ) {
    return item.suggestedDiscountedPrice;
  }
  if (item.status === "candidate" && item.price != null && item.price > 0) {
    const minDiscounted = item.minDiscountedPrice;
    if (
      minDiscounted != null &&
      maxDiscounted != null &&
      item.price >= minDiscounted &&
      item.price <= maxDiscounted
    ) {
      return item.price;
    }
    const original = item.originalPrice;
    const isCeilingPrice = isDiscountCeiling(item.price, maxDiscounted);
    const isNearOriginal = original != null && item.price >= original * 0.85;
    if (!isCeilingPrice && !isNearOriginal && fitsCeiling(item.price)) {
      return item.price;
    }
  }
  const percent =
    item.discountPercentage != null && item.discountPercentage > 0
      ? item.discountPercentage
      : item.discountPercent != null && item.discountPercent > 0
        ? item.discountPercent
        : null;
  if (item.originalPrice != null && percent != null) {
    const derived = calcFinalFromDiscount(item.originalPrice, percent);
    if (fitsCeiling(derived)) return derived;
  }
  if (promotionType === "DEAL" || promotionType === "SELLER_CAMPAIGN") {
    return campaignCeilingPrice(item);
  }
  return null;
}

/** Teto da campanha quando ele é o maior preço que ainda desconta mais de 5%. */
export function campaignCeilingPrice(item: PromotionItemFields): number | null {
  const max = item.maxDiscountedPrice ?? null;
  if (max == null || !(max > 0)) return null;
  const original = item.originalPrice ?? null;
  const min = item.minDiscountedPrice ?? null;
  if (original != null && original > 0) {
    if (max >= original - 0.009) return null;
    if (!(((original - max) / original) * 100 > 5)) return null;
  }
  if (min != null && max < min - 0.02) return null;
  return Math.round(max * 100) / 100;
}

export function resolveSuggestedDiscountPercent(
  item: PromotionItemFields & { discountPercent?: number | null },
  suggestedPrice: number | null,
): number | null {
  if (item.discountPercentage != null && item.discountPercentage > 0) {
    const derived =
      item.originalPrice != null
        ? calcFinalFromDiscount(item.originalPrice, item.discountPercentage)
        : null;
    const ceiling =
      derived != null && isDiscountCeiling(derived, item.maxDiscountedPrice ?? null);
    const conflicts =
      suggestedPrice != null && derived != null && Math.abs(derived - suggestedPrice) >= 0.02;
    if (!(ceiling && conflicts)) return Math.round(item.discountPercentage);
  }
  if (item.discountPercent != null && item.discountPercent > 0) {
    return item.discountPercent;
  }
  if (item.originalPrice != null && suggestedPrice != null) {
    return calcDiscountPercent(item.originalPrice, suggestedPrice);
  }
  return null;
}

export function formatPriceInput(value: number): string {
  return value.toFixed(2).replace(".", ",");
}

export function mergeItemFields(
  base: PromotionInboxEntry | PromotionItem | null,
  fresh?: PromotionItem | null,
): PromotionItemFields & {
  itemId: string;
  title?: string | null;
  thumbnail?: string | null;
  sku?: string | null;
  discountPercent?: number | null;
} {
  const itemId =
    base && "itemId" in base ? base.itemId : (base as PromotionItem | null)?.itemId ?? "";
  const src = { ...base, ...fresh } as PromotionInboxEntry & PromotionItem;
  const inbox = base as PromotionInboxEntry | null;
  return {
    itemId,
    title: src.title,
    thumbnail: src.thumbnail,
    sku: src.sku,
    status: fresh?.status ?? src.status ?? inbox?.itemStatus ?? null,
    price: fresh?.price ?? src.price ?? null,
    discountPercentage: fresh?.discountPercentage ?? src.discountPercentage ?? null,
    discountPercent: inbox?.discountPercent ?? null,
    originalPrice: src.originalPrice ?? fresh?.originalPrice ?? null,
    maxOriginalPrice: fresh?.maxOriginalPrice ?? inbox?.maxOriginalPrice ?? null,
    minDiscountedPrice: src.minDiscountedPrice ?? fresh?.minDiscountedPrice ?? null,
    maxDiscountedPrice: src.maxDiscountedPrice ?? fresh?.maxDiscountedPrice ?? null,
    suggestedDiscountedPrice: fresh?.suggestedDiscountedPrice ?? src.suggestedDiscountedPrice ?? null,
    netProceeds: fresh?.netProceeds ?? src.netProceeds ?? null,
    feeSubsidyAmount: fresh?.feeSubsidyAmount ?? src.feeSubsidyAmount ?? null,
    taxPercent: fresh?.taxPercent ?? src.taxPercent ?? null,
    purchasePrice: fresh?.purchasePrice ?? src.purchasePrice ?? null,
    stockMin: fresh?.stockMin ?? inbox?.stockMin ?? null,
    stockMax: fresh?.stockMax ?? inbox?.stockMax ?? null,
    availableQuantity: src.availableQuantity ?? fresh?.availableQuantity ?? null,
    startDate: fresh?.startDate ?? inbox?.startDate ?? null,
    endDate: fresh?.endDate ?? inbox?.endDate ?? null,
    offerId: fresh?.offerId ?? src.offerId ?? inbox?.offerId ?? null,
  };
}

export function formatPromotionValidity(start?: string | null, end?: string | null): string | null {
  if (!start && !end) return null;
  const fmt = (iso: string) =>
    new Date(iso).toLocaleString("pt-BR", {
      weekday: "long",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  if (start && end) return `${fmt(start)} — ${fmt(end)}`;
  if (start) return `A partir de ${fmt(start)}`;
  return `Até ${fmt(end!)}`;
}

export function defaultStockValue(
  item: PromotionItemFields,
  config: PromotionActivationConfig,
  promotionType?: string,
): string {
  const total = item.availableQuantity ?? 0;
  let min = item.stockMin ?? 1;
  let max = item.stockMax ?? (total > 0 ? total : 1);

  if (config.needsStock || config.stockOptional) {
    // Oferta relâmpago: usar faixa do ML; fallback 6–10 só se a API não informar.
    if (promotionType === "LIGHTNING") {
      if (item.stockMin == null && item.stockMax == null) {
        min = 6;
        max = 10;
      } else {
        min = item.stockMin ?? 1;
        max = item.stockMax ?? min;
      }
      if (total > 0) max = Math.min(max, total);
    } else if (total > 0) {
      max = Math.min(max, total);
    }

    const suggested = min > 0 ? min : 1;
    const upper = max >= min ? max : min;
    const clamped = total > 0 ? Math.min(upper, suggested) : suggested;
    return String(Math.max(min, clamped));
  }
  return total > 0 ? String(total) : "1";
}
