import { productsTable } from "@workspace/db/schema";
import { or, sql, type SQL } from "drizzle-orm";

/** Case-insensitive seller SKU compare ("K3NecPre" === "k3necpre"). */
export function sellerSkusEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Match listings by seller SKU across ML (`sku`) and Amazon (`sku` / `amazon_sku`).
 * Case-insensitive so "K3NecPre" e "k3necpre" caem no mesmo mandato.
 */
export function productsMatchSellerSku(sku: string): SQL {
  const needle = sku.trim();
  return or(
    sql`lower(trim(coalesce(${productsTable.sku}, ''))) = lower(${needle})`,
    sql`lower(trim(coalesce(${productsTable.amazonSku}, ''))) = lower(${needle})`,
  )!;
}

/**
 * Same as {@link productsMatchSellerSku}, plus variation rows in `variations_json`.
 * Used when mirroring listing content: the SKU may live on a child variation.
 */
export function productsMatchSellerSkuIncludingVariations(sku: string): SQL {
  const needle = sku.trim();
  return or(
    productsMatchSellerSku(needle),
    sql`exists (
      select 1
      from jsonb_array_elements(
        case
          when jsonb_typeof(${productsTable.variationsJson}) = 'array' then ${productsTable.variationsJson}
          else '[]'::jsonb
        end
      ) as v
      where lower(trim(coalesce(v->>'sku', ''))) = lower(${needle})
    )`,
  )!;
}

export function isAmazonProductRow(row: {
  platform?: string | null;
  amazonSku?: string | null;
  mlItemId?: string | null;
}): boolean {
  return row.platform === "amazon" || !!row.amazonSku?.trim();
}

/** Anúncio Full que também vende do depósito do vendedor (Flex no mesmo anúncio). */
export function productHasFullLocalStock(row: {
  isFull?: boolean | null;
  isFlex?: boolean | null;
  logisticType?: string | null;
}): boolean {
  if (!row.isFull) return false;
  if (row.isFlex) return true;
  return (row.logisticType ?? "").toLowerCase().includes("self_service");
}

type VariationQtyRow = { sku?: string | null; available_quantity?: number | null };

/** Quantidade da variação com este SKU, quando `variations_json` a guarda. */
export function variationQuantityForSku(json: unknown, sku: string): number | null {
  if (!Array.isArray(json)) return null;
  const hits: number[] = [];
  for (const row of json) {
    if (!row || typeof row !== "object") continue;
    const rec = row as VariationQtyRow;
    if (!sellerSkusEqual(rec.sku, sku) || typeof rec.available_quantity !== "number") continue;
    hits.push(rec.available_quantity);
  }
  if (hits.length === 0) return null;
  return Math.min(...hits);
}

/** Atualiza `available_quantity` das variações cujo SKU bate (sem diferenciar maiúsculas). */
export function patchVariationJsonQuantity(json: unknown, sku: string, quantity: number): unknown {
  if (!Array.isArray(json)) return json;
  let changed = false;
  const next = json.map((row) => {
    if (!row || typeof row !== "object") return row;
    const rec = row as VariationQtyRow;
    if (!sellerSkusEqual(rec.sku, sku)) return row;
    changed = true;
    return { ...rec, available_quantity: quantity };
  });
  return changed ? next : json;
}
