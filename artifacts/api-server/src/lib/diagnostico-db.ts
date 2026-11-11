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

let pool: pg.Pool | null = null;
let diagnosticoDb: ReturnType<typeof drizzle<{ mlDiagnosticoCriticoTable: typeof mlDiagnosticoCriticoTable }>> | null = null;
let schemaReady: Promise<void> | null = null;

export function getDiagnosticoDb() {
  return getDiagnosticoResources().db;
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
  if (pool) {
    await pool.end();
    pool = null;
    diagnosticoDb = null;
  }
}

function getDiagnosticoResources() {
  if (!diagnosticoDb || !pool) {
    const url = process.env.ML_DIAGNOSTICO_DATABASE_URL;
    if (!url) {
      throw new Error(
        "ML_DIAGNOSTICO_DATABASE_URL must be set to the Supabase connection string for ml_diagnostico_critico.",
      );
    }
    pool = new Pool(diagnosticoPoolConfig(url));
    diagnosticoDb = drizzle(pool, { schema: { mlDiagnosticoCriticoTable } });
  }
  return { db: diagnosticoDb, pool };
}

async function applyDiagnosticoSchema(): Promise<void> {
  const { pool: dbPool } = getDiagnosticoResources();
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
