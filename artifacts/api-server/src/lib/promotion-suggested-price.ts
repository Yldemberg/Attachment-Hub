/** O ML recusa ativar quando o desconto não passa de 5%. */
export const ML_MINIMUM_DISCOUNT_PERCENT = 5;

export const ML_MINIMUM_DISCOUNT_MESSAGE =
  "O Mercado Livre exige desconto maior que 5% sobre o preço inicial. Este anúncio está com desconto menor que isso.";

export type SuggestedPriceSource = {
  status?: string | null;
  price?: number | null;
  suggested_discounted_price?: number | null;
  deal_price?: number | null;
  min_discounted_price?: number | null;
  max_discounted_price?: number | null;
  original_price?: number | null;
  discount_percentage?: number | null;
  seller_percentage?: number | null;
  meli_percentage?: number | null;
  total_price_for_boosted_offer?: number | null;
};

export function discountPercentOf(original: number, price: number): number {
  return ((original - price) / original) * 100;
}

export function priceFromDiscountPercent(original: number, percent: number): number | null {
  if (!(original > 0) || !(percent > 0) || percent >= 100) return null;
  // Desconto em centavos primeiro: 5% de 79,90 é R$ 4,00, e o preço fica 75,90 — não 75,91.
  const discount = Math.round(original * (percent / 100) * 100) / 100;
  return Math.round((original - discount) * 100) / 100;
}

function fitsDealBounds(
  price: number,
  original: number | null | undefined,
  min: number | null | undefined,
  max: number | null | undefined,
): boolean {
  if (!(price > 0)) return false;
  if (original != null && original > 0 && price >= original - 0.009) return false;
  if (original != null && original > 0 && !(discountPercentOf(original, price) > ML_MINIMUM_DISCOUNT_PERCENT)) {
    return false;
  }
  if (min != null && price < min - 0.02) return false;
  if (max != null && price > max + 0.02) return false;
  return true;
}

/** Preço igual a `max_discounted_price`: maior valor ainda aceito, não a proposta da Central. */
export function isDiscountCeiling(
  price: number | null | undefined,
  maxDiscounted: number | null | undefined,
): boolean {
  return price != null && maxDiscounted != null && Math.abs(price - maxDiscounted) < 0.02;
}

/**
 * Preço que a Central mostra na oferta relâmpago.
 * `max_discounted_price` é o teto (desconto mínimo), mesmo quando o desconto passa de 5%.
 * A proposta fica em `suggested_discounted_price`, ou em `price` quando esse valor é menor que o teto.
 */
export function pickLightningSuggestedPrice(item: SuggestedPriceSource): number | null {
  const original = item.original_price ?? null;
  const min = item.min_discounted_price ?? null;
  const max = item.max_discounted_price ?? null;
  const proposal = (price: number | null | undefined): price is number =>
    price != null && fitsDealBounds(price, original, min, max) && !isDiscountCeiling(price, max);
  const round = (price: number) => Math.round(price * 100) / 100;

  if (proposal(item.suggested_discounted_price)) return round(item.suggested_discounted_price);
  if (proposal(item.price)) return round(item.price);
  if (proposal(item.deal_price)) return round(item.deal_price);
  if (proposal(item.total_price_for_boosted_offer)) return round(item.total_price_for_boosted_offer);

  return pickPercentDerivedPrice(item);
}

/**
 * Preço da campanha com percentual (SMART / co-fondeada) quando `price` vem 0.
 * Usa o percentual do vendedor e, se os dois existirem, também a soma com o do ML.
 */
export function pickPercentDerivedPrice(item: SuggestedPriceSource): number | null {
  const original = item.original_price ?? null;
  if (original == null) return null;
  const min = item.min_discounted_price ?? null;
  const max = item.max_discounted_price ?? null;
  const proposal = (price: number | null | undefined): price is number =>
    price != null && fitsDealBounds(price, original, min, max) && !isDiscountCeiling(price, max);

  const seller = item.seller_percentage ?? 0;
  const meli = item.meli_percentage ?? 0;
  const percents = [item.discount_percentage, item.seller_percentage];
  if (seller > 0 && meli > 0) percents.push(seller + meli);
  if (!(seller > 0) && meli > 0) percents.push(meli);
  for (const percent of percents) {
    if (percent == null || !(percent > 0)) continue;
    const derived = priceFromDiscountPercent(original, percent);
    if (proposal(derived)) return derived;
  }
  return null;
}

/**
 * Preço do candidato que não é relâmpago.
 * DEAL usa `suggested_discounted_price` ou `price`. SMART deixa `price` em 0 e o desconto no percentual.
 */
export function pickNonLightningCandidatePrice(item: SuggestedPriceSource): number | null {
  if (item.suggested_discounted_price != null && item.suggested_discounted_price > 0) {
    return item.suggested_discounted_price;
  }
  if (item.status === "candidate" && item.price != null && item.price > 0) {
    const minDiscounted = item.min_discounted_price;
    const maxDiscounted = item.max_discounted_price;
    if (
      minDiscounted != null &&
      maxDiscounted != null &&
      item.price >= minDiscounted &&
      item.price <= maxDiscounted
    ) {
      return item.price;
    }
    const original = item.original_price;
    const isCeilingPrice =
      maxDiscounted != null && Math.abs(item.price - maxDiscounted) < 0.02;
    const isNearOriginal = original != null && item.price >= original * 0.85;
    if (!isCeilingPrice && !isNearOriginal) return item.price;
  } else if (item.status !== "candidate" && item.price != null && item.price > 0) {
    return item.price;
  }
  return pickPercentDerivedPrice(item);
}

/**
 * Campanha tradicional ou própria: sem proposta abaixo do teto, o preço da oferta é `max_discounted_price`.
 * Só vale quando o desconto passa de 5% e o valor cabe entre min e max.
 */
export function pickTraditionalCampaignPrice(item: SuggestedPriceSource): number | null {
  const max = item.max_discounted_price ?? null;
  if (max == null) return null;
  const original = item.original_price ?? null;
  const min = item.min_discounted_price ?? null;
  if (!fitsDealBounds(max, original, min, max)) return null;
  return Math.round(max * 100) / 100;
}

const CEILING_OFFER_TYPES = new Set(["DEAL", "SELLER_CAMPAIGN"]);

/**
 * Preço do candidato. Relâmpago ignora o teto. Campanha tradicional e campanha própria
 * usam o teto quando ele é a única oferta e o desconto passa de 5%.
 */
export function resolveCandidateDealPrice(
  item: SuggestedPriceSource,
  promotionType?: string,
): number | null {
  if (promotionType === "LIGHTNING") return pickLightningSuggestedPrice(item);
  const resolved = pickNonLightningCandidatePrice(item);
  if (resolved != null) return resolved;
  if (promotionType != null && CEILING_OFFER_TYPES.has(promotionType)) {
    return pickTraditionalCampaignPrice(item);
  }
  return null;
}

/** O único preço da campanha desconta 5% ou menos. */
export function traditionalCampaignDiscountMessage(item: SuggestedPriceSource): string | null {
  const original = item.original_price ?? null;
  const max = item.max_discounted_price ?? item.price ?? null;
  if (original == null || !(original > 0) || max == null || !(max > 0)) return null;
  if (max >= original - 0.009) return null;
  if (discountPercentOf(original, max) > ML_MINIMUM_DISCOUNT_PERCENT) return null;
  return ML_MINIMUM_DISCOUNT_MESSAGE;
}
