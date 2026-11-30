/** O ML recusa ativar quando o desconto não passa de 5%. */
export const ML_MINIMUM_DISCOUNT_PERCENT = 5;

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
  return Math.round(original * (1 - percent / 100) * 100) / 100;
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

/**
 * Preço que o Mercado Livre mostra como preço final da relâmpago.
 * `price` perto do original é o teto (desconto mínimo), não a sugestão.
 * O MLB4497867929 vinha R$ 48,44 (−3%) enquanto a Central mostra R$ 23,99 (52%).
 */
export function pickLightningSuggestedPrice(item: SuggestedPriceSource): number | null {
  const original = item.original_price ?? null;
  const min = item.min_discounted_price ?? null;
  const max = item.max_discounted_price ?? null;
  const fits = (price: number | null | undefined): price is number =>
    price != null && fitsDealBounds(price, original, min, max);

  if (fits(item.price)) return Math.round(item.price * 100) / 100;
  if (fits(item.suggested_discounted_price)) {
    return Math.round(item.suggested_discounted_price * 100) / 100;
  }
  if (fits(item.deal_price)) return Math.round(item.deal_price * 100) / 100;
  if (fits(item.total_price_for_boosted_offer)) {
    return Math.round(item.total_price_for_boosted_offer * 100) / 100;
  }

  if (original != null) {
    const seller = item.seller_percentage ?? 0;
    const meli = item.meli_percentage ?? 0;
    const percents = [item.discount_percentage, item.seller_percentage];
    if (seller > 0 && meli > 0) percents.push(seller + meli);
    if (!(seller > 0) && meli > 0) percents.push(meli);
    for (const percent of percents) {
      if (percent == null) continue;
      const derived = priceFromDiscountPercent(original, percent);
      if (fits(derived)) return derived;
    }
  }

  return null;
}
