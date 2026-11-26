import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { accountsTable, ordersTable, productsTable } from "@workspace/db/schema";
import { getDb } from "./db";
import { PAID_ORDER_STATUSES } from "./ml-order-report";
import {
  hasSellableStock,
  loadListingStock,
  type ListingStockLine,
} from "./listing-stock";
import { joinProblemLines, missingPromotion, moneyAmount, SEM_PROMOCAO } from "./critical-ads-problems";
import { labelLogisticType } from "./sales-report-row-build";

/** Mais de 2 dias sem venda: estritamente acima de 48 horas. */
const STALE_SALE_MS = 2 * 86_400_000;
const SALE_ID_CHUNK = 400;

export type CatalogCriticalAd = {
  itemId: string;
  nomeLoja: string | null;
  titulo: string | null;
  problemas: string;
  permalink: string | null;
  status: string | null;
  tipoEnvio: string | null;
  diasSemVend: string | null;
  /** 1 = ativo sem venda; 2 = pausado/inativo com estoque. */
  group: 1 | 2;
  /** Maior primeiro dentro do grupo (dias sem venda ou unidades paradas). */
  sortValue: number;
};

function wholeDaysSince(date: Date, now: number): number {
  return Math.max(0, Math.floor((now - date.getTime()) / 86_400_000));
}

function olderThanTwoDays(date: Date, now: number): boolean {
  return now - date.getTime() > STALE_SALE_MS;
}

function tipoEnvioLabel(raw: string | null): string | null {
  if (!raw) return null;
  const labels = raw
    .split(",")
    .map((part) => labelLogisticType(part.trim()) ?? part.trim())
    .filter(Boolean);
  return labels.length > 0 ? labels.join(", ") : null;
}

function daysLabel(days: number): string {
  return days === 1 ? "1 dia" : `${days} dias`;
}

function withListingProblems(reason: string, product: {
  price: string | null;
  amount: string | null;
  originalPrice: string | null;
  regularAmount: string | null;
}): string {
  const sale = moneyAmount(product.amount) ?? moneyAmount(product.price);
  const extra = missingPromotion(sale, moneyAmount(product.originalPrice), moneyAmount(product.regularAmount))
    ? [SEM_PROMOCAO]
    : [];
  return joinProblemLines(reason, extra.join("\n")) ?? reason;
}

function variationUnits(raw: unknown): number {
  if (!Array.isArray(raw)) return 0;
  let sum = 0;
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const qty = (entry as { available_quantity?: unknown }).available_quantity;
    const n = typeof qty === "number" ? qty : Number(qty);
    if (Number.isFinite(n) && n > 0) sum += n;
  }
  return sum;
}

function describeStock(lines: ListingStockLine[], variationQty: number): { qty: number; label: string } | null {
  const parts: string[] = [];
  let qty = 0;
  for (const line of lines) {
    if (line.quantity == null || line.quantity <= 0) continue;
    qty += line.quantity;
    parts.push(line.channel === "full" ? `${line.quantity} un. no Full` : `${line.quantity} un. no anúncio`);
  }
  if (qty > 0) return { qty, label: parts.join(" e ") };
  if (variationQty > 0) return { qty: variationQty, label: `${variationQty} un. no anúncio` };
  return null;
}

async function lastPaidSaleByItem(
  accountIds: string[],
  itemIds: string[],
): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (accountIds.length === 0 || itemIds.length === 0) return out;
  const db = getDb();
  const accountList = sql.join(
    accountIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const statusList = sql.join(
    PAID_ORDER_STATUSES.map((status) => sql`${status}`),
    sql`, `,
  );

  for (let i = 0; i < itemIds.length; i += SALE_ID_CHUNK) {
    const chunk = itemIds.slice(i, i + SALE_ID_CHUNK);
    const itemList = sql.join(
      chunk.map((id) => sql`${id}`),
      sql`, `,
    );
    const result = (await db.execute(sql`
      SELECT ${ordersTable.accountId}::text AS account_id,
             elem->>'item_id' AS item_id,
             MAX(${ordersTable.dateCreated}) AS last_sale
      FROM ${ordersTable}
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE
          WHEN jsonb_typeof(${ordersTable.itemsJson}) = 'array' THEN ${ordersTable.itemsJson}
          ELSE '[]'::jsonb
        END
      ) AS elem
      WHERE ${ordersTable.accountId} IN (${accountList})
        AND ${ordersTable.status} IN (${statusList})
        AND elem->>'item_id' IN (${itemList})
      GROUP BY 1, 2
    `)) as { rows?: Array<{ account_id: string; item_id: string; last_sale: string | Date | null }> };

    for (const row of result.rows ?? []) {
      if (!row.account_id || !row.item_id || !row.last_sale) continue;
      const date = row.last_sale instanceof Date ? row.last_sale : new Date(row.last_sale);
      if (Number.isNaN(date.getTime())) continue;
      out.set(`${row.account_id}:${row.item_id}`, date);
    }
  }

  return out;
}

export async function listCatalogCriticalAds(userId: string): Promise<CatalogCriticalAd[]> {
  const db = getDb();
  const accounts = await db
    .select({
      id: accountsTable.id,
      mlNickname: accountsTable.mlNickname,
      mlEmail: accountsTable.mlEmail,
      mlUserId: accountsTable.mlUserId,
    })
    .from(accountsTable)
    .where(
      and(
        eq(accountsTable.userId, userId),
        eq(accountsTable.platform, "mercadolivre"),
        eq(accountsTable.isActive, true),
      ),
    );

  if (accounts.length === 0) return [];

  const accountIds = accounts.map((account) => account.id);
  const storeName = new Map(
    accounts.map((account) => [
      account.id,
      account.mlNickname ?? account.mlEmail ?? account.mlUserId ?? null,
    ]),
  );

  const products = await db
    .select({
      id: productsTable.id,
      accountId: productsTable.accountId,
      mlItemId: productsTable.mlItemId,
      title: productsTable.title,
      sku: productsTable.sku,
      status: productsTable.status,
      availableQuantity: productsTable.availableQuantity,
      soldQuantity: productsTable.soldQuantity,
      price: productsTable.price,
      amount: productsTable.amount,
      originalPrice: productsTable.originalPrice,
      regularAmount: productsTable.regularAmount,
      logisticType: productsTable.logisticType,
      isFull: productsTable.isFull,
      isFlex: productsTable.isFlex,
      permalink: productsTable.permalink,
      variationsJson: productsTable.variationsJson,
      createdAt: productsTable.createdAt,
    })
    .from(productsTable)
    .where(
      and(
        inArray(productsTable.accountId, accountIds),
        isNotNull(productsTable.mlItemId),
        or(
          eq(productsTable.status, "active"),
          eq(productsTable.status, "paused"),
          eq(productsTable.status, "inactive"),
        ),
      ),
    );

  if (products.length === 0) return [];

  const itemIds = products
    .map((product) => product.mlItemId)
    .filter((id): id is string => Boolean(id));
  const held = products.filter((product) => product.status === "paused" || product.status === "inactive");
  const [sales, stockBundle] = await Promise.all([
    lastPaidSaleByItem(accountIds, itemIds),
    held.length > 0
      ? loadListingStock(
          userId,
          accountIds,
          held.map((product) => ({
            id: product.id,
            sku: product.sku,
            isFull: product.isFull,
            isFlex: product.isFlex,
            logisticType: product.logisticType,
            availableQuantity: product.availableQuantity,
          })),
        )
      : Promise.resolve(null),
  ]);

  const now = Date.now();
  const byItem = new Map<string, CatalogCriticalAd>();

  for (const product of products) {
    const itemId = product.mlItemId;
    if (!itemId) continue;
    const status = (product.status ?? "").toLowerCase();
    const lastSale = sales.get(`${product.accountId}:${itemId}`) ?? null;
    const base = {
      itemId,
      nomeLoja: storeName.get(product.accountId) ?? null,
      titulo: product.title,
      permalink: product.permalink,
      status: product.status,
      tipoEnvio: tipoEnvioLabel(product.logisticType),
    };

    if (status === "active") {
      const anchor = lastSale ?? (product.soldQuantity === 0 ? product.createdAt : null);
      if (!anchor || !olderThanTwoDays(anchor, now)) continue;
      const days = wholeDaysSince(anchor, now);
      byItem.set(itemId, {
        ...base,
        problemas: withListingProblems(`Ativo sem vendas há ${daysLabel(days)}`, product),
        diasSemVend: String(days),
        group: 1,
        sortValue: days,
      });
      continue;
    }

    if (status !== "paused" && status !== "inactive") continue;
    const lines = stockBundle?.linesByProductId.get(product.id) ?? [];
    if (lines.length > 0 && !hasSellableStock(lines) && variationUnits(product.variationsJson) <= 0) {
      continue;
    }
    const stock = describeStock(lines, variationUnits(product.variationsJson));
    if (!stock) continue;
    const days = lastSale ? wholeDaysSince(lastSale, now) : null;
    const statusLabel = status === "paused" ? "Pausado" : "Inativo";
    byItem.set(itemId, {
      ...base,
      problemas: withListingProblems(`${statusLabel} com estoque: ${stock.label}`, product),
      diasSemVend: days == null ? null : String(days),
      group: 2,
      sortValue: stock.qty,
    });
  }

  return [...byItem.values()];
}
