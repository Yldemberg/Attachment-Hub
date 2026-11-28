import { getDb } from "./db";
import {
  fullStockSnapshotTable,
  productsTable,
  skuMandateInventoryTable,
} from "@workspace/db/schema";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { productHasFullLocalStock, variationQuantityForSku } from "./product-sku";

export type StockChannel = "full" | "local";

export type ListingStockLine = { channel: StockChannel; quantity: number | null };

export type ListingStockSource = {
  id: string;
  sku: string | null;
  isFull: boolean;
  isFlex: boolean;
  logisticType: string | null;
  availableQuantity: number;
  variationsJson?: unknown;
  mlItemId?: string | null;
};

/** Saldo físico do SKU: Full soma inventários distintos; Local é o mandatário, uma vez. */
export type SkuStockBalance = {
  full: number | null;
  local: number | null;
};

export type ListingStockBundle = {
  linesByProductId: Map<string, ListingStockLine[]>;
  skuStockBySku: Map<string, SkuStockBalance>;
};

export function skuKey(sku: string | null | undefined): string {
  return sku?.trim().toLowerCase() ?? "";
}

export function rowSellsFull(row: { isFull?: boolean | null; logisticType?: string | null }): boolean {
  if (row.isFull) return true;
  const logistic = (row.logisticType ?? "").toLowerCase();
  return logistic === "fulfillment" || logistic.includes("fulfillment");
}

export function knownQuantities(lines: ListingStockLine[]): number[] {
  return lines.map((line) => line.quantity).filter((qty): qty is number => qty != null);
}

/** Crítico quando alguma linha conhecida está abaixo do limiar. Full 0 entra, mesmo com available_quantity alto. */
export function isCriticalStock(lines: ListingStockLine[], threshold = 5): boolean {
  return knownQuantities(lines).some((qty) => qty < threshold);
}

/** Tem estoque se alguma linha é maior que zero. Linha desconhecida não conta. */
export function hasSellableStock(lines: ListingStockLine[]): boolean {
  return knownQuantities(lines).some((qty) => qty > 0);
}

/** Quantidade oferecida do anúncio: soma das linhas conhecidas (Full + Local). */
export function sellableQuantity(lines: ListingStockLine[]): number {
  return knownQuantities(lines).reduce((sum, qty) => sum + qty, 0);
}

function emptyBundle(): ListingStockBundle {
  return { linesByProductId: new Map(), skuStockBySku: new Map() };
}

/**
 * Linhas por anúncio e saldo por SKU.
 * Full do anúncio é o snapshot de fulfillment (null se ainda não sincronizou).
 * Local do anúncio comum é a quantidade do MLB; no Full com depósito local, o snapshot local ou o mandatário.
 */
export async function loadListingStock(
  userId: string,
  accountIds: string[],
  rows: ListingStockSource[],
): Promise<ListingStockBundle> {
  const bundle = emptyBundle();
  if (rows.length === 0 || accountIds.length === 0) return bundle;

  const db = getDb();
  const ids = rows.map((row) => row.id);
  const skuList = [...new Set(rows.map((row) => skuKey(row.sku)).filter((key) => key.length > 0))];

  const idMatch = ids.length > 0 ? inArray(fullStockSnapshotTable.productId, ids) : undefined;
  const skuMatch =
    skuList.length > 0
      ? sql`lower(trim(${fullStockSnapshotTable.sku})) in (${sql.join(
          skuList.map((key) => sql`${key}`),
          sql`, `,
        )})`
      : undefined;
  const snapScope =
    idMatch && skuMatch ? or(idMatch, skuMatch) : (idMatch ?? skuMatch);

  const [snaps, mandates] = await Promise.all([
    snapScope
      ? db
          .select({
            accountId: fullStockSnapshotTable.accountId,
            productId: fullStockSnapshotTable.productId,
            inventoryId: fullStockSnapshotTable.inventoryId,
            sku: fullStockSnapshotTable.sku,
            availableQuantity: fullStockSnapshotTable.availableQuantity,
          })
          .from(fullStockSnapshotTable)
          .where(and(inArray(fullStockSnapshotTable.accountId, accountIds), snapScope))
      : Promise.resolve([]),
    db
      .select({
        sku: skuMandateInventoryTable.sku,
        quantity: skuMandateInventoryTable.quantity,
      })
      .from(skuMandateInventoryTable)
      .where(eq(skuMandateInventoryTable.userId, userId)),
  ]);

  const fullByProduct = new Map<string, number>();
  const localSnapByProduct = new Map<string, number>();
  const fullBySku = new Map<string, number>();
  const seenInventory = new Set<string>();

  for (const snap of snaps) {
    const local = snap.inventoryId.startsWith("local:");
    if (snap.productId) {
      const bucket = local ? localSnapByProduct : fullByProduct;
      bucket.set(snap.productId, (bucket.get(snap.productId) ?? 0) + snap.availableQuantity);
    }
    if (local) continue;
    const invKey = `${snap.accountId}:${snap.inventoryId}`;
    if (seenInventory.has(invKey)) continue;
    seenInventory.add(invKey);
    const key = skuKey(snap.sku);
    if (!key) continue;
    fullBySku.set(key, (fullBySku.get(key) ?? 0) + snap.availableQuantity);
  }

  const mandateBySku = new Map<string, number>();
  for (const mandate of mandates) {
    const key = skuKey(mandate.sku);
    if (key) mandateBySku.set(key, mandate.quantity);
  }

  const nonFullQtyBySku = new Map<string, number[]>();
  for (const row of rows) {
    const key = skuKey(row.sku);
    if (!key || rowSellsFull(row)) continue;
    const list = nonFullQtyBySku.get(key) ?? [];
    const variationQty = variationQuantityForSku(row.variationsJson, row.sku ?? "");
    list.push(variationQty ?? row.availableQuantity);
    nonFullQtyBySku.set(key, list);
  }

  for (const key of skuList) {
    const mandate = mandateBySku.get(key);
    const nonFull = nonFullQtyBySku.get(key) ?? [];
    const local =
      mandate != null ? mandate : nonFull.length > 0 ? Math.min(...nonFull) : null;
    bundle.skuStockBySku.set(key, {
      full: fullBySku.has(key) ? fullBySku.get(key)! : null,
      local,
    });
  }

  for (const row of rows) {
    const sellsFull = rowSellsFull(row);
    const sellsFullLocal = productHasFullLocalStock({ ...row, isFull: sellsFull });
    const snapFull = fullByProduct.has(row.id) ? fullByProduct.get(row.id)! : null;
    const snapLocal = localSnapByProduct.has(row.id) ? localSnapByProduct.get(row.id)! : null;
    const mandate = skuKey(row.sku) ? mandateBySku.get(skuKey(row.sku)) : undefined;
    const lines: ListingStockLine[] = [];

    if (sellsFull || snapFull != null) {
      lines.push({ channel: "full", quantity: snapFull });
    }
    if (!sellsFull) {
      const variationQty = variationQuantityForSku(row.variationsJson, row.sku ?? "");
      lines.push({ channel: "local", quantity: variationQty ?? row.availableQuantity });
    } else if (sellsFullLocal) {
      lines.push({ channel: "local", quantity: snapLocal ?? mandate ?? null });
    }

    if (lines.length === 0) {
      lines.push({ channel: "local", quantity: row.availableQuantity });
    }
    bundle.linesByProductId.set(row.id, lines);
  }

  // #region agent log
  const divergent: Array<Record<string, unknown>> = [];
  const bySku = new Map<string, ListingStockSource[]>();
  for (const row of rows) {
    const key = skuKey(row.sku);
    if (!key) continue;
    const list = bySku.get(key) ?? [];
    list.push(row);
    bySku.set(key, list);
  }
  for (const [key, group] of bySku) {
    const samples = group.slice(0, 8).map((row) => {
      const lines = bundle.linesByProductId.get(row.id) ?? [];
      const localLine = lines.find((line) => line.channel === "local");
      const fullLine = lines.find((line) => line.channel === "full");
      return {
        mlItemId: row.mlItemId ?? null,
        isFull: rowSellsFull(row),
        isFlex: row.isFlex,
        logisticType: row.logisticType,
        availableQuantity: row.availableQuantity,
        variationQty: variationQuantityForSku(row.variationsJson, row.sku ?? ""),
        displayedLocal: localLine?.quantity ?? null,
        displayedFull: fullLine?.quantity ?? null,
      };
    });
    const locals = samples
      .map((sample) => sample.displayedLocal)
      .filter((qty): qty is number => typeof qty === "number");
    const distinct = new Set(locals);
    if (distinct.size > 1 || key.includes("k12")) {
      divergent.push({
        sku: key,
        listings: group.length,
        mandateLocal: bundle.skuStockBySku.get(key)?.local ?? null,
        distinctLocal: [...distinct],
        samples,
      });
    }
  }
  if (divergent.length > 0) {
    divergent.sort((a, b) => {
      const score = (sku: string) => (sku.includes("k12") ? 0 : 1);
      return score(String(a.sku)) - score(String(b.sku));
    });
    fetch("http://localhost:7506/ingest/31930d86-3d78-4b8d-95ba-dad177d0b112", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "755d80" },
      body: JSON.stringify({
        sessionId: "755d80",
        runId: "pre-fix",
        hypothesisId: "A",
        location: "listing-stock.ts:loadListingStock",
        message: "SKUs with different displayed Local quantities",
        data: { divergentCount: divergent.length, skus: divergent.slice(0, 6) },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
  }
  // #endregion

  return bundle;
}

export function stockFieldsFor(
  bundle: ListingStockBundle,
  product: { id: string; sku: string | null },
): { stockLines: ListingStockLine[]; skuStock: SkuStockBalance | null } {
  const key = skuKey(product.sku);
  return {
    stockLines: bundle.linesByProductId.get(product.id) ?? [],
    skuStock: key ? (bundle.skuStockBySku.get(key) ?? { full: null, local: null }) : null,
  };
}

export async function countCriticalStock(
  userId: string,
  accountIds: string[],
  threshold = 5,
): Promise<number> {
  if (accountIds.length === 0) return 0;
  const db = getDb();
  const rows = await db
    .select({
      id: productsTable.id,
      sku: productsTable.sku,
      isFull: productsTable.isFull,
      isFlex: productsTable.isFlex,
      logisticType: productsTable.logisticType,
      availableQuantity: productsTable.availableQuantity,
    })
    .from(productsTable)
    .where(inArray(productsTable.accountId, accountIds));
  const bundle = await loadListingStock(userId, accountIds, rows);
  let count = 0;
  for (const row of rows) {
    if (isCriticalStock(bundle.linesByProductId.get(row.id) ?? [], threshold)) count += 1;
  }
  return count;
}
