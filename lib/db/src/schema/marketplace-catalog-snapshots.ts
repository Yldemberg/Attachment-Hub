import { date, integer, pgTable, primaryKey, timestamp, uuid } from "drizzle-orm/pg-core";
import { accountsTable } from "./accounts";

export const marketplaceCatalogSnapshotsTable = pgTable(
  "marketplace_catalog_snapshots",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => accountsTable.id, { onDelete: "cascade" }),
    snapshotDate: date("snapshot_date", { mode: "string" }).notNull(),
    activeListings: integer("active_listings").notNull().default(0),
    pausedListings: integer("paused_listings").notNull().default(0),
    fullListings: integer("full_listings").notNull().default(0),
    flexListings: integer("flex_listings").notNull().default(0),
    totalListings: integer("total_listings").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.snapshotDate] })],
);

export type MarketplaceCatalogSnapshot = typeof marketplaceCatalogSnapshotsTable.$inferSelect;
