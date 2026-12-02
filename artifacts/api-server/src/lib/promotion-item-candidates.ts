export type ItemCandidateSource = {
  itemId: string;
  accountId: string;
  accountNickname?: string | null;
  title?: string | null;
  sku?: string | null;
  thumbnail?: string | null;
  permalink?: string | null;
  availableQuantity?: number | null;
  logisticType?: string | null;
  isFull?: boolean | null;
  isFlex?: boolean | null;
};

export type ItemPromotionContext = {
  id?: string | null;
  type?: string | null;
  status?: string | null;
  price?: number | null;
  original_price?: number | null;
  min_discounted_price?: number | null;
  max_discounted_price?: number | null;
  suggested_discounted_price?: number | null;
  name?: string | null;
  offer_id?: string | null;
  ref_id?: string | null;
  seller_percentage?: number | null;
  meli_percentage?: number | null;
  discount_percentage?: number | null;
  start_date?: string | null;
  end_date?: string | null;
  finish_date?: string | null;
  net_proceeds?: unknown;
};

type CandidatePriceSource = {
  status?: string | null;
  price?: number | null;
  suggested_discounted_price?: number | null;
  min_discounted_price?: number | null;
  max_discounted_price?: number | null;
  original_price?: number | null;
  discount_percentage?: number | null;
  seller_percentage?: number | null;
  meli_percentage?: number | null;
};

export type ItemCandidateEntry = ItemCandidateSource & {
  promotionId: string;
  promotionType: string;
  promotionName: string | null;
  deadlineDate: string | null;
  itemStatus: "candidate";
  originalPrice: number | null;
  suggestedDiscountedPrice: number | null;
  minDiscountedPrice: number | null;
  maxDiscountedPrice: number | null;
  startDate: string | null;
  endDate: string | null;
  discountPercent: number | null;
  offerId: string | null;
  netProceeds: { amount: number; currency: string | null } | null;
};

/** Estoque conhecido e zerado. Quantidade ainda não sincronizada continua na lista. */
export function isOutOfStock(availableQuantity: number | null | undefined): boolean {
  return typeof availableQuantity === "number" && availableQuantity <= 0;
}

export function itemCandidateKey(entry: {
  itemId: string;
  promotionId: string;
  promotionType: string;
}): string {
  return `${entry.itemId}:${entry.promotionType}:${entry.promotionId}`;
}

export function pickActivationOfferId(
  contexts: ItemPromotionContext[],
  promotionId: string,
  promotionType: string,
): string | null {
  const matching = contexts.filter((context) => {
    if (context.type?.trim() !== promotionType) return false;
    const id = context.id?.trim();
    return !id || id === promotionId;
  });
  const candidates = matching.filter((context) => (context.status ?? "").toLowerCase() === "candidate");
  const pool = candidates.length > 0 ? candidates : matching;
  for (const context of pool) {
    const id = offerIdOf(context);
    if (id?.startsWith("CANDIDATE-")) return id;
  }
  for (const context of pool) {
    const id = offerIdOf(context);
    if (id) return id;
  }
  return null;
}

function offerIdOf(context: ItemPromotionContext): string | null {
  const explicit = context.offer_id?.trim();
  if (explicit) return explicit;
  const ref = context.ref_id?.trim();
  if (ref && (ref.startsWith("OFFER-") || ref.startsWith("CANDIDATE-"))) return ref;
  return null;
}

function promotionIdOf(context: ItemPromotionContext): string | null {
  const id = context.id?.trim();
  if (id) return id;
  return offerIdOf(context);
}

function promotionNameOf(context: ItemPromotionContext, promotionType: string): string | null {
  const name = context.name?.trim();
  if (name) return name;
  if (promotionType === "SMART") return "Com redução de tarifas";
  return null;
}

function netProceedsOf(value: unknown): { amount: number; currency: string | null } | null {
  if (typeof value === "number" && Number.isFinite(value)) return { amount: value, currency: "BRL" };
  if (value == null || typeof value !== "object") return null;
  const record = value as { amount?: unknown; currency?: unknown; currency_id?: unknown };
  const amount = typeof record.amount === "number" ? record.amount : Number(record.amount);
  if (!Number.isFinite(amount)) return null;
  const currency =
    typeof record.currency === "string"
      ? record.currency
      : typeof record.currency_id === "string"
        ? record.currency_id
        : null;
  return { amount, currency };
}

function discountPercentOf(original: number | null, price: number | null): number | null {
  if (original == null || price == null || original <= 0 || price >= original) return null;
  return Math.round(((original - price) / original) * 100);
}

/** Campanhas com Participar que o Mercado Livre devolve no anúncio. */
export function itemCandidateInboxEntries(
  source: ItemCandidateSource,
  contexts: ItemPromotionContext[],
  resolvePrice: (item: CandidatePriceSource, promotionType: string) => number | null = () => null,
): ItemCandidateEntry[] {
  if (isOutOfStock(source.availableQuantity)) return [];
  const entries: ItemCandidateEntry[] = [];
  const seen = new Set<string>();

  for (const context of contexts) {
    if ((context.status ?? "").toLowerCase() !== "candidate") continue;
    const promotionType = context.type?.trim();
    const promotionId = promotionIdOf(context);
    if (!promotionType || !promotionId) continue;

    const key = itemCandidateKey({ itemId: source.itemId, promotionType, promotionId });
    if (seen.has(key)) continue;
    seen.add(key);

    const original = context.original_price ?? null;
    const suggested = resolvePrice(
      {
        status: "candidate",
        price: context.price,
        suggested_discounted_price: context.suggested_discounted_price,
        min_discounted_price: context.min_discounted_price,
        max_discounted_price: context.max_discounted_price,
        original_price: original,
        seller_percentage: context.seller_percentage,
        meli_percentage: context.meli_percentage,
        discount_percentage: context.discount_percentage,
      },
      promotionType,
    );

    entries.push({
      ...source,
      promotionId,
      promotionType,
      promotionName: promotionNameOf(context, promotionType),
      deadlineDate: context.finish_date ?? context.end_date ?? null,
      itemStatus: "candidate",
      originalPrice: original,
      suggestedDiscountedPrice: suggested,
      minDiscountedPrice: context.min_discounted_price ?? null,
      maxDiscountedPrice: context.max_discounted_price ?? null,
      startDate: context.start_date ?? null,
      endDate: context.end_date ?? context.finish_date ?? null,
      discountPercent: discountPercentOf(original, suggested),
      offerId: offerIdOf(context),
      netProceeds: netProceedsOf(context.net_proceeds),
    });
  }

  return entries;
}
