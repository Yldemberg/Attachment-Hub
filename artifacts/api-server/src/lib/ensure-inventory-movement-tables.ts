import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { logger } from "./logger";

const MOVEMENTS_TABLE = `
CREATE TABLE IF NOT EXISTS public.sku_inventory_movements (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sku                  TEXT NOT NULL,
  source               TEXT NOT NULL,
  operation            TEXT NOT NULL,
  quantity_before      INTEGER NOT NULL,
  quantity_delta       INTEGER NOT NULL,
  quantity_after       INTEGER NOT NULL,
  actor_user_id        UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  related_order_id     TEXT,
  related_product_id   UUID,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`;

const MOVEMENTS_INDEXES = [
  `CREATE INDEX IF NOT EXISTS sku_inventory_movements_user_sku_created_idx
     ON public.sku_inventory_movements (user_id, sku, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS sku_inventory_movements_user_created_idx
     ON public.sku_inventory_movements (user_id, created_at DESC)`,
];

const LISTINGS_TABLE = `
CREATE TABLE IF NOT EXISTS public.sku_inventory_movement_listings (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  movement_id  UUID NOT NULL REFERENCES public.sku_inventory_movements(id) ON DELETE CASCADE,
  store_name   TEXT,
  ml_item_id   TEXT,
  product_id   UUID REFERENCES public.products(id) ON DELETE SET NULL,
  quantity     INTEGER NOT NULL,
  success      BOOLEAN NOT NULL,
  reason       TEXT
)`;

const LISTINGS_INDEX = `
CREATE INDEX IF NOT EXISTS sku_inventory_movement_listings_movement_idx
  ON public.sku_inventory_movement_listings (movement_id)`;

/** Cria o livro de estoque no banco que esta API está usando. */
export async function ensureSkuInventoryMovementTables(): Promise<void> {
  const db = getDb();
  const statements = [MOVEMENTS_TABLE, ...MOVEMENTS_INDEXES, LISTINGS_TABLE, LISTINGS_INDEX];
  for (const statement of statements) {
    await db.execute(sql.raw(statement));
  }
  logger.info("sku inventory movement tables ready");
}
