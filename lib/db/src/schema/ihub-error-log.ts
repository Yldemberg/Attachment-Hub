import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** Falha de estoque, pergunta, pedido ou outra função. Sem token. */
export const ihubErrorLogTable = pgTable(
  "ihub_error_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    /** estoque, pergunta, pedido, anuncio, full, promocao, conta ou outro. */
    area: text("area").notNull(),
    route: text("route").notNull(),
    accountId: uuid("account_id"),
    mlNickname: text("ml_nickname"),
    resourceId: text("resource_id"),
    httpStatus: integer("http_status"),
    requestBody: jsonb("request_body"),
    responseBody: text("response_body"),
  },
  (table) => [
    index("ihub_error_log_created_idx").on(table.createdAt),
    index("ihub_error_log_area_idx").on(table.area, table.createdAt),
  ],
);
