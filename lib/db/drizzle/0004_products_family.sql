ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "family_id" text;
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "family_name" text;
CREATE INDEX IF NOT EXISTS "products_account_family_idx" ON "products" ("account_id", "family_id");
