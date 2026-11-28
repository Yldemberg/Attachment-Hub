-- Resultado do espelhamento de estoque por anúncio, ligado à movimentação do SKU.
-- Aplicar no PostgreSQL após 020_sku_inventory_movements.sql.

CREATE TABLE IF NOT EXISTS public.sku_inventory_movement_listings (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  movement_id  UUID NOT NULL REFERENCES public.sku_inventory_movements(id) ON DELETE CASCADE,
  store_name   TEXT,
  ml_item_id   TEXT,
  product_id   UUID REFERENCES public.products(id) ON DELETE SET NULL,
  quantity     INTEGER NOT NULL,
  success      BOOLEAN NOT NULL,
  reason       TEXT
);

CREATE INDEX IF NOT EXISTS sku_inventory_movement_listings_movement_idx
  ON public.sku_inventory_movement_listings (movement_id);

COMMENT ON TABLE public.sku_inventory_movement_listings IS
  'Anúncios que receberam (ou falharam) o espelhamento de uma movimentação de estoque';
