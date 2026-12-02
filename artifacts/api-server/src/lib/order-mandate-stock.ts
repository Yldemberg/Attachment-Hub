import { getDb } from "./db";
import { accountsTable, ordersTable, productsTable } from "@workspace/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { logger } from "./logger";
import {
  buildMlItemProductRowSnapshot,
  fetchShipmentEligibleForSkuMandate,
  ml,
  MlItem,
  MlOrder,
  putMlFullLocalStockForSellerSku,
  putMlItemStockForSellerSku,
  readMlFullLocalStockQuantity,
  resolveStockPropagationSource,
} from "./mercadolivre";
import { patchAmazonListingQuantity } from "./amazon-listings";
import { noteLocalError } from "./integration-error-log";
import {
  isAmazonProductRow,
  patchVariationJsonQuantity,
  productHasFullLocalStock,
  productsMatchSellerSkuIncludingVariations,
} from "./product-sku";
import {
  findSkuMovementForOrder,
  getSkuMandateQuantity,
  orderHasSaleMovement,
  lookupGovernedSkuQuantity,
  recordSkuInventoryMovement,
  replaceMovementListings,
  upsertSkuMandateQuantity,
  type MovementListingRecord,
  type RecordSkuInventoryMovementParams,
} from "./sku-mandate";

/**
 * Estados ML tratados como pagamento confirmado (`paid`, `confirmed`, `partially_paid`).
 */
const PAID_LIKE = new Set(["paid", "confirmed", "partially_paid"]);

function isPaidLike(status: string | null | undefined): boolean {
  return status != null && PAID_LIKE.has(status);
}

export type MandateStockTransition = "decrement_sale" | "increment_cancel" | "none";

/**
 * Decide a ação a partir do status atual da order e das flags já persistidas.
 * Isso permite reprocessamento (sync) quando a primeira tentativa não tinha SKU/produto ainda,
 * sem depender apenas do par (status_antigo, status_novo).
 */
export function resolveMandateStockAction(
  status: string | null | undefined,
  mandateSaleApplied: boolean,
  mandateCancelApplied: boolean,
): MandateStockTransition {
  if (mandateSaleApplied && mandateCancelApplied) return "none";

  /** Cancelamento pós-pago: já propagamos estoque na venda; falta estorno entre anúncios. */
  if (status === "cancelled" && mandateSaleApplied && !mandateCancelApplied) return "increment_cancel";

  /** Venda paga reconhecida: ainda não propagamos estoque entre anúncios para este pedido. */
  if (status && isPaidLike(status) && !mandateSaleApplied) return "decrement_sale";

  return "none";
}

/**
 * Legado — idempotência por mudança de status (webhooks repetidos mesmo status paid→paid).
 * Mantido para testes; o fluxo preferido usa `resolveMandateStockAction` + flags no pedido.
 */
export function getMandateStockTransition(
  oldStatus: string | null | undefined,
  newStatus: string | null | undefined,
): MandateStockTransition {
  if (newStatus == null) return "none";
  if (oldStatus != null && oldStatus === newStatus) return "none";
  if (oldStatus != null && isPaidLike(oldStatus) && isPaidLike(newStatus)) return "none";
  if (!isPaidLike(oldStatus) && isPaidLike(newStatus)) return "decrement_sale";
  if (oldStatus != null && isPaidLike(oldStatus) && newStatus === "cancelled") return "increment_cancel";
  return "none";
}

const SIBLING_UPDATE_CONCURRENCY = 4;
const SIBLING_PUT_RETRY_MAX = 4;
const SIBLING_PUT_RETRY_BASE_MS = 400;

function sleepMs(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** PUT no ML / patch Amazon + persistência: retenta com backoff (rede, 429, indisponibilidade). */
async function withSiblingListingRetry(
  op: () => Promise<void>,
  logCtx: {
    accountId: string;
    sku: string;
    sourceListingStock: number;
    mlItemId?: string;
    amazonSku?: string;
  },
): Promise<void> {
  let last: unknown;
  for (let attempt = 0; attempt < SIBLING_PUT_RETRY_MAX; attempt++) {
    try {
      await op();
      return;
    } catch (err) {
      last = err;
      if (attempt === SIBLING_PUT_RETRY_MAX - 1) break;
      const nextDelayMs = SIBLING_PUT_RETRY_BASE_MS * 2 ** attempt;
      logger.warn(
        { err, ...logCtx, attempt: attempt + 1, of: SIBLING_PUT_RETRY_MAX, nextDelayMs },
        "Stock propagation: sibling listing update failed; retrying",
      );
      await sleepMs(nextDelayMs);
    }
  }
  throw last;
}

async function runPool<T>(items: T[], concurrency: number, fn: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i]!);
    }
  };
  const n = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: n }, () => worker()));
}

/**
 * Decide se este pedido entra na propagação de estoque com base no GET /shipments (rejeita só Fulfillment).
 * Sem shipping_id ainda (webhook inicial), usa lista local: produto não Full → elegível.
 */
async function logisticAllowsMandateForOrder(
  sellingAccountId: string,
  order: Pick<MlOrder, "id" | "shipping" | "order_items">,
): Promise<boolean> {
  const rawShipId = order.shipping?.id;
  if (rawShipId != null) {
    return fetchShipmentEligibleForSkuMandate(sellingAccountId, rawShipId as number | bigint);
  }

  logger.info(
    { mlOrderId: order.id, accountId: sellingAccountId },
    "Stock propagation: no shipping id yet — checking local listings for non Full",
  );

  const db = getDb();
  for (const oi of order.order_items) {
    const [soldProduct] = await db
      .select({ isFull: productsTable.isFull })
      .from(productsTable)
      .where(and(eq(productsTable.accountId, sellingAccountId), eq(productsTable.mlItemId, oi.item.id)))
      .limit(1);
    if (soldProduct && !soldProduct.isFull) return true;
  }

  return false;
}

export type PropagateStockResult = {
  synced: number;
  skipped: number;
  results: Array<MovementListingRecord>;
};

function listingStoreName(
  nickname: string | null | undefined,
  amazonStoreName: string | null | undefined,
  platform: string | null | undefined,
): string {
  const name = nickname?.trim() || amazonStoreName?.trim();
  if (name) return name;
  if (platform === "amazon") return "Amazon";
  return "Mercado Livre";
}

/**
 * Serializa leitura e escrita do mesmo SKU entre vendas, ajustes e sync.
 * O lock dura a transação, então cobre as chamadas ao Mercado Livre feitas dentro de `fn`.
 */
export async function withSkuStockLock<T>(userId: string, sku: string, fn: () => Promise<T>): Promise<T> {
  const db = getDb();
  const key = `${userId}:${sku.trim().toLowerCase()}`;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}), 0)`);
    return fn();
  });
}

/**
 * Propaga o estoque `sourceListingStock` para todos os anúncios do `userId` com o mesmo SKU
 * (também variações em `variations_json`), em todas as contas.
 *
 * Anúncio não Full: PUT /items na variação do SKU.
 * Full com estoque local (Flex): só o depósito do vendedor, nunca o centro Full.
 * Full puro: ignorado.
 * Retorna contagens de anúncios sincronizados e ignorados (falha).
 */
export async function propagateStockBySku(params: {
  userId: string;
  effectiveSku: string;
  sourceListingStock: number;
  excludeMlItemId?: string;
  excludeAmazonSku?: string;
  excludeAccountId?: string;
}): Promise<PropagateStockResult> {
  const {
    userId,
    effectiveSku,
    sourceListingStock,
    excludeMlItemId,
    excludeAmazonSku,
    excludeAccountId,
  } = params;
  const db = getDb();

  const targets = await db
    .select({
      product: productsTable,
      platform: accountsTable.platform,
      nickname: accountsTable.mlNickname,
      amazonStoreName: accountsTable.amazonStoreName,
    })
    .from(productsTable)
    .innerJoin(accountsTable, eq(productsTable.accountId, accountsTable.id))
    .where(
      and(
        eq(accountsTable.userId, userId),
        productsMatchSellerSkuIncludingVariations(effectiveSku),
      ),
    );

  const siblings = targets.filter(({ product, platform }) => {
    if (product.isFull && !productHasFullLocalStock(product)) return false;
    if (isAmazonProductRow({ platform, amazonSku: product.amazonSku, mlItemId: product.mlItemId })) {
      const sellerSku = product.amazonSku || product.sku;
      if (!sellerSku) return false;
      if (
        excludeAmazonSku &&
        sellerSku === excludeAmazonSku &&
        product.accountId === excludeAccountId
      ) {
        return false;
      }
      return true;
    }
    if (!product.mlItemId) return false;
    if (
      excludeMlItemId &&
      product.mlItemId === excludeMlItemId &&
      product.accountId === excludeAccountId
    ) {
      return false;
    }
    return true;
  });

  let synced = 0;
  let skipped = 0;
  const results: PropagateStockResult["results"] = [];

  await runPool(
    siblings,
    SIBLING_UPDATE_CONCURRENCY,
    async ({ product: target, platform, nickname, amazonStoreName }) => {
      const storeName = listingStoreName(nickname, amazonStoreName, platform);
      const listingCode = target.mlItemId || target.amazonSku || null;
      if (isAmazonProductRow({ platform, amazonSku: target.amazonSku, mlItemId: target.mlItemId })) {
        const sellerSku = target.amazonSku || target.sku || effectiveSku;
        const logCtx = {
          amazonSku: sellerSku,
          accountId: target.accountId,
          sku: effectiveSku,
          sourceListingStock,
        };
        try {
          await withSiblingListingRetry(
            async () => {
              await patchAmazonListingQuantity(
                target.accountId,
                sellerSku,
                sourceListingStock,
                target.amazonProductType,
              );
              await db
                .update(productsTable)
                .set({ availableQuantity: sourceListingStock, updatedAt: new Date() })
                .where(eq(productsTable.id, target.id));
            },
            logCtx,
          );
          logger.info(logCtx, "Stock propagation: Amazon sibling listing aligned");
          synced++;
          results.push({
            productId: target.id,
            mlItemId: listingCode,
            storeName,
            quantity: sourceListingStock,
            success: true,
            reason: null,
          });
        } catch (err) {
          noteLocalError({
            area: "estoque",
            route: "stock-propagation",
            accountId: target.accountId,
            resourceId: listingCode,
            error: err,
          });
          logger.warn(
            { err, ...logCtx },
            "Stock propagation: failed to update Amazon sibling after retries",
          );
          skipped++;
          results.push({
            productId: target.id,
            mlItemId: listingCode,
            storeName,
            quantity: sourceListingStock,
            success: false,
            reason: (err as Error).message,
          });
        }
        return;
      }

      const mlItemId = target.mlItemId!;
      const logCtx = {
        mlItemId,
        accountId: target.accountId,
        sku: effectiveSku,
        sourceListingStock,
      };
      try {
        await withSiblingListingRetry(
          async () => {
            if (target.isFull) {
              const local = await putMlFullLocalStockForSellerSku(
                target.accountId,
                mlItemId,
                effectiveSku,
                sourceListingStock,
              );
              // #region agent log
              fetch("http://localhost:7506/ingest/31930d86-3d78-4b8d-95ba-dad177d0b112", {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "755d80" },
                body: JSON.stringify({
                  sessionId: "755d80",
                  runId: "pre-fix",
                  hypothesisId: "C",
                  location: "order-mandate-stock.ts:propagateStockBySku",
                  message: "full local stock write",
                  data: {
                    mlItemId,
                    sku: effectiveSku,
                    sourceListingStock,
                    status: local.status,
                    reason: local.status === "skipped" ? local.reason : null,
                  },
                  timestamp: Date.now(),
                }),
              }).catch(() => {});
              // #endregion
              if (local.status !== "updated") {
                throw new Error(local.reason);
              }
              await db
                .update(productsTable)
                .set({
                  variationsJson: patchVariationJsonQuantity(
                    target.variationsJson,
                    effectiveSku,
                    sourceListingStock,
                  ),
                  updatedAt: new Date(),
                })
                .where(eq(productsTable.id, target.id));
              return;
            }

            const channel = await putMlItemStockForSellerSku(
              target.accountId,
              mlItemId,
              effectiveSku,
              sourceListingStock,
            );
            let persistedQuantity = sourceListingStock;
            let itemAvailableQuantity: number | null = null;
            let hasUserProduct = channel === "user_product";
            let variationCount = 0;
            if (channel === "item") {
              const after = await ml.get<MlItem>(
                target.accountId,
                `/items/${encodeURIComponent(mlItemId)}`,
              );
              itemAvailableQuantity = after.available_quantity;
              hasUserProduct = !!after.user_product_id;
              variationCount = after.variations?.length ?? 0;
              persistedQuantity =
                variationCount > 0 ? sourceListingStock : after.available_quantity;
            }
            // #region agent log
            fetch("http://localhost:7506/ingest/31930d86-3d78-4b8d-95ba-dad177d0b112", {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "755d80" },
              body: JSON.stringify({
                sessionId: "755d80",
                runId: "post-fix",
                hypothesisId: "B",
                location: "order-mandate-stock.ts:propagateStockBySku",
                message: "non-full item stock write",
                data: {
                  mlItemId,
                  sku: effectiveSku,
                  sourceListingStock,
                  channel,
                  persistedQuantity,
                  itemAvailableQuantity,
                  hasUserProduct,
                  variationCount,
                },
                timestamp: Date.now(),
              }),
            }).catch(() => {});
            // #endregion
            await db
              .update(productsTable)
              .set({
                availableQuantity: persistedQuantity,
                variationsJson: patchVariationJsonQuantity(
                  target.variationsJson,
                  effectiveSku,
                  sourceListingStock,
                ),
                updatedAt: new Date(),
              })
              .where(eq(productsTable.id, target.id));
          },
          logCtx,
        );
        logger.info(
          {
            mlItemId,
            accountId: target.accountId,
            sku: effectiveSku,
            sourceListingStock,
            fullLocal: target.isFull,
          },
          "Stock propagation: sibling listing aligned to source listing stock",
        );
        synced++;
        results.push({
          productId: target.id,
          mlItemId: listingCode,
          storeName,
          quantity: sourceListingStock,
          success: true,
          reason: null,
        });
      } catch (err) {
        noteLocalError({
          area: "estoque",
          route: "stock-propagation",
          accountId: target.accountId,
          resourceId: listingCode,
          error: err,
        });
        logger.warn(
          { err, ...logCtx },
          "Stock propagation: failed to update sibling listing after retries",
        );
        skipped++;
        results.push({
          productId: target.id,
          mlItemId: listingCode,
          storeName,
          quantity: sourceListingStock,
          success: false,
          reason: (err as Error).message,
        });
      }
    },
  );

  return { synced, skipped, results };
}

type OrderLineStockStatus = "synced" | "failed" | "unresolved";

async function resolveOrderLineWithRetry(
  sellingAccountId: string,
  mlItemId: string,
  orderLineItem: MlOrder["order_items"][number]["item"],
  dbSku: string | null,
) {
  try {
    return await resolveStockPropagationSource(sellingAccountId, mlItemId, orderLineItem, dbSku);
  } catch (err) {
    logger.warn({ err, mlItemId }, "Stock propagation: resolve SKU/stock; retrying");
    await sleepMs(400);
    return resolveStockPropagationSource(sellingAccountId, mlItemId, orderLineItem, dbSku);
  }
}

/**
 * Define o saldo compartilhado do SKU e empurra para todos os anúncios.
 * Só grava o mandatário quando nenhum anúncio falha, para um retry repetir o mesmo número.
 */
export async function setSkuStockEverywhere(params: {
  userId: string;
  sku: string;
  quantity: number;
  source: RecordSkuInventoryMovementParams["source"];
  operation: RecordSkuInventoryMovementParams["operation"];
  actorUserId?: string | null;
  relatedProductId?: string | null;
}): Promise<PropagateStockResult> {
  const sku = params.sku.trim();
  const quantity = Math.max(0, Math.floor(params.quantity));
  return withSkuStockLock(params.userId, sku, async () => {
    const before = (await lookupGovernedSkuQuantity(params.userId, sku)) ?? quantity;
    const result = await propagateStockBySku({
      userId: params.userId,
      effectiveSku: sku,
      sourceListingStock: quantity,
    });
    const movementId = await recordSkuInventoryMovement({
      userId: params.userId,
      sku,
      source: params.source,
      operation: params.operation,
      quantityBefore: before,
      quantityAfter: quantity,
      actorUserId: params.actorUserId,
      relatedProductId: params.relatedProductId,
      recordEvenIfUnchanged: true,
    });
    if (movementId) await replaceMovementListings(movementId, result.results);
    if (result.skipped === 0 && result.synced > 0) {
      await upsertSkuMandateQuantity(params.userId, sku, quantity);
    }
    // #region agent log
    fetch("http://localhost:7506/ingest/31930d86-3d78-4b8d-95ba-dad177d0b112",{method:"POST",headers:{"Content-Type":"application/json","X-Debug-Session-Id":"755d80"},body:JSON.stringify({sessionId:"755d80",runId:"pre-fix",hypothesisId:"P",location:"order-mandate-stock.ts:setSkuStockEverywhere",message:"manual or product stock push finished",data:{sku,quantity,synced:result.synced,skipped:result.skipped,mandateSaved:result.skipped===0&&result.synced>0},timestamp:Date.now()})}).catch(()=>{});
    // #endregion
    return result;
  });
}

/**
 * Fluxo: GET /orders (já feito antes), política de logística pelo GET /shipments (só descarta Fulfillment
 * e shipment sem tipo). Lê o saldo da variação vendida — em anúncio Full, só o depósito local —
 * e propaga esse número para os anúncios do mesmo SKU em todas as contas, inclusive o estoque local
 * de Full+Flex. O centro Full não é alterado.
 *
 * `sku_mandate_inventory` acompanha o saldo propagado. A flag do pedido só é marcada quando
 * todos os anúncios foram atualizados, para uma falha parcial ser tentada de novo sem descontar duas vezes.
 */
export async function applyMandateStockFromWebhookOrder(sellingAccountId: string, order: MlOrder): Promise<void> {
  const db = getDb();
  const mlOrderBig = BigInt(order.id);

  const [row] = await db
    .select({
      mandateSaleApplied: ordersTable.mandateSaleApplied,
      mandateCancelApplied: ordersTable.mandateCancelApplied,
    })
    .from(ordersTable)
    .where(and(eq(ordersTable.accountId, sellingAccountId), eq(ordersTable.mlOrderId, mlOrderBig)))
    .limit(1);

  const mandateSaleApplied = row?.mandateSaleApplied ?? false;
  const mandateCancelApplied = row?.mandateCancelApplied ?? false;

  let transition = resolveMandateStockAction(order.status, mandateSaleApplied, mandateCancelApplied);
  const maybeCancelRecovery =
    transition === "none" && order.status === "cancelled" && !mandateCancelApplied;
  if (transition === "none" && !maybeCancelRecovery) return;

  const logisticOk = await logisticAllowsMandateForOrder(sellingAccountId, order);
  if (!logisticOk) {
    // #region agent log
    fetch("http://localhost:7506/ingest/31930d86-3d78-4b8d-95ba-dad177d0b112", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "755d80" },
      body: JSON.stringify({
        sessionId: "755d80",
        runId: "pre-fix",
        hypothesisId: "D",
        location: "order-mandate-stock.ts:applyMandateStockFromWebhookOrder",
        message: "sale skipped by logistics",
        data: {
          mlOrderId: String(order.id),
          status: order.status,
          hasShippingId: order.shipping?.id != null,
          itemIds: order.order_items.map((line) => line.item.id),
        },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    // #endregion
    logger.info(
      { mlOrderId: order.id, accountId: sellingAccountId },
      "Stock propagation: logistics not eligible — skip",
    );
    return;
  }

  const [sellingAccount] = await db
    .select({ userId: accountsTable.userId })
    .from(accountsTable)
    .where(eq(accountsTable.id, sellingAccountId))
    .limit(1);
  if (!sellingAccount) return;
  const { userId } = sellingAccount;

  if (transition === "none") {
    const recorded = await orderHasSaleMovement(userId, String(order.id));
    if (!recorded) return;
    transition = "increment_cancel";
  }

  let allLinesSynced = true;
  let anyLineSynced = false;

  for (const oi of order.order_items) {
    const mlItemId = oi.item.id;

    const [soldProduct] = await db
      .select({
        id: productsTable.id,
        sku: productsTable.sku,
        isFull: productsTable.isFull,
        isFlex: productsTable.isFlex,
        logisticType: productsTable.logisticType,
        mlItemId: productsTable.mlItemId,
      })
      .from(productsTable)
      .where(and(eq(productsTable.accountId, sellingAccountId), eq(productsTable.mlItemId, mlItemId)))
      .limit(1);

    if (!soldProduct) {
      logger.warn(
        { mlItemId, accountId: sellingAccountId, mlOrderId: order.id },
        "Stock propagation: no local product row for order line — skip line",
      );
      allLinesSynced = false;
      continue;
    }

    let status: OrderLineStockStatus;
    try {
      status = await propagateSoldLineStock({
        userId,
        sellingAccountId,
        orderId: String(order.id),
        mlItemId,
        orderLineItem: oi.item,
        quantity: oi.quantity,
        soldProduct,
        transition,
      });
    } catch (err) {
      noteLocalError({
        area: "estoque",
        route: "stock-propagation",
        accountId: sellingAccountId,
        resourceId: mlItemId,
        error: err,
      });
      logger.warn({ err, mlItemId, mlOrderId: order.id }, "Stock propagation: order line failed");
      status = "failed";
    }

    if (status === "synced") anyLineSynced = true;
    else allLinesSynced = false;
  }

  if (!anyLineSynced || !allLinesSynced) return;

  if (transition === "decrement_sale") {
    await db
      .update(ordersTable)
      .set({ mandateSaleApplied: true })
      .where(and(eq(ordersTable.accountId, sellingAccountId), eq(ordersTable.mlOrderId, mlOrderBig)));
  } else if (transition === "increment_cancel") {
    await db
      .update(ordersTable)
      .set({ mandateSaleApplied: true, mandateCancelApplied: true })
      .where(and(eq(ordersTable.accountId, sellingAccountId), eq(ordersTable.mlOrderId, mlOrderBig)));
  }
}

async function propagateSoldLineStock(params: {
  userId: string;
  sellingAccountId: string;
  orderId: string;
  mlItemId: string;
  orderLineItem: MlOrder["order_items"][number]["item"];
  quantity: number;
  soldProduct: {
    id: string;
    sku: string | null;
    isFull: boolean;
    isFlex: boolean | null;
    logisticType: string | null;
    mlItemId: string | null;
  };
  transition: Exclude<MandateStockTransition, "none">;
}): Promise<OrderLineStockStatus> {
  const { userId, sellingAccountId, orderId, mlItemId, orderLineItem, soldProduct, transition } = params;

  let resolved: Awaited<ReturnType<typeof resolveStockPropagationSource>>;
  try {
    resolved = await resolveOrderLineWithRetry(sellingAccountId, mlItemId, orderLineItem, soldProduct.sku);
  } catch (err) {
    noteLocalError({
      area: "estoque",
      route: "stock-propagation",
      accountId: sellingAccountId,
      resourceId: mlItemId,
      error: err,
    });
    logger.warn({ err, mlItemId }, "Stock propagation: failed to fetch post-sale stock from ML");
    return "unresolved";
  }
  if (!resolved) {
    logger.warn(
      { mlItemId, accountId: sellingAccountId, dbSku: soldProduct.sku },
      "Stock propagation: could not resolve seller SKU / quantity for order line",
    );
    return "unresolved";
  }

  const { effectiveSku, mlItem: originMlItem } = resolved;
  const movementSource = transition === "decrement_sale" ? "sale" : "cancel";

  return withSkuStockLock(userId, effectiveSku, async () => {
    const db = getDb();
    const prior = await findSkuMovementForOrder({
      userId,
      sku: effectiveSku,
      relatedOrderId: orderId,
      source: movementSource,
    });

    let target: number;
    let quantityBefore: number;
    let movementId: string | null = prior?.id ?? null;
    if (prior) {
      target = prior.quantityAfter;
      quantityBefore = prior.quantityBefore;
    } else {
      let live: number | null;
      if (soldProduct.isFull) {
        if (!soldProduct.mlItemId) return "unresolved";
        live = await readMlFullLocalStockQuantity(sellingAccountId, soldProduct.mlItemId, effectiveSku);
        if (live == null) {
          logger.warn(
            { mlItemId, sku: effectiveSku, mlOrderId: orderId },
            "Stock propagation: refusing to copy Full warehouse available_quantity",
          );
          return "unresolved";
        }
      } else {
        const fresh = await resolveOrderLineWithRetry(
          sellingAccountId,
          mlItemId,
          orderLineItem,
          effectiveSku,
        );
        if (!fresh) return "unresolved";
        live = fresh.newStock;
      }

      const mandateQty = await getSkuMandateQuantity(userId, effectiveSku);
      const qtyLine = Math.max(0, Math.floor(Number(params.quantity) || 0));
      if (transition === "decrement_sale") {
        if (mandateQty != null && qtyLine > 0) {
          target = Math.min(Math.max(0, mandateQty - qtyLine), live);
          quantityBefore = mandateQty;
        } else {
          target = live;
          quantityBefore = live + qtyLine;
        }
      } else if (mandateQty != null && qtyLine > 0) {
        target = mandateQty + qtyLine;
        quantityBefore = mandateQty;
      } else {
        target = live;
        quantityBefore = Math.max(0, live - qtyLine);
      }

      movementId = await recordSkuInventoryMovement({
        userId,
        sku: effectiveSku,
        source: movementSource,
        operation: transition === "decrement_sale" ? "decrement" : "increment",
        quantityBefore,
        quantityAfter: target,
        relatedOrderId: orderId,
        relatedProductId: soldProduct.id,
        recordEvenIfUnchanged: true,
        throwOnError: true,
      });
    }

    await upsertSkuMandateQuantity(userId, effectiveSku, target);

    const { sku: refreshedSku, variationsJson } = await buildMlItemProductRowSnapshot(
      sellingAccountId,
      originMlItem,
    );
    await db
      .update(productsTable)
      .set({
        soldQuantity: originMlItem.sold_quantity,
        ...(soldProduct.isFull ? {} : { sku: refreshedSku }),
        variationsJson: patchVariationJsonQuantity(variationsJson, effectiveSku, target),
        lastSyncedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(productsTable.id, soldProduct.id));

    logger.info(
      {
        sku: effectiveSku,
        mlItemId,
        target,
        transition,
        qtySoldLine: params.quantity,
        fullLocal: productHasFullLocalStock(soldProduct),
      },
      "Stock propagation: pushing shared SKU quantity to every account",
    );

    const propagated = await propagateStockBySku({
      userId,
      effectiveSku,
      sourceListingStock: target,
    });
    if (movementId) await replaceMovementListings(movementId, propagated.results);
    // #region agent log
    fetch("http://localhost:7506/ingest/31930d86-3d78-4b8d-95ba-dad177d0b112",{method:"POST",headers:{"Content-Type":"application/json","X-Debug-Session-Id":"755d80"},body:JSON.stringify({sessionId:"755d80",runId:"pre-fix",hypothesisId:"M",location:"order-mandate-stock.ts:propagateSoldLineStock",message:"sale or cancel mirrored after mandate write",data:{sku:effectiveSku,target,synced:propagated.synced,skipped:propagated.skipped,mandateWrittenBeforeResult:true,failedListings:propagated.results.filter((row)=>!row.success).length},timestamp:Date.now()})}).catch(()=>{});
    // #endregion
    if (propagated.skipped > 0 || propagated.synced === 0) return "failed";
    return "synced";
  });
}
