/**
 * Leitura fiel da API oficial do Mercado Livre para o diagnóstico.
 * Funções puras: ausência vira null; zero só permanece quando o campo veio 0.
 * Nenhuma chamada de rede neste arquivo.
 */

export const ML_SIGNALS_LIMITS = {
  concurrency: 4,
  slaMax: 40,
  shipmentCandidatesMax: 400,
  claimsPageSize: 50,
  claimsMaxPages: 4,
  returnsMax: 40,
  itemVisitsMax: 80,
  visitsMaxDays: 150,
  visitsDelayHours: 48,
  adsMetricsMaxDays: 90,
} as const;

const DISPATCH_STATUSES = new Set(["pending", "handling", "ready_to_ship"]);

export type ReputationMetric = {
  period: string | null;
  rate: number | null;
  value: number | null;
  excluded: { realRate: number | null; realValue: number | null } | null;
};

export type ParsedReputation = {
  medal: string | null;
  medalKnown: boolean;
  levelId: string | null;
  levelKnown: boolean;
  realLevel: string | null;
  realLevelKnown: boolean;
  protectionEndDate: string | null;
  protectionKnown: boolean;
  claims: ReputationMetric | null;
  cancellations: ReputationMetric | null;
  delayedHandlingTime: ReputationMetric | null;
};

export type ShipmentLogisticKind = "full" | "flex" | "other" | "unknown";

export type SellerDeadline = {
  dueDate: string | null;
  dueDateKnown: boolean;
};

export type ReturnLookup = "fetch" | "absent";

export type ParsedVisits = {
  total: number | null;
  dateFrom: string | null;
  dateTo: string | null;
};

export type VisitsQuery = {
  last: number;
  ending: string;
  capped: boolean;
};

function finiteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function readOwn(record: object, key: string): { present: boolean; value: unknown } {
  if (!Object.prototype.hasOwnProperty.call(record, key)) return { present: false, value: undefined };
  return { present: true, value: (record as Record<string, unknown>)[key] };
}

function readNullableText(record: object, key: string): { known: boolean; value: string | null } {
  const field = readOwn(record, key);
  if (!field.present) return { known: false, value: null };
  if (field.value == null) return { known: true, value: null };
  if (typeof field.value !== "string") return { known: true, value: null };
  const trimmed = field.value.trim();
  return { known: true, value: trimmed.length > 0 ? trimmed : null };
}

function parseMetric(raw: unknown): ReputationMetric | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const rateField = readOwn(record, "rate");
  const valueField = readOwn(record, "value");
  const periodField = readOwn(record, "period");
  const excludedField = readOwn(record, "excluded");
  let excluded: ReputationMetric["excluded"] = null;
  if (excludedField.present && excludedField.value && typeof excludedField.value === "object") {
    const extra = excludedField.value as Record<string, unknown>;
    excluded = {
      realRate: readOwn(extra, "real_rate").present ? finiteNumber(extra.real_rate) : null,
      realValue: readOwn(extra, "real_value").present ? finiteNumber(extra.real_value) : null,
    };
  }
  return {
    period: periodField.present && typeof periodField.value === "string" ? periodField.value : null,
    rate: rateField.present ? finiteNumber(rateField.value) : null,
    value: valueField.present ? finiteNumber(valueField.value) : null,
    excluded,
  };
}

/** `GET /users/{id}` → seller_reputation. Null se o objeto não veio. */
export function parseSellerReputation(user: unknown): ParsedReputation | null {
  if (!user || typeof user !== "object") return null;
  const reputation = readOwn(user, "seller_reputation");
  if (!reputation.present || !reputation.value || typeof reputation.value !== "object") return null;
  const record = reputation.value as Record<string, unknown>;
  const medal = readNullableText(record, "power_seller_status");
  const level = readNullableText(record, "level_id");
  const realLevel = readNullableText(record, "real_level");
  const protection = readNullableText(record, "protection_end_date");
  const metricsField = readOwn(record, "metrics");
  const metrics = metricsField.present && metricsField.value && typeof metricsField.value === "object"
    ? metricsField.value as Record<string, unknown>
    : null;
  return {
    medal: medal.value,
    medalKnown: medal.known,
    levelId: level.value,
    levelKnown: level.known,
    realLevel: realLevel.value,
    realLevelKnown: realLevel.known,
    protectionEndDate: protection.value,
    protectionKnown: protection.known || realLevel.known,
    claims: metrics ? parseMetric(readOwn(metrics, "claims").present ? metrics.claims : undefined) : null,
    cancellations: metrics ? parseMetric(readOwn(metrics, "cancellations").present ? metrics.cancellations : undefined) : null,
    delayedHandlingTime: metrics
      ? parseMetric(readOwn(metrics, "delayed_handling_time").present ? metrics.delayed_handling_time : undefined)
      : null,
  };
}

export function isDispatchShippingStatus(status: string | null | undefined): boolean {
  if (!status) return false;
  return DISPATCH_STATUSES.has(status.trim().toLowerCase());
}

/** Modalidade gravada no pedido. Full é fulfillment; sem texto, desconhecida. */
export function shipmentLogisticKind(itemsJson: unknown): ShipmentLogisticKind {
  if (!Array.isArray(itemsJson) || itemsJson.length === 0) return "unknown";
  let known = false;
  let full = false;
  let flex = false;
  for (const item of itemsJson) {
    if (!item || typeof item !== "object") continue;
    const row = item as { sale_logistic_type?: unknown; logistic_type?: unknown };
    const raw = [row.sale_logistic_type, row.logistic_type]
      .filter((value): value is string => typeof value === "string")
      .join(",");
    if (!raw.trim()) continue;
    known = true;
    const parts = raw.toLowerCase().split(/[^a-z0-9_]+/).filter(Boolean);
    if (parts.includes("fulfillment")) full = true;
    if (parts.includes("self_service") || parts.includes("self_service_in")) flex = true;
  }
  if (!known) return "unknown";
  if (full) return "full";
  if (flex) return "flex";
  return "other";
}

export function shipmentMatchesLogisticFilter(
  kind: ShipmentLogisticKind,
  filter: "all" | "full" | "flex" | "other",
): boolean {
  if (filter === "full") return false;
  if (kind === "full" || kind === "unknown") return false;
  if (filter === "all") return true;
  if (filter === "flex") return kind === "flex";
  return kind === "other";
}

export function httpStatusFromMlError(error: unknown): number | null {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const match = /^ML API (\d+):/.exec(message);
  return match ? Number(match[1]) : null;
}

export function parseSlaBody(body: unknown): { status: string | null; expectedDate: string | null; service: string | null } {
  if (!body || typeof body !== "object") return { status: null, expectedDate: null, service: null };
  const record = body as Record<string, unknown>;
  const status = readNullableText(record, "status");
  const expected = readNullableText(record, "expected_date");
  const service = readNullableText(record, "service");
  return {
    status: status.known ? status.value : null,
    expectedDate: expected.known ? expected.value : null,
    service: service.known ? service.value : null,
  };
}

export function parseDelayTypes(body: unknown): string[] {
  if (!body || typeof body !== "object") return [];
  const record = body as Record<string, unknown>;
  const list = Array.isArray(record.delays) ? record.delays : Array.isArray(record.delay) ? record.delay : [];
  const types: string[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const type = (entry as { type?: unknown }).type;
    if (typeof type === "string" && type.trim()) types.push(type.trim());
  }
  return types;
}

export function sellerDeadline(claim: unknown): SellerDeadline {
  if (!claim || typeof claim !== "object") return { dueDate: null, dueDateKnown: false };
  const players = (claim as { players?: unknown }).players;
  if (!Array.isArray(players)) return { dueDate: null, dueDateKnown: false };
  let sawSeller = false;
  let sawActions = false;
  let earliest: { iso: string; time: number } | null = null;
  for (const player of players) {
    if (!player || typeof player !== "object") continue;
    const row = player as { type?: unknown; role?: unknown; available_actions?: unknown };
    const type = typeof row.type === "string" ? row.type.toLowerCase() : "";
    const role = typeof row.role === "string" ? row.role.toLowerCase() : "";
    const isSeller = type === "seller" || type === "collector" || type === "sender" || role === "respondent";
    if (!isSeller) continue;
    sawSeller = true;
    if (!Array.isArray(row.available_actions)) continue;
    sawActions = true;
    for (const action of row.available_actions) {
      if (!action || typeof action !== "object") continue;
      const due = (action as { due_date?: unknown }).due_date;
      if (typeof due !== "string" || !due.trim()) continue;
      const time = Date.parse(due);
      if (!Number.isFinite(time)) continue;
      if (!earliest || time < earliest.time) earliest = { iso: due.trim(), time };
    }
  }
  if (!sawSeller) return { dueDate: null, dueDateKnown: false };
  if (earliest) return { dueDate: earliest.iso, dueDateKnown: true };
  if (sawActions) return { dueDate: null, dueDateKnown: true };
  return { dueDate: null, dueDateKnown: false };
}

/** Devolução só é consultada quando o tipo ou related_entities apontam return/change. */
export function returnLookupPlan(claim: unknown): ReturnLookup {
  if (!claim || typeof claim !== "object") return "fetch";
  const body = claim as { type?: unknown; related_entities?: unknown };
  const type = typeof body.type === "string" ? body.type.toLowerCase() : "";
  if (type === "return" || type === "returns" || type === "change") return "fetch";
  if (Array.isArray(body.related_entities)) {
    const hasReturn = body.related_entities.some((item) => String(item).toLowerCase() === "return");
    return hasReturn ? "fetch" : "absent";
  }
  return "fetch";
}

export function parseReturnBody(body: unknown): { status: string | null; shippingStatus: string | null } {
  if (!body || typeof body !== "object") return { status: null, shippingStatus: null };
  const record = body as { status?: unknown; shipping?: unknown };
  const status = typeof record.status === "string" && record.status.trim() ? record.status.trim() : null;
  const shipping = record.shipping && typeof record.shipping === "object"
    ? (record.shipping as { status?: unknown }).status
    : null;
  const shippingStatus = typeof shipping === "string" && shipping.trim() ? shipping.trim() : null;
  return { status, shippingStatus };
}

export function claimRowsFromSearch(payload: unknown): {
  rows: unknown[];
  total: number | null;
  recognized: boolean;
} {
  if (Array.isArray(payload)) return { rows: payload, total: payload.length, recognized: true };
  if (!payload || typeof payload !== "object") return { rows: [], total: null, recognized: false };
  const body = payload as Record<string, unknown>;
  const rows = Array.isArray(body.data) ? body.data : Array.isArray(body.results) ? body.results : null;
  if (!rows) return { rows: [], total: null, recognized: false };
  const paging = body.paging;
  const total = paging && typeof paging === "object" && typeof (paging as { total?: unknown }).total === "number"
    && Number.isFinite((paging as { total: number }).total)
    ? (paging as { total: number }).total
    : null;
  return { rows, total, recognized: true };
}

export function claimIdOf(claim: unknown): string | null {
  if (!claim || typeof claim !== "object") return null;
  const id = (claim as { id?: unknown }).id;
  if (typeof id === "number" && Number.isFinite(id)) return String(id);
  if (typeof id === "string" && id.trim()) return id.trim();
  return null;
}

export function claimText(claim: unknown, key: "type" | "status"): string | null {
  if (!claim || typeof claim !== "object") return null;
  const value = (claim as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function datePrefix(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
  return match ? match[1] : null;
}

/** Total oficial. Soma visits_detail só quando total_visits não veio e há quantidades. */
export function parseVisitsPayload(payload: unknown): ParsedVisits {
  if (!payload || typeof payload !== "object") return { total: null, dateFrom: null, dateTo: null };
  const body = payload as Record<string, unknown>;
  const totalField = readOwn(body, "total_visits");
  let total = totalField.present ? finiteNumber(totalField.value) : null;
  if (total == null && Array.isArray(body.visits_detail) && body.visits_detail.length > 0) {
    let sum = 0;
    let any = false;
    for (const row of body.visits_detail) {
      if (!row || typeof row !== "object") continue;
      const quantity = finiteNumber((row as { quantity?: unknown }).quantity);
      if (quantity == null) continue;
      sum += quantity;
      any = true;
    }
    if (any) total = sum;
  }
  if (total != null) total = Math.round(total);
  return {
    total,
    dateFrom: datePrefix(body.date_from),
    dateTo: datePrefix(body.date_to),
  };
}

export function visitsQuery(dateFrom: string, dateTo: string): VisitsQuery {
  const start = Date.parse(`${dateFrom}T00:00:00Z`);
  const end = Date.parse(`${dateTo}T00:00:00Z`);
  const span = Number.isFinite(start) && Number.isFinite(end)
    ? Math.max(1, Math.floor((end - start) / 86_400_000) + 1)
    : 1;
  const last = Math.min(ML_SIGNALS_LIMITS.visitsMaxDays, span);
  return { last, ending: dateTo, capped: span > ML_SIGNALS_LIMITS.visitsMaxDays };
}

/**
 * ACOS/CTR oficiais. A escala (relação ou percentual) é escolhida pela proximidade
 * com custo/faturamento ou cliques/impressões da mesma resposta. Sem denominador,
 * o número oficial permanece como percentual, como o glossário do Product Ads.
 * Null oficial cai no cálculo. Zero oficial permanece zero.
 */
function shiftUtcDate(value: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function inclusiveDays(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 1;
  return Math.max(1, Math.floor((end - start) / 86_400_000) + 1);
}

/** Teto de 90 dias do Product Ads. O período anterior usa a janela consultada, não o filtro original. */
export function clipAdsMetricsRange(dateFrom: string, dateTo: string): {
  dateFrom: string;
  dateTo: string;
  previousDateFrom: string;
  previousDateTo: string;
  requestedDateFrom: string;
  requestedDateTo: string;
  dateRangeClipped: boolean;
} {
  const requestedDateFrom = dateFrom;
  const requestedDateTo = dateTo;
  const requestedSpan = inclusiveDays(dateFrom, dateTo);
  const queriedFrom = requestedSpan > ML_SIGNALS_LIMITS.adsMetricsMaxDays
    ? shiftUtcDate(dateTo, -(ML_SIGNALS_LIMITS.adsMetricsMaxDays - 1))
    : dateFrom;
  const queriedSpan = inclusiveDays(queriedFrom, dateTo);
  const previousDateTo = shiftUtcDate(queriedFrom, -1);
  const previousDateFrom = shiftUtcDate(previousDateTo, -(queriedSpan - 1));
  return {
    dateFrom: queriedFrom,
    dateTo,
    previousDateFrom,
    previousDateTo,
    requestedDateFrom,
    requestedDateTo,
    dateRangeClipped: requestedSpan > ML_SIGNALS_LIMITS.adsMetricsMaxDays,
  };
}

export function resolveOfficialPercent(official: number | null, ratio: number | null): number | null {
  const officialOk = official != null && Number.isFinite(official) ? official : null;
  const ratioOk = ratio != null && Number.isFinite(ratio) ? ratio : null;
  if (officialOk == null) {
    return ratioOk == null ? null : Math.round(ratioOk * 10_000) / 100;
  }
  if (officialOk === 0) return 0;
  if (ratioOk == null) return Math.round(officialOk * 100) / 100;
  const asRatio = Math.abs(officialOk - ratioOk);
  const asPercent = Math.abs(officialOk / 100 - ratioOk);
  if (asRatio < asPercent) return Math.round(officialOk * 10_000) / 100;
  if (asPercent < asRatio) return Math.round(officialOk * 100) / 100;
  return Math.round((officialOk > 1 ? officialOk : officialOk * 100) * 100) / 100;
}
