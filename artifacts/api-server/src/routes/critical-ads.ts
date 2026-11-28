import { Router, type Response } from "express";
import { requireAuth } from "../lib/auth";
import { requireActivePlan } from "../lib/trial";
import { applyPromotionLabel, listCatalogCriticalAds, promotionStateForItems, type CatalogCriticalAd } from "../lib/critical-ads-catalog";
import { formatProblemText } from "../lib/critical-ads-problems";
import { syncCriticalAdsFromMercadoLivre } from "../lib/critical-ads-sync";
import { ensureDiagnosticoSchema, getDiagnosticoDb } from "../lib/diagnostico-db";
import { mlDiagnosticoCriticoTable } from "@workspace/db/schema";
import { desc } from "drizzle-orm";

const router = Router();
const auth = [requireAuth, requireActivePlan];

function formatProblemas(value: unknown): string | null {
  return formatProblemText(value);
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

function isDiagnosticoUnavailable(err: unknown): boolean {
  return errorText(err).includes("ML_DIAGNOSTICO_DATABASE_URL");
}

type ListedCriticalAd = {
  itemId: string;
  nomeLoja: string | null;
  titulo: string | null;
  problemas: string | null;
  permalink: string | null;
  status: string | null;
  tipoEnvio: string | null;
  faltasRelevancia: string | null;
  diasSemVend: string | null;
  group: number;
  sortValue: number;
};

function joinProblemas(first: string | null, second: string | null): string | null {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const source of [first, second]) {
    if (!source) continue;
    for (const line of source.split("\n")) {
      const text = line.trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      lines.push(text);
    }
  }
  return lines.length > 0 ? lines.join("\n") : null;
}

function matchesSearch(ad: ListedCriticalAd, term: string): boolean {
  const haystack = [ad.itemId, ad.nomeLoja, ad.titulo, ad.problemas, ad.faltasRelevancia, ad.status]
    .filter((value): value is string => Boolean(value))
    .join("\n")
    .toLowerCase();
  return haystack.includes(term);
}

type DaysWithoutSales = "2_5" | "6_10" | "over_11";

function daysWithoutSales(value: string | null): number | null {
  if (!value) return null;
  const match = value.trim().match(/\d+/);
  if (!match) return null;
  const days = Number(match[0]);
  return Number.isFinite(days) ? days : null;
}

/** 2–5, 6–10 e a partir de 11, para a faixa seguinte começar onde a anterior termina. */
function matchesDaysWithoutSales(value: string | null, bucket: DaysWithoutSales): boolean {
  const days = daysWithoutSales(value);
  if (days == null) return false;
  if (bucket === "2_5") return days >= 2 && days <= 5;
  if (bucket === "6_10") return days >= 6 && days <= 10;
  return days >= 11;
}

function matchesStore(ad: ListedCriticalAd, store: string): boolean {
  return (ad.nomeLoja ?? "").trim().toLowerCase() === store;
}

function daysBucket(value: string | undefined): DaysWithoutSales | null {
  if (value === "2_5" || value === "6_10" || value === "over_11") return value;
  return null;
}

function mergeCatalogAd(target: ListedCriticalAd, extra: CatalogCriticalAd): void {
  target.problemas = joinProblemas(extra.problemas, target.problemas);
  target.nomeLoja = target.nomeLoja ?? extra.nomeLoja;
  target.titulo = target.titulo ?? extra.titulo;
  target.permalink = target.permalink ?? extra.permalink;
  target.status = target.status ?? extra.status;
  target.tipoEnvio = target.tipoEnvio ?? extra.tipoEnvio;
  target.diasSemVend = extra.diasSemVend ?? target.diasSemVend;
}

function sendCriticalAdsError(res: Response, err: unknown): void {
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

router.get("/critical-ads", ...auth, async (req, res) => {
  try {
    const { search, page = "1", limit = "20", refresh, store, days_without_sales } = req.query as Record<
      string,
      string | undefined
    >;
    if (refresh === "true") {
      if (!req.user?.id) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }
      try {
        await ensureDiagnosticoSchema();
        await syncCriticalAdsFromMercadoLivre(req.user.id);
      } catch (err) {
        sendCriticalAdsError(res, err);
        return;
      }
    }

    const pageNum = Math.max(1, parseInt(page ?? "1") || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit ?? "20") || 20));
    const searchTerm = search?.trim().toLowerCase() ?? "";
    const storeTerm = store?.trim().toLowerCase() ?? "";
    const daysFilter = daysBucket(days_without_sales);

    let diagnostic: ListedCriticalAd[] = [];
    try {
      await ensureDiagnosticoSchema();
      const db = getDiagnosticoDb();
      const rows = await db
        .select()
        .from(mlDiagnosticoCriticoTable)
        .orderBy(desc(mlDiagnosticoCriticoTable.updatedAt), desc(mlDiagnosticoCriticoTable.itemId));
      diagnostic = rows.map((row) => ({
        itemId: row.itemId,
        nomeLoja: row.nomeLoja,
        titulo: row.titulo,
        problemas: formatProblemas(row.problemas),
        permalink: row.permalink,
        status: row.statusMl,
        tipoEnvio: row.tipoEnvio,
        faltasRelevancia: row.faltasRelevancia,
        diasSemVend: row.diasSemVenda,
        group: 0,
        sortValue: row.updatedAt?.getTime() ?? 0,
      }));
    } catch (err) {
      if (!isDiagnosticoUnavailable(err)) {
        sendCriticalAdsError(res, err);
        return;
      }
    }

    const catalog = req.user?.id ? await listCatalogCriticalAds(req.user.id) : [];
    const byItem = new Map(diagnostic.map((ad) => [ad.itemId, ad]));
    for (const extra of catalog) {
      const existing = byItem.get(extra.itemId);
      if (existing) {
        mergeCatalogAd(existing, extra);
        continue;
      }
      byItem.set(extra.itemId, {
        itemId: extra.itemId,
        nomeLoja: extra.nomeLoja,
        titulo: extra.titulo,
        problemas: extra.problemas,
        permalink: extra.permalink,
        status: extra.status,
        tipoEnvio: extra.tipoEnvio,
        faltasRelevancia: null,
        diasSemVend: extra.diasSemVend,
        group: extra.group,
        sortValue: extra.sortValue,
      });
    }

    if (req.user?.id && byItem.size > 0) {
      const promotion = await promotionStateForItems(req.user.id, [...byItem.keys()]);
      for (const ad of byItem.values()) {
        ad.problemas = applyPromotionLabel(ad.problemas, promotion.get(ad.itemId));
      }
    }

    const merged = [...byItem.values()]
      .filter((ad) => !searchTerm || matchesSearch(ad, searchTerm))
      .filter((ad) => !storeTerm || matchesStore(ad, storeTerm))
      .filter((ad) => !daysFilter || matchesDaysWithoutSales(ad.diasSemVend, daysFilter))
      .sort((a, b) => {
        if (a.group !== b.group) return a.group - b.group;
        if (a.sortValue !== b.sortValue) return b.sortValue - a.sortValue;
        return a.itemId.localeCompare(b.itemId);
      });

    const offset = (pageNum - 1) * limitNum;
    const pageRows = merged.slice(offset, offset + limitNum);
    const total = merged.length;

    res.json({
      data: pageRows.map((row) => ({
        itemId: row.itemId,
        nomeLoja: row.nomeLoja,
        titulo: row.titulo,
        problemas: row.problemas,
        permalink: row.permalink,
        status: row.status,
        tipoEnvio: row.tipoEnvio,
        faltasRelevancia: row.faltasRelevancia,
        diasSemVend: row.diasSemVend,
      })),
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (err) {
    sendCriticalAdsError(res, err);
  }
});

export default router;
