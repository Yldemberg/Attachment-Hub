import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** Falha real de integração. Sem token, segredo ou senha. */
export const integrationErrorLogTable = pgTable(
  "integration_error_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    /** Rota interna, por exemplo POST /seller-promotions/items/:itemId. */
    route: text("route").notNull(),
    accountId: uuid("account_id"),
    mlNickname: text("ml_nickname"),
    itemId: text("item_id"),
    promotionId: text("promotion_id"),
    promotionType: text("promotion_type"),
    httpStatus: integer("http_status"),
    /** Corpo enviado ao Mercado Livre, já sem campos sensíveis. */
    requestBody: jsonb("request_body"),
    /** Corpo cru devolvido pelo Mercado Livre. */
    responseBody: text("response_body"),
    /** Promoções do anúncio na hora da falha: id, tipo, status, nome e datas. */
    itemPromotions: jsonb("item_promotions"),
  },
  (table) => [
    index("integration_error_log_created_idx").on(table.createdAt),
    index("integration_error_log_item_idx").on(table.itemId, table.createdAt),
  ],
);
