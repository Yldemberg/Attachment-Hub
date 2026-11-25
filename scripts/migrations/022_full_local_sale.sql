-- Quando o Full zera, o sync tenta vender só o depósito e guarda o resultado.

ALTER TABLE full_stock_snapshot
  ADD COLUMN IF NOT EXISTS local_sale_status TEXT,
  ADD COLUMN IF NOT EXISTS local_sale_quantity INTEGER,
  ADD COLUMN IF NOT EXISTS local_sale_reason TEXT,
  ADD COLUMN IF NOT EXISTS local_sale_at TIMESTAMPTZ;

ALTER TABLE full_stock_snapshot
  DROP CONSTRAINT IF EXISTS full_stock_snapshot_local_sale_status_check;

ALTER TABLE full_stock_snapshot
  ADD CONSTRAINT full_stock_snapshot_local_sale_status_check
  CHECK (local_sale_status IS NULL OR local_sale_status IN ('selling', 'refused'));
