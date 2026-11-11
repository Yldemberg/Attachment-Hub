import { getDb } from "./db";
import {
  accountsTable,
  productsTable,
  fullStockSnapshotTable,
} from "@workspace/db/schema";
import { and, eq, or, sql } from "drizzle-orm";
import { computeFullSkuMetrics, type FullSkuStatus } from "./full-engine";
import { getOrCreateFullSettings } from "./full-overview";
import { sumFullSalesMaps } from "./full-sync";
import { getOpenInboundAggByAccount } from "./full-inbound";
import {
  isPromotionCurrentlyOpen,
  listAllPromotionItems,
  listSellerPromotions,
  type MlPromotionItem,
} from "./ml-promotions";
import { logger } from "./logger";

export type FullFamiliesFocus = "all" | "pareto_risk" | "box_locked" | "pareto_no_promo";

export type FullFamilyPromotion = {
  id: string;
  type: string;
  name: string;
};

export type FullFamilyVariation = {
  label: string;
  sku: string | null;
  productId: string;
  mlItemId: string | null;
  thumbnail: string | null;
  unitsSold: number;
  /** Share of the family's period units. Null when sales are lifetime only. */
  salesSharePct: number | null;
  salesSource: "period" | "lifetime";
  stockFull: number | null;
  coverageDays: number | null;
  suggestedQty: number;
  sendBy: string | null;
  status: FullSkuStatus;
  onPromotion: boolean;
  promotions: FullFamilyPromotion[];
  isTopSeller: boolean;
};

export type FullFamilyCard = {
  id: string;
  familyId: string | null;
  name: string;
  thumbnail: string | null;
  isPareto: boolean;
  paretoSharePct: number;
  unitsSoldPeriod: number;
  status: FullSkuStatus;
  sendBy: string | null;
  suggestedQty: number;
  onPromotionCount: number;
  variationCount: number;
  boxLocked: boolean;
  boxLockedByLabel: string | null;
  winnerLabel: string | null;
  winnerCoverageDays: number | null;
  variations: FullFamilyVariation[];
};

export type FullFamiliesKpis = {
  paretoAtRiskCount: number;
  boxLockedCount: number;
  paretoWithoutPromotionCount: number;
};

export type FullFamiliesResult = {
  accountId: string;
  salesPeriodDays: number;
  kpis: FullFamiliesKpis;
  families: FullFamilyCard[];
  totalFamilies: number;
};

type ProductRow = typeof productsTable.$inferSelect;

type StoredVariation = {
  id?: string | number | null;
  sku?: string | null;
  available_quantity?: number | null;
  sold_quantity?: number | null;
  picture_url?: string | null;
  attributes?: Array<{ name?: string | null; value?: string | null }> | null;
};

type SnapAgg = { available: number; notAvailable: number };

type VariationDraft = {
  key: string;
  label: string;
  sku: string | null;
  productId: string;
  mlItemId: string | null;
  thumbnail: string | null;
  unitsSold: number;
  salesSource: "period" | "lifetime";
  stockFull: number | null;
  inTransitQty: number;
  onPromotion: boolean;
  promotions: FullFamilyPromotion[];
};

const STATUS_RANK: Record<FullSkuStatus, number> = {
  ruptura: 0,
  critico: 1,
  parado: 2,
  saudavel: 3,
};

function trim(v: string | null | undefined): string {
  return (v ?? "").trim();
}

function parseVariations(raw: unknown): StoredVariation[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is StoredVariation => !!v && typeof v === "object");
}

function priceOnPromotion(amount: string | null, regularAmount: string | null): boolean {
  if (amount == null || regularAmount == null) return false;
  const sale = Number(amount);
  const list = Number(regularAmount);
  return Number.isFinite(sale) && Number.isFinite(list) && list > sale && sale > 0;
}

function variationAttributeLabel(v: StoredVariation, fallback: string): string {
  const parts = (v.attributes ?? [])
    .map((a) => trim(a.value))
    .filter(Boolean);
  if (parts.length > 0) return parts.join(" · ");
  const sku = trim(v.sku);
  return sku || fallback;
}

function worstStatus(statuses: FullSkuStatus[]): FullSkuStatus {
  if (statuses.length === 0) return "saudavel";
  return statuses.reduce((worst, status) =>
    STATUS_RANK[status] < STATUS_RANK[worst] ? status : worst,
  );
}

function earliestSendBy(rows: Array<{ sendBy: string | null; suggestedQty: number }>): string | null {
  let best: string | null = null;
  for (const row of rows) {
    if (!row.sendBy || row.suggestedQty <= 0) continue;
    if (!best || row.sendBy < best) best = row.sendBy;
  }
  return best;
}

export function markParetoShares<T extends { unitsSoldPeriod: number }>(
  families: T[],
): Array<T & { isPareto: boolean; paretoSharePct: number }> {
  const total = families.reduce((sum, family) => sum + family.unitsSoldPeriod, 0);
  const ranked = [...families].sort((a, b) => b.unitsSoldPeriod - a.unitsSoldPeriod);
  const pareto = new Set<T>();
  if (total > 0) {
    let cumulative = 0;
    for (const family of ranked) {
      pareto.add(family);
      cumulative += family.unitsSoldPeriod;
      if (cumulative >= total * 0.8) break;
    }
  }
  return families.map((family) => ({
    ...family,
    isPareto: pareto.has(family),
    paretoSharePct: total > 0 ? Math.round((family.unitsSoldPeriod / total) * 1000) / 10 : 0,
  }));
}

function promotionsFor(
  itemIds: Array<string | null>,
  byItem: Map<string, FullFamilyPromotion[]>,
  pricePromo: boolean,
): { promotions: FullFamilyPromotion[]; onPromotion: boolean } {
  const promotions: FullFamilyPromotion[] = [];
  for (const itemId of itemIds) {
    if (!itemId) continue;
    for (const promo of byItem.get(itemId) ?? []) {
      if (!promotions.some((row) => row.id === promo.id && row.type === promo.type)) {
        promotions.push(promo);
      }
    }
  }
  return { promotions, onPromotion: pricePromo || promotions.length > 0 };
}

async function listStartedPromotionItems(
  accountId: string,
  promotionId: string,
  promotionType: string,
): Promise<MlPromotionItem[]> {
  return listAllPromotionItems(accountId, promotionId, promotionType, { status: "started" });
}

async function loadStartedPromotionsByItem(
  accountId: string,
  mlUserId: string,
): Promise<Map<string, FullFamilyPromotion[]>> {
  const map = new Map<string, FullFamilyPromotion[]>();
  let promotions;
  try {
    promotions = await listSellerPromotions(accountId, mlUserId);
  } catch (err) {
    logger.warn({ err, accountId }, "Full families: list promotions failed");
    return map;
  }

  const open = promotions.filter(isPromotionCurrentlyOpen);
  const chunkSize = 3;
  for (let i = 0; i < open.length; i += chunkSize) {
    const chunk = open.slice(i, i + chunkSize);
    await Promise.all(
      chunk.map(async (promo) => {
        try {
          const items = await listStartedPromotionItems(accountId, promo.id, promo.type);
          const name = trim(promo.name) || promo.type;
          for (const item of items) {
            if (item.status && item.status !== "started") continue;
            const list = map.get(item.id) ?? [];
            if (!list.some((row) => row.id === promo.id && row.type === promo.type)) {
              list.push({ id: promo.id, type: promo.type, name });
            }
            map.set(item.id, list);
          }
        } catch (err) {
          logger.warn(
            { err, accountId, promotionId: promo.id },
            "Full families: promotion items failed",
          );
        }
      }),
    );
  }
  return map;
}

export async function buildFullFamiliesForAccount(opts: {
  userId: string;
  accountId: string;
  periodDaysOverride?: number;
  statusFilter?: FullSkuStatus | "all";
  search?: string;
  paretoOnly?: boolean;
  withoutPromotion?: boolean;
  focus?: FullFamiliesFocus;
}): Promise<FullFamiliesResult> {
  const db = getDb();
  const settingsRow = await getOrCreateFullSettings(opts.userId, opts.accountId);
  const salesPeriodDays =
    opts.periodDaysOverride && [7, 15, 30, 60].includes(opts.periodDaysOverride)
      ? opts.periodDaysOverride
      : settingsRow.salesPeriodDays;

  const fullProducts = await db
    .select()
    .from(productsTable)
    .where(
      and(
        eq(productsTable.accountId, opts.accountId),
        or(
          eq(productsTable.isFull, true),
          sql`${productsTable.logisticType} ILIKE '%fulfillment%'`,
        )!,
      ),
    );

  const snapshots = await db
    .select()
    .from(fullStockSnapshotTable)
    .where(eq(fullStockSnapshotTable.accountId, opts.accountId));

  const snapByProductId = new Map<string, SnapAgg>();
  const snapByMlItemId = new Map<string, SnapAgg>();
  const snapBySku = new Map<string, SnapAgg>();
  const mergeSnap = (map: Map<string, SnapAgg>, key: string, available: number, notAvailable: number) => {
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { available, notAvailable });
      return;
    }
    prev.available += available;
    prev.notAvailable += notAvailable;
  };
  for (const snap of snapshots) {
    if (snap.inventoryId.startsWith("local:")) continue;
    if (snap.productId) {
      mergeSnap(snapByProductId, snap.productId, snap.availableQuantity, snap.notAvailableQuantity);
    }
    if (snap.mlItemId) {
      mergeSnap(snapByMlItemId, snap.mlItemId, snap.availableQuantity, snap.notAvailableQuantity);
    }
    const sku = snap.sku.trim().toLowerCase();
    if (sku) mergeSnap(snapBySku, sku, snap.availableQuantity, snap.notAvailableQuantity);
  }

  const { bySku: salesBySku, byItemId: salesByItemId } = await sumFullSalesMaps(
    [opts.accountId],
    salesPeriodDays,
  );
  const { bySku: inboundBySku } = await getOpenInboundAggByAccount(opts.accountId);

  const [account] = await db
    .select({ mlUserId: accountsTable.mlUserId })
    .from(accountsTable)
    .where(eq(accountsTable.id, opts.accountId))
    .limit(1);
  const promosByItem = account?.mlUserId
    ? await loadStartedPromotionsByItem(opts.accountId, account.mlUserId)
    : new Map<string, FullFamilyPromotion[]>();

  const engineParams = {
    coverageTargetDays: settingsRow.coverageTargetDays,
    leadTimeDays: settingsRow.leadTimeDays,
    salesPeriodDays,
    stuckMultiplier: settingsRow.stuckMultiplier,
  };

  const stockForSku = (sku: string | null): number | null => {
    if (!sku) return null;
    const snap = snapBySku.get(sku.trim().toLowerCase());
    return snap ? snap.available : null;
  };

  const stockForProducts = (group: ProductRow[], sku: string | null): number | null => {
    const fromSku = stockForSku(sku);
    if (fromSku != null) return fromSku;
    let sum = 0;
    let found = false;
    for (const product of group) {
      const snap =
        snapByProductId.get(product.id) ??
        (product.mlItemId ? snapByMlItemId.get(product.mlItemId) : undefined);
      if (!snap) continue;
      found = true;
      sum += snap.available;
    }
    return found ? sum : null;
  };

  const periodUnitsForProducts = (group: ProductRow[], sku: string | null): number => {
    if (sku) {
      const bySku = salesBySku.get(sku) ?? 0;
      if (bySku > 0) return bySku;
    }
    let byItem = 0;
    for (const product of group) {
      if (product.mlItemId) byItem += salesByItemId.get(product.mlItemId) ?? 0;
    }
    return byItem;
  };

  const groups = new Map<string, ProductRow[]>();
  for (const product of fullProducts) {
    const familyId = trim(product.familyId);
    const key = familyId ? `family:${familyId}` : `item:${product.id}`;
    const list = groups.get(key) ?? [];
    list.push(product);
    groups.set(key, list);
  }

  const built: Array<Omit<FullFamilyCard, "isPareto" | "paretoSharePct">> = [];

  for (const [groupKey, members] of groups) {
    const familyId = trim(members.find((row) => trim(row.familyId))?.familyId);
    const familyName = trim(members.find((row) => trim(row.familyName))?.familyName);
    const drafts: VariationDraft[] = [];
    const single = members.length === 1 ? members[0] : null;
    const storedVars = single ? parseVariations(single.variationsJson) : [];

    if (single && storedVars.length > 0) {
      const skuCounts = new Map<string, number>();
      for (const variation of storedVars) {
        const sku = trim(variation.sku);
        if (sku) skuCounts.set(sku, (skuCounts.get(sku) ?? 0) + 1);
      }
      storedVars.forEach((variation, index) => {
        const sku = trim(variation.sku) || null;
        const uniqueSku = !!sku && skuCounts.get(sku) === 1;
        let unitsSold = 0;
        let salesSource: "period" | "lifetime" = "lifetime";
        if (uniqueSku && sku) {
          unitsSold = salesBySku.get(sku) ?? 0;
          salesSource = "period";
        } else if (!sku && storedVars.length === 1 && single.mlItemId) {
          unitsSold = salesByItemId.get(single.mlItemId) ?? 0;
          salesSource = "period";
        } else {
          unitsSold = Math.max(0, Number(variation.sold_quantity) || 0);
          salesSource = "lifetime";
        }
        const snap = sku ? stockForSku(sku) : null;
        const promo = promotionsFor(
          [single.mlItemId],
          promosByItem,
          priceOnPromotion(single.amount, single.regularAmount),
        );
        drafts.push({
          key: `${single.id}:${variation.id ?? index}`,
          label: variationAttributeLabel(variation, single.title ?? "Variação"),
          sku,
          productId: single.id,
          mlItemId: single.mlItemId,
          thumbnail: trim(variation.picture_url) || single.thumbnail,
          unitsSold,
          salesSource,
          stockFull: snap,
          inTransitQty: uniqueSku && sku ? (inboundBySku.get(sku)?.qty ?? 0) : 0,
          onPromotion: promo.onPromotion,
          promotions: promo.promotions,
        });
      });
    } else {
      const bySku = new Map<string, ProductRow[]>();
      const withoutSku: ProductRow[] = [];
      for (const product of members) {
        const sku = trim(product.sku);
        if (!sku) withoutSku.push(product);
        else {
          const list = bySku.get(sku) ?? [];
          list.push(product);
          bySku.set(sku, list);
        }
      }
      const pushGroup = (sku: string | null, group: ProductRow[]) => {
        const rep = [...group].sort((a, b) => (b.soldQuantity ?? 0) - (a.soldQuantity ?? 0))[0]!;
        const promo = promotionsFor(
          group.map((row) => row.mlItemId),
          promosByItem,
          group.some((row) => priceOnPromotion(row.amount, row.regularAmount)),
        );
        const unitsSold = periodUnitsForProducts(group, sku);
        drafts.push({
          key: sku ? `sku:${sku}` : `item:${rep.id}`,
          label: trim(rep.title) || sku || "Variação",
          sku,
          productId: rep.id,
          mlItemId: rep.mlItemId,
          thumbnail: rep.thumbnail,
          unitsSold,
          salesSource: "period",
          stockFull: stockForProducts(group, sku),
          inTransitQty: sku ? (inboundBySku.get(sku)?.qty ?? 0) : 0,
          onPromotion: promo.onPromotion,
          promotions: promo.promotions,
        });
      };
      for (const [sku, group] of bySku) pushGroup(sku, group);
      for (const product of withoutSku) pushGroup(null, [product]);
    }

    if (drafts.length === 0) continue;

    const familyPeriod = drafts.reduce(
      (sum, draft) => sum + (draft.salesSource === "period" ? draft.unitsSold : 0),
      0,
    );
    const topUnits = drafts.reduce(
      (max, draft) =>
        draft.salesSource === "period" && draft.unitsSold > max ? draft.unitsSold : max,
      0,
    );

    const variations: FullFamilyVariation[] = drafts.map((draft) => {
      const metrics =
        draft.stockFull == null
          ? { coverageDays: null, suggestedQty: 0, sendBy: null, status: "saudavel" as const }
          : computeFullSkuMetrics(
              { stockFull: draft.stockFull, unitsSoldPeriod: draft.salesSource === "period" ? draft.unitsSold : 0 },
              { ...engineParams, inTransit: draft.inTransitQty },
            );
      return {
        label: draft.label,
        sku: draft.sku,
        productId: draft.productId,
        mlItemId: draft.mlItemId,
        thumbnail: draft.thumbnail,
        unitsSold: draft.unitsSold,
        salesSharePct:
          draft.salesSource === "period" && familyPeriod > 0
            ? Math.round((draft.unitsSold / familyPeriod) * 1000) / 10
            : null,
        salesSource: draft.salesSource,
        stockFull: draft.stockFull,
        coverageDays: metrics.coverageDays,
        suggestedQty: metrics.suggestedQty,
        sendBy: metrics.sendBy,
        status: metrics.status,
        onPromotion: draft.onPromotion,
        promotions: draft.promotions,
        isTopSeller: topUnits > 0 && draft.salesSource === "period" && draft.unitsSold === topUnits,
      };
    });

    const winner = [...variations]
      .filter((row) => row.salesSource === "period" && row.unitsSold > 0)
      .sort((a, b) => b.unitsSold - a.unitsSold)[0];
    const winnerNeedsStock = winner?.status === "ruptura" || winner?.status === "critico";
    const holders = winnerNeedsStock
      ? variations.filter(
          (row) =>
            row !== winner &&
            (row.status === "saudavel" || row.status === "parado") &&
            (row.stockFull ?? 0) > 0,
        )
      : [];
    const slow = holders.sort((a, b) => (b.coverageDays ?? Number.POSITIVE_INFINITY) - (a.coverageDays ?? Number.POSITIVE_INFINITY))[0];

    const thumbnail =
      variations.find((row) => row.isTopSeller && row.thumbnail)?.thumbnail ??
      variations.find((row) => row.thumbnail)?.thumbnail ??
      null;

    built.push({
      id: groupKey,
      familyId: familyId || null,
      name: familyName || trim(members[0]?.title) || "Família",
      thumbnail,
      unitsSoldPeriod: familyPeriod,
      status: worstStatus(variations.map((row) => row.status)),
      sendBy: earliestSendBy(variations),
      suggestedQty: variations.reduce((sum, row, index) => {
        const key = row.sku?.trim().toLowerCase();
        if (key && variations.findIndex((other) => other.sku?.trim().toLowerCase() === key) !== index) {
          return sum;
        }
        return sum + row.suggestedQty;
      }, 0),
      onPromotionCount: variations.filter((row) => row.onPromotion).length,
      variationCount: variations.length,
      boxLocked: !!slow,
      boxLockedByLabel: slow?.label ?? null,
      winnerLabel: winner?.label ?? null,
      winnerCoverageDays: winner?.coverageDays ?? null,
      variations,
    });
  }

  const withPareto = markParetoShares(built);
  const kpis: FullFamiliesKpis = {
    paretoAtRiskCount: withPareto.filter(
      (family) => family.isPareto && (family.status === "ruptura" || family.status === "critico"),
    ).length,
    boxLockedCount: withPareto.filter((family) => family.boxLocked).length,
    paretoWithoutPromotionCount: withPareto.filter(
      (family) => family.isPareto && family.onPromotionCount === 0,
    ).length,
  };

  const search = opts.search?.trim().toLowerCase();
  let families = withPareto.filter((family) => {
    if (search) {
      const hay = [
        family.name,
        family.familyId ?? "",
        ...family.variations.flatMap((row) => [row.label, row.sku ?? "", row.mlItemId ?? ""]),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(search)) return false;
    }
    if (opts.statusFilter && opts.statusFilter !== "all" && family.status !== opts.statusFilter) {
      return false;
    }
    if (opts.paretoOnly && !family.isPareto) return false;
    if (opts.withoutPromotion && family.onPromotionCount > 0) return false;
    if (opts.focus === "pareto_risk") {
      if (!family.isPareto || (family.status !== "ruptura" && family.status !== "critico")) return false;
    }
    if (opts.focus === "box_locked" && !family.boxLocked) return false;
    if (opts.focus === "pareto_no_promo" && (!family.isPareto || family.onPromotionCount > 0)) {
      return false;
    }
    return true;
  });

  families.sort((a, b) => {
    if (a.isPareto !== b.isPareto) return a.isPareto ? -1 : 1;
    const byStatus = STATUS_RANK[a.status] - STATUS_RANK[b.status];
    if (byStatus !== 0) return byStatus;
    return b.unitsSoldPeriod - a.unitsSoldPeriod;
  });

  return {
    accountId: opts.accountId,
    salesPeriodDays,
    kpis,
    families,
    totalFamilies: withPareto.length,
  };
}
