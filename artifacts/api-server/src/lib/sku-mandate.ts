import { getDb } from "./db";
import {
  accountsTable,
  productsTable,
  skuMandateInventoryTable,
  skuInventoryMovementsTable,
  skuInventoryMovementListingsTable,
  type SkuInventoryMovementOperation,
  type SkuInventoryMovementSource,
} from "@workspace/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import { logger } from "./logger";
import {
  productsMatchSellerSkuIncludingVariations,
  sellerSkusEqual,
  variationQuantityForSku,
} from "./product-sku";

/**
 * Persiste a quantidade mandatária do SKU para o usuário (espelho lógico nos anúncios).
 * Reusa a grafia já gravada para "ABC" e "abc" não virarem dois saldos.
 */
export async function upsertSkuMandateQuantity(userId: string, sku: string, quantity: number): Promise<void> {
  const db = getDb();
  const q = Math.max(0, Math.floor(quantity));
  const needle = sku.trim();
  if (!needle) return;
  const [existing] = await db
    .select({ sku: skuMandateInventoryTable.sku })
    .from(skuMandateInventoryTable)
    .where(
      and(
        eq(skuMandateInventoryTable.userId, userId),
        sql`lower(trim(${skuMandateInventoryTable.sku})) = lower(${needle})`,
      ),
    )
    .limit(1);
  const storedSku = existing?.sku ?? needle;
  await db
    .insert(skuMandateInventoryTable)
    .values({ userId, sku: storedSku, quantity: q })
    .onConflictDoUpdate({
      target: [skuMandateInventoryTable.userId, skuMandateInventoryTable.sku],
      set: { quantity: q, updatedAt: new Date() },
    });
}

/** Saldo mandatário deste SKU, se já existir (comparação sem diferenciar maiúsculas). */
export async function getSkuMandateQuantity(userId: string, sku: string): Promise<number | null> {
  const needle = sku.trim();
  if (!needle) return null;
  const db = getDb();
  const [row] = await db
    .select({ quantity: skuMandateInventoryTable.quantity })
    .from(skuMandateInventoryTable)
    .where(
      and(
        eq(skuMandateInventoryTable.userId, userId),
        sql`lower(trim(${skuMandateInventoryTable.sku})) = lower(${needle})`,
      ),
    )
    .limit(1);
  return row ? row.quantity : null;
}

/**
 * Estoque vigente do SKU: mandatário, senão o menor saldo de anúncio não Full
 * (quantidade da variação quando o SKU está em `variations_json`, nunca a soma da raiz).
 */
export async function lookupGovernedSkuQuantity(userId: string, sku: string): Promise<number | null> {
  const mandate = await getSkuMandateQuantity(userId, sku);
  if (mandate != null) return mandate;

  const needle = sku.trim();
  if (!needle) return null;
  const db = getDb();
  const rows = await db
    .select({
      sku: productsTable.sku,
      availableQuantity: productsTable.availableQuantity,
      variationsJson: productsTable.variationsJson,
    })
    .from(productsTable)
    .innerJoin(accountsTable, eq(productsTable.accountId, accountsTable.id))
    .where(
      and(
        eq(accountsTable.userId, userId),
        eq(productsTable.isFull, false),
        productsMatchSellerSkuIncludingVariations(needle),
      ),
    );

  const qtys: number[] = [];
  for (const row of rows) {
    const fromVar = variationQuantityForSku(row.variationsJson, needle);
    if (fromVar != null) qtys.push(fromVar);
    else if (sellerSkusEqual(row.sku, needle)) qtys.push(row.availableQuantity);
  }
  if (qtys.length === 0) return null;
  return Math.min(...qtys);
}

export async function orderHasSaleMovement(userId: string, relatedOrderId: string): Promise<boolean> {
  if (!relatedOrderId) return false;
  const db = getDb();
  const [row] = await db
    .select({ id: skuInventoryMovementsTable.id })
    .from(skuInventoryMovementsTable)
    .where(
      and(
        eq(skuInventoryMovementsTable.userId, userId),
        eq(skuInventoryMovementsTable.relatedOrderId, relatedOrderId),
        eq(skuInventoryMovementsTable.source, "sale"),
      ),
    )
    .limit(1);
  return !!row;
}

export async function findSkuMovementForOrder(params: {
  userId: string;
  sku: string;
  relatedOrderId: string;
  source: SkuInventoryMovementSource;
}): Promise<{ id: string; quantityBefore: number; quantityAfter: number } | null> {
  const needle = params.sku.trim();
  if (!needle || !params.relatedOrderId) return null;
  const db = getDb();
  const [row] = await db
    .select({
      id: skuInventoryMovementsTable.id,
      quantityBefore: skuInventoryMovementsTable.quantityBefore,
      quantityAfter: skuInventoryMovementsTable.quantityAfter,
    })
    .from(skuInventoryMovementsTable)
    .where(
      and(
        eq(skuInventoryMovementsTable.userId, params.userId),
        eq(skuInventoryMovementsTable.relatedOrderId, params.relatedOrderId),
        eq(skuInventoryMovementsTable.source, params.source),
        sql`lower(trim(${skuInventoryMovementsTable.sku})) = lower(${needle})`,
      ),
    )
    .orderBy(desc(skuInventoryMovementsTable.createdAt))
    .limit(1);
  return row ?? null;
}

export type RecordSkuInventoryMovementParams = {
  userId: string;
  sku: string;
  source: SkuInventoryMovementSource;
  operation: SkuInventoryMovementOperation;
  quantityBefore: number;
  quantityAfter: number;
  actorUserId?: string | null;
  relatedOrderId?: string | null;
  relatedProductId?: string | null;
  /** Grava mesmo com delta 0, para a venda retry não descontar de novo. */
  recordEvenIfUnchanged?: boolean;
  /** Propaga falha de insert (fluxo de venda precisa da linha para ser idempotente). */
  throwOnError?: boolean;
};

/**
 * Grava uma linha no livro de movimentações. Delta 0 é ignorado.
 * Falha de insert não interrompe o fluxo de estoque.
 * Devolve o id da linha, ou null quando nada foi gravado.
 */
export async function recordSkuInventoryMovement(params: RecordSkuInventoryMovementParams): Promise<string | null> {
  const sku = params.sku.trim();
  if (!sku) return null;

  const quantityBefore = Math.floor(params.quantityBefore);
  const quantityAfter = Math.max(0, Math.floor(params.quantityAfter));
  const quantityDelta = quantityAfter - quantityBefore;
  if (quantityDelta === 0 && !params.recordEvenIfUnchanged) return null;

  try {
    const db = getDb();
    const [row] = await db
      .insert(skuInventoryMovementsTable)
      .values({
        userId: params.userId,
        sku,
        source: params.source,
        operation: params.operation,
        quantityBefore,
        quantityDelta,
        quantityAfter,
        actorUserId: params.actorUserId ?? null,
        relatedOrderId: params.relatedOrderId ?? null,
        relatedProductId: params.relatedProductId ?? null,
      })
      .returning({ id: skuInventoryMovementsTable.id });
    return row?.id ?? null;
  } catch (err) {
    logger.warn(
      { err, sku, source: params.source, userId: params.userId },
      "failed to record sku inventory movement",
    );
    if (params.throwOnError) throw err;
    return null;
  }
}

export type MovementListingRecord = {
  productId: string | null;
  mlItemId: string | null;
  storeName: string | null;
  quantity: number;
  success: boolean;
  reason: string | null;
};

function clipReason(reason: string | null): string | null {
  if (!reason) return null;
  const text = reason.trim();
  if (!text) return null;
  return text.length > 500 ? text.slice(0, 500) : text;
}

/** Substitui o detalhe por anúncio desta movimentação pelo resultado desta tentativa. */
export async function replaceMovementListings(
  movementId: string,
  listings: MovementListingRecord[],
): Promise<void> {
  try {
    const db = getDb();
    await db
      .delete(skuInventoryMovementListingsTable)
      .where(eq(skuInventoryMovementListingsTable.movementId, movementId));
    if (listings.length === 0) return;
    await db.insert(skuInventoryMovementListingsTable).values(
      listings.map((listing) => ({
        movementId,
        storeName: listing.storeName?.trim() || null,
        mlItemId: listing.mlItemId?.trim() || null,
        productId: listing.productId,
        quantity: Math.max(0, Math.floor(listing.quantity)),
        success: listing.success,
        reason: clipReason(listing.reason),
      })),
    );
  } catch (err) {
    logger.warn({ err, movementId, count: listings.length }, "failed to record movement listings");
  }
}
