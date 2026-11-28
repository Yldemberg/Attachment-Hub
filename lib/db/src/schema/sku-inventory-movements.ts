import { pgTable, text, timestamp, uuid, integer, boolean, index } from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { profilesTable } from "./profiles";
import { productsTable } from "./products";

export const SKU_INVENTORY_MOVEMENT_SOURCES = ["manual", "product", "sale", "cancel", "sync"] as const;
export type SkuInventoryMovementSource = (typeof SKU_INVENTORY_MOVEMENT_SOURCES)[number];

export const SKU_INVENTORY_MOVEMENT_OPERATIONS = [
  "add",
  "subtract",
  "set",
  "decrement",
  "increment",
  "sync",
] as const;
export type SkuInventoryMovementOperation = (typeof SKU_INVENTORY_MOVEMENT_OPERATIONS)[number];

/**
 * Livro de movimentações de estoque por SKU (append-only).
 * Uma linha por evento. O resultado de cada anúncio fica em sku_inventory_movement_listings.
 */
export const skuInventoryMovementsTable = pgTable(
  "sku_inventory_movements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profilesTable.id, { onDelete: "cascade" }),
    sku: text("sku").notNull(),
    source: text("source").notNull(),
    operation: text("operation").notNull(),
    quantityBefore: integer("quantity_before").notNull(),
    quantityDelta: integer("quantity_delta").notNull(),
    quantityAfter: integer("quantity_after").notNull(),
    actorUserId: uuid("actor_user_id").references(() => profilesTable.id, { onDelete: "set null" }),
    relatedOrderId: text("related_order_id"),
    relatedProductId: uuid("related_product_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("sku_inventory_movements_user_sku_created_idx").on(t.userId, t.sku, t.createdAt),
    index("sku_inventory_movements_user_created_idx").on(t.userId, t.createdAt),
  ],
);

export const insertSkuInventoryMovementSchema = createInsertSchema(skuInventoryMovementsTable).omit({
  id: true,
  createdAt: true,
});
export const selectSkuInventoryMovementSchema = createSelectSchema(skuInventoryMovementsTable);

export type InsertSkuInventoryMovement = z.infer<typeof insertSkuInventoryMovementSchema>;
export type SkuInventoryMovement = typeof skuInventoryMovementsTable.$inferSelect;

/** Um anúncio atingido pelo espelhamento da movimentação. A loja fica copiada na hora. */
export const skuInventoryMovementListingsTable = pgTable(
  "sku_inventory_movement_listings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    movementId: uuid("movement_id")
      .notNull()
      .references(() => skuInventoryMovementsTable.id, { onDelete: "cascade" }),
    storeName: text("store_name"),
    mlItemId: text("ml_item_id"),
    productId: uuid("product_id").references(() => productsTable.id, { onDelete: "set null" }),
    quantity: integer("quantity").notNull(),
    success: boolean("success").notNull(),
    reason: text("reason"),
  },
  (t) => [index("sku_inventory_movement_listings_movement_idx").on(t.movementId)],
);

export const insertSkuInventoryMovementListingSchema = createInsertSchema(
  skuInventoryMovementListingsTable,
).omit({
  id: true,
});
export const selectSkuInventoryMovementListingSchema = createSelectSchema(
  skuInventoryMovementListingsTable,
);

export type InsertSkuInventoryMovementListing = z.infer<typeof insertSkuInventoryMovementListingSchema>;
export type SkuInventoryMovementListing = typeof skuInventoryMovementListingsTable.$inferSelect;
