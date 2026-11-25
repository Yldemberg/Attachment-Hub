import { and, eq } from "drizzle-orm";
import { accountsTable, fullStockSnapshotTable } from "@workspace/db/schema";
import { getDb } from "./db";
import { logger } from "./logger";
import {
  ml,
  putMlFullLocalStockForSellerSku,
  putMlItemStockForSellerSku,
  readMlSellerSkuQuantity,
  type MlItem,
} from "./mercadolivre";
import { sellerSkusEqual } from "./product-sku";
import { withSkuStockLock } from "./order-mandate-stock";
import { getSkuMandateQuantity } from "./sku-mandate";

export type FullLocalSaleStatus = "selling" | "refused";

const REASON_MAX = 500;
const STILL_NOT_SELLING =
  "Estoque do depósito gravado, mas o anúncio continua sem venda.";

type MlItemSale = MlItem & {
  sub_status?: string[] | string | null;
};

function clip(message: string): string {
  const text = message.trim();
  if (text.length <= REASON_MAX) return text;
  return text.slice(0, REASON_MAX);
}

function shortMlError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const jsonStart = raw.indexOf("{");
  if (jsonStart >= 0) {
    try {
      const body = JSON.parse(raw.slice(jsonStart)) as {
        message?: unknown;
        cause?: Array<{ message?: string }>;
      };
      const cause = body.cause?.find((c) => c.message)?.message;
      if (typeof cause === "string" && cause.trim()) return clip(cause);
      if (typeof body.message === "string" && body.message.trim()) return clip(body.message);
    } catch {
      /* keep raw */
    }
  }
  return clip(raw);
}

function offersFulfillment(item: MlItem): boolean {
  return (item.shipping?.logistic_type ?? "")
    .split(",")
    .map((part) => part.trim())
    .includes("fulfillment");
}

/** Sem logistic_type fulfillment e sem inventory_id neste SKU. */
function detachedFromFull(item: MlItem, sku: string, inventoryId: string): boolean {
  if (offersFulfillment(item)) return false;
  const needle = inventoryId.trim();
  const variations = item.variations ?? [];
  if (variations.length === 0) return !item.inventory_id?.trim();

  const matched = variations.filter(
    (variation) =>
      (variation.inventory_id ?? "").trim() === needle ||
      sellerSkusEqual(variation.seller_sku ?? variation.seller_custom_field, sku),
  );
  if (matched.length === 0) return !item.inventory_id?.trim();
  return matched.every((variation) => !(variation.inventory_id ?? "").trim());
}

async function loadItem(accountId: string, mlItemId: string): Promise<MlItemSale> {
  return ml.get<MlItemSale>(accountId, `/items/${encodeURIComponent(mlItemId)}`);
}

async function skuIsSelling(accountId: string, mlItemId: string, sku: string, item: MlItem): Promise<boolean> {
  if (item.status !== "active") return false;
  const variations = item.variations ?? [];
  if (variations.length === 0) return item.available_quantity > 0;
  try {
    const qty = await readMlSellerSkuQuantity(accountId, mlItemId, sku);
    return qty > 0;
  } catch (err) {
    logger.warn({ err, accountId, mlItemId, sku }, "Full local sale: SKU quantity unread");
    return false;
  }
}

async function writeLocalSale(params: {
  accountId: string;
  inventoryId: string;
  status: FullLocalSaleStatus | null;
  quantity: number | null;
  reason: string | null;
}): Promise<void> {
  const db = getDb();
  await db
    .update(fullStockSnapshotTable)
    .set({
      localSaleStatus: params.status,
      localSaleQuantity: params.quantity,
      localSaleReason: params.reason ? clip(params.reason) : null,
      localSaleAt: params.status ? new Date() : null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(fullStockSnapshotTable.accountId, params.accountId),
        eq(fullStockSnapshotTable.inventoryId, params.inventoryId),
      ),
    );
}

async function currentLocalSale(
  accountId: string,
  inventoryId: string,
): Promise<{ status: string | null; quantity: number | null } | null> {
  const db = getDb();
  const [row] = await db
    .select({
      status: fullStockSnapshotTable.localSaleStatus,
      quantity: fullStockSnapshotTable.localSaleQuantity,
    })
    .from(fullStockSnapshotTable)
    .where(
      and(
        eq(fullStockSnapshotTable.accountId, accountId),
        eq(fullStockSnapshotTable.inventoryId, inventoryId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Full com disponível 0 e mandatário positivo: grava o depósito e tenta vender só esse saldo.
 * Não altera logistic_type nem o estoque do centro (`meli_facility`).
 * Snapshot já em `selling` com a mesma quantidade não chama o Mercado Livre de novo.
 */
export async function applyFullLocalSaleFallback(params: {
  accountId: string;
  mlItemId: string;
  sku: string;
  inventoryId: string;
}): Promise<void> {
  const { accountId, mlItemId, sku, inventoryId } = params;
  if (!sku.trim() || inventoryId.startsWith("local:")) return;

  const db = getDb();
  const [account] = await db
    .select({ userId: accountsTable.userId })
    .from(accountsTable)
    .where(eq(accountsTable.id, accountId))
    .limit(1);
  if (!account) return;

  const mandate = await getSkuMandateQuantity(account.userId, sku);
  if (mandate == null || mandate <= 0) {
    await writeLocalSale({
      accountId,
      inventoryId,
      status: null,
      quantity: null,
      reason: null,
    });
    return;
  }

  const existing = await currentLocalSale(accountId, inventoryId);
  if (existing?.status === "selling" && existing.quantity === mandate) return;

  await withSkuStockLock(account.userId, sku, async () => {
    const again = await currentLocalSale(accountId, inventoryId);
    if (again?.status === "selling" && again.quantity === mandate) return;

    let writeNote: string | null = null;
    let wroteLocal = false;
    try {
      const local = await putMlFullLocalStockForSellerSku(accountId, mlItemId, sku, mandate);
      if (local.status === "updated") wroteLocal = true;
      else writeNote = local.reason;
    } catch (err) {
      writeNote = shortMlError(err);
      logger.warn({ err, accountId, mlItemId, sku }, "Full local sale: depósito não atualizado");
    }

    let item: MlItemSale | null = null;
    try {
      item = await loadItem(accountId, mlItemId);
    } catch (err) {
      writeNote = writeNote ?? shortMlError(err);
    }

    if (item && detachedFromFull(item, sku, inventoryId)) {
      try {
        await putMlItemStockForSellerSku(accountId, mlItemId, sku, mandate);
        item = await loadItem(accountId, mlItemId);
        if (item.status === "paused") {
          await ml.put(accountId, `/items/${encodeURIComponent(mlItemId)}`, { status: "active" });
          item = await loadItem(accountId, mlItemId);
        }
      } catch (err) {
        writeNote = writeNote ?? shortMlError(err);
        logger.warn({ err, accountId, mlItemId, sku }, "Full local sale: anúncio sem Full não reativado");
        try {
          item = await loadItem(accountId, mlItemId);
        } catch {
          /* keep previous item */
        }
      }
    }

    const selling = item ? await skuIsSelling(accountId, mlItemId, sku, item) : false;
    if (selling) {
      await writeLocalSale({
        accountId,
        inventoryId,
        status: "selling",
        quantity: mandate,
        reason: null,
      });
      return;
    }

    const reason =
      writeNote ??
      (wroteLocal ? STILL_NOT_SELLING : "Anúncio segue sem venda com o Full zerado.");
    await writeLocalSale({
      accountId,
      inventoryId,
      status: "refused",
      quantity: mandate,
      reason,
    });
  });
}
