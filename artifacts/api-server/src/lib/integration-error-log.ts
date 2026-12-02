import { eq, sql } from "drizzle-orm";
import { accountsTable, ihubErrorLogTable, integrationErrorLogTable } from "@workspace/db/schema";
import { getDb } from "./db";
import { logger } from "./logger";
import {
  isMarketplaceApiError,
  parseMlError,
  redactSensitive,
  type IhubErrorArea,
} from "./integration-error-log-pure";

export {
  areaFromCall,
  isMarketplaceApiError,
  parseMlError,
  redactSensitive,
  resourceIdFromPath,
  snapshotItemPromotions,
} from "./integration-error-log-pure";
export type { IhubErrorArea, ItemPromotionSnapshot } from "./integration-error-log-pure";

const ERROR_LOG_TABLE = `
CREATE TABLE IF NOT EXISTS public.integration_error_log (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  route           TEXT NOT NULL,
  account_id      UUID,
  ml_nickname     TEXT,
  item_id         TEXT,
  promotion_id    TEXT,
  promotion_type  TEXT,
  http_status     INTEGER,
  request_body    JSONB,
  response_body   TEXT,
  item_promotions JSONB
)`;

const ERROR_LOG_INDEXES = [
  `CREATE INDEX IF NOT EXISTS integration_error_log_created_idx
     ON public.integration_error_log (created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS integration_error_log_item_idx
     ON public.integration_error_log (item_id, created_at DESC)`,
];

const IHUB_ERROR_LOG_TABLE = `
CREATE TABLE IF NOT EXISTS public.ihub_error_log (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  area           TEXT NOT NULL,
  route          TEXT NOT NULL,
  account_id     UUID,
  ml_nickname    TEXT,
  resource_id    TEXT,
  http_status    INTEGER,
  request_body   JSONB,
  response_body  TEXT
)`;

const IHUB_ERROR_LOG_INDEXES = [
  `CREATE INDEX IF NOT EXISTS ihub_error_log_created_idx
     ON public.ihub_error_log (created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS ihub_error_log_area_idx
     ON public.ihub_error_log (area, created_at DESC)`,
];

const ACCOUNT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function ensureIntegrationErrorLogTable(): Promise<void> {
  const db = getDb();
  for (const statement of [
    ERROR_LOG_TABLE,
    ...ERROR_LOG_INDEXES,
    IHUB_ERROR_LOG_TABLE,
    ...IHUB_ERROR_LOG_INDEXES,
  ]) {
    await db.execute(sql.raw(statement));
  }
  logger.info("integration error log tables ready");
}

export type IntegrationErrorInput = {
  route: string;
  accountId: string;
  itemId?: string | null;
  promotionId?: string | null;
  promotionType?: string | null;
  requestBody?: unknown;
  error: unknown;
  itemPromotions?: unknown;
};

/** Grava a falha e não interrompe a resposta ao vendedor se o banco recusar a linha. */
export async function recordIntegrationError(input: IntegrationErrorInput): Promise<void> {
  try {
    const db = getDb();
    const parsed = parseMlError(input.error);
    const [account] = await db
      .select({ mlNickname: accountsTable.mlNickname })
      .from(accountsTable)
      .where(eq(accountsTable.id, input.accountId))
      .limit(1);

    await db.insert(integrationErrorLogTable).values({
      route: input.route,
      accountId: input.accountId,
      mlNickname: account?.mlNickname ?? null,
      itemId: input.itemId ?? null,
      promotionId: input.promotionId ?? null,
      promotionType: input.promotionType ?? null,
      httpStatus: parsed.httpStatus,
      requestBody: redactSensitive(input.requestBody ?? null),
      responseBody: String(redactSensitive(parsed.responseBody) ?? ""),
      itemPromotions: redactSensitive(input.itemPromotions ?? null),
    });
  } catch (err) {
    logger.warn({ err }, "falha ao gravar integration_error_log");
  }
}

export type IhubErrorInput = {
  area: IhubErrorArea;
  route: string;
  accountId?: string | null;
  resourceId?: string | null;
  requestBody?: unknown;
  error: unknown;
};

/** Grava estoque, pergunta, pedido e as outras funções. Não propaga falha de insert. */
export async function recordIhubError(input: IhubErrorInput): Promise<void> {
  try {
    const db = getDb();
    const parsed = parseMlError(input.error);
    const accountId =
      input.accountId && ACCOUNT_UUID.test(input.accountId) ? input.accountId : null;
    let mlNickname: string | null = null;
    if (accountId) {
      const [account] = await db
        .select({ mlNickname: accountsTable.mlNickname })
        .from(accountsTable)
        .where(eq(accountsTable.id, accountId))
        .limit(1);
      mlNickname = account?.mlNickname ?? null;
    }
    const response = String(redactSensitive(parsed.responseBody) ?? "");
    await db.insert(ihubErrorLogTable).values({
      area: input.area,
      route: input.route,
      accountId,
      mlNickname,
      resourceId: input.resourceId ?? null,
      httpStatus: parsed.httpStatus,
      requestBody: redactSensitive(input.requestBody ?? null),
      responseBody: response.slice(0, 8000),
    });
  } catch (err) {
    logger.warn({ err }, "falha ao gravar ihub_error_log");
  }
}

/** Erro local da rota. A falha do Mercado Livre ou da Amazon já foi gravada no cliente HTTP. */
export function noteLocalError(input: IhubErrorInput): void {
  if (isMarketplaceApiError(input.error)) return;
  void recordIhubError(input);
}

function rowsOf(result: unknown): Record<string, unknown>[] {
  if (result && typeof result === "object" && "rows" in result && Array.isArray(result.rows)) {
    return result.rows as Record<string, unknown>[];
  }
  return [];
}

/** Últimas falhas gravadas no banco deste processo. Sem token. */
export async function listRecentErrorLogs(limit = 20): Promise<{
  integrationErrorLog: Record<string, unknown>[];
  ihubErrorLog: Record<string, unknown>[];
}> {
  const db = getDb();
  const cap = Math.min(Math.max(limit, 1), 50);
  const integrationErrorLog = await readLogRows(async () => {
    const result = await db.execute(sql`
      SELECT created_at, route, ml_nickname, item_id, promotion_id, promotion_type,
             http_status, request_body, left(response_body, 4000) AS response_body,
             item_promotions
      FROM integration_error_log
      ORDER BY created_at DESC
      LIMIT ${cap}
    `);
    return rowsOf(result);
  });
  const ihubErrorLog = await readLogRows(async () => {
    const result = await db.execute(sql`
      SELECT created_at, area, route, ml_nickname, resource_id, http_status,
             request_body, left(response_body, 4000) AS response_body
      FROM ihub_error_log
      ORDER BY created_at DESC
      LIMIT ${cap}
    `);
    return rowsOf(result);
  });
  return { integrationErrorLog, ihubErrorLog };
}

async function readLogRows(
  read: () => Promise<Record<string, unknown>[]>,
): Promise<Record<string, unknown>[]> {
  try {
    return await read();
  } catch (err) {
    logger.warn({ err }, "falha ao ler log de erros");
    return [];
  }
}
