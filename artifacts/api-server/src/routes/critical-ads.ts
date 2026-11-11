import { Router } from "express";
import { requireAuth } from "../lib/auth";
import { requireActivePlan } from "../lib/trial";
import { syncCriticalAdsFromMercadoLivre } from "../lib/critical-ads-sync";
import { ensureDiagnosticoSchema, getDiagnosticoDb } from "../lib/diagnostico-db";
import { mlDiagnosticoCriticoTable } from "@workspace/db/schema";
import { desc, ilike, or, sql } from "drizzle-orm";

const router = Router();
const auth = [requireAuth, requireActivePlan];

function formatProblemas(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(String).join("\n");
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, v]) => `${key}: ${String(v)}`)
      .join("\n");
  }
  return String(value);
}

function errorText(err: unknown): string {
  if (!(err instanceof Error)) return "Unknown error";
  const cause = err.cause instanceof Error ? err.cause.message.trim() : "";
  return cause ? `${err.message}\n${cause}` : err.message;
}

function clientErrorDetail(err: unknown): string {
  const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message.trim() : "";
  const detail = cause || (err instanceof Error ? err.message : "Unknown error");
  return detail.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]").slice(0, 300);
}

router.get("/critical-ads", ...auth, async (req, res) => {
  try {
    await ensureDiagnosticoSchema();
    const { search, page = "1", limit = "20", refresh } = req.query as Record<string, string>;
    if (refresh === "true") {
      if (!req.user?.id) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }
      await syncCriticalAdsFromMercadoLivre(req.user.id);
    }

    const db = getDiagnosticoDb();
    const pageNum = Math.max(1, parseInt(page));
    const limitNum = Math.min(100, Math.max(1, parseInt(limit)));
    const offset = (pageNum - 1) * limitNum;

    const searchTerm = search?.trim();
    const where = searchTerm
      ? or(
          ilike(mlDiagnosticoCriticoTable.nomeLoja, `%${searchTerm}%`),
          ilike(mlDiagnosticoCriticoTable.titulo, `%${searchTerm}%`),
          ilike(mlDiagnosticoCriticoTable.faltasRelevancia, `%${searchTerm}%`),
          sql`${mlDiagnosticoCriticoTable.problemas}::text ILIKE ${`%${searchTerm}%`}`,
        )
      : undefined;

    const [countResult, rows] = await Promise.all([
      db
        .select({ count: sql<number>`cast(count(*) as int)` })
        .from(mlDiagnosticoCriticoTable)
        .where(where),
      db
        .select()
        .from(mlDiagnosticoCriticoTable)
        .where(where)
        .orderBy(
          desc(mlDiagnosticoCriticoTable.updatedAt),
          desc(mlDiagnosticoCriticoTable.itemId),
        )
        .limit(limitNum)
        .offset(offset),
    ]);

    const total = countResult[0]?.count ?? 0;

    res.json({
      data: rows.map((row) => ({
        itemId: row.itemId,
        nomeLoja: row.nomeLoja,
        titulo: row.titulo,
        problemas: formatProblemas(row.problemas),
        permalink: row.permalink,
        status: row.statusMl,
        tipoEnvio: row.tipoEnvio,
        faltasRelevancia: row.faltasRelevancia,
        diasSemVend: row.diasSemVenda,
      })),
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (err) {
    console.error("GET /critical-ads error:", err);
    const message = errorText(err);
    if (message.includes("ML_DIAGNOSTICO_DATABASE_URL")) {
      res.status(503).json({ error: "Critical ads database not configured" });
      return;
    }
    if (
      message.includes("Mercado Livre") ||
      message.includes("conectada") ||
      message.includes("ML API") ||
      message.includes("ML token") ||
      message.includes("ML credentials")
    ) {
      const detail = err instanceof Error ? err.message : message;
      res.status(502).json({ error: detail });
      return;
    }
    res.status(500).json({ error: `Failed to load critical ads: ${clientErrorDetail(err)}` });
  }
});

export default router;
