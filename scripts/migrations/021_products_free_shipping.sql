-- shipping.free_shipping from ML GET /items. Null until the next catalog sync.
ALTER TABLE products ADD COLUMN IF NOT EXISTS free_shipping BOOLEAN;
