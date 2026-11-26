import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { mlDiagnosticoCriticoTable } from "@workspace/db/schema";
import { diagnosticoPoolConfig } from "./diagnostico-connection";

const { Pool } = pg;

const TABLE = "ml_diagnostico_critico";

const COLUMNS: Array<{ name: string; type: string }> = [
  { name: "item_id", type: "text" },
  { name: "nome_loja", type: "text" },
  { name: "titulo", type: "text" },
  { name: "problemas", type: "jsonb" },
  { name: "permalink", type: "text" },
  { name: "status_ml", type: "text" },
  { name: "tipo_envio", type: "text" },
  { name: "faltas_relevancia", type: "text" },
  { name: "dias_sem_venda", type: "text" },
  { name: "updated_at", type: "timestamptz" },
];

type DiagnosticoDb = ReturnType<typeof drizzle<{ mlDiagnosticoCriticoTable: typeof mlDiagnosticoCriticoTable }>>;

let pool: pg.Pool | null = null;
let diagnosticoDb: DiagnosticoDb | null = null;
let schemaReady: Promise<void> | null = null;

export function getDiagnosticoDb(): DiagnosticoDb {
  if (!diagnosticoDb) {
    throw new Error("Diagnostico database is not ready. Call ensureDiagnosticoSchema() first.");
  }
  return diagnosticoDb;
}

export function ensureDiagnosticoSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = applyDiagnosticoSchema().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

export async function closeDiagnosticoDb() {
  schemaReady = null;
  diagnosticoDb = null;
  const current = pool;
  pool = null;
  if (current) await current.end();
}

/**
 * Supavisor answers with `(ENOTFOUND) tenant/user … not found` when the project
 * ref in ML_DIAGNOSTICO_DATABASE_URL does not exist. A deleted project also has
 * no DNS for db.<ref>.supabase.co. Those failures are not a missing table.
 */
export function isDedicatedDiagnosticoUnreachable(err: unknown): boolean {
  const text = errorText(err);
  return (
    /tenant\/user/i.test(text) ||
    /\bENOTFOUND\b/.test(text) ||
    /\bECONNREFUSED\b/.test(text) ||
    /\bETIMEDOUT\b/.test(text) ||
    /getaddrinfo/i.test(text) ||
    /Connection terminated unexpectedly/i.test(text)
  );
}

function errorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = err.cause instanceof Error ? err.cause.message.trim() : "";
  return cause ? `${err.message}\n${cause}` : err.message;
}

async function openPool(connectionString: string): Promise<pg.Pool> {
  const next = new Pool(diagnosticoPoolConfig(connectionString));
  try {
    await next.query("select 1");
    return next;
  } catch (err) {
    await next.end().catch(() => undefined);
    throw err;
  }
}

async function choosePool(): Promise<pg.Pool> {
  const dedicated = process.env.ML_DIAGNOSTICO_DATABASE_URL?.trim();
  const primary = process.env.DATABASE_URL?.trim();

  if (dedicated && dedicated !== primary) {
    try {
      return await openPool(dedicated);
    } catch (err) {
      if (!primary || !isDedicatedDiagnosticoUnreachable(err)) throw err;
      console.warn(
        "ml_diagnostico_critico: dedicated database unreachable (%s). Using DATABASE_URL.",
        errorText(err).split("\n")[0]?.slice(0, 180),
      );
    }
  }

  const url = primary || dedicated;
  if (!url) {
    throw new Error(
      "ML_DIAGNOSTICO_DATABASE_URL must be set to the Supabase connection string for ml_diagnostico_critico.",
    );
  }
  return openPool(url);
}

async function getDiagnosticoResources(): Promise<{ db: DiagnosticoDb; pool: pg.Pool }> {
  if (!diagnosticoDb || !pool) {
    pool = await choosePool();
    diagnosticoDb = drizzle(pool, { schema: { mlDiagnosticoCriticoTable } });
  }
  return { db: diagnosticoDb, pool };
}

async function applyDiagnosticoSchema(): Promise<void> {
  const { pool: dbPool } = await getDiagnosticoResources();
  const existing = await dbPool.query<{ column_name: string }>(
    `select column_name
     from information_schema.columns
     where table_schema = 'public' and table_name = $1`,
    [TABLE],
  );
  const rows = existing.rows as Array<{ column_name: string }>;
  const present = new Set(rows.map((row) => row.column_name));

  if (present.size === 0) {
    const columnSql = COLUMNS.map((column, index) => {
      const definition = `${column.name} ${column.type}`;
      return index === 0 ? `${definition} primary key` : definition;
    }).join(", ");
    await dbPool.query(`create table if not exists ${TABLE} (${columnSql})`);
    return;
  }

  for (const column of COLUMNS) {
    if (present.has(column.name)) continue;
    await dbPool.query(`alter table ${TABLE} add column if not exists ${column.name} ${column.type}`);
  }
}
