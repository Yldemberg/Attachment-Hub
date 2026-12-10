export type ReputationMetricCopy = {
  period: string | null;
  rate: number | null;
  value: number | null;
  excluded?: { realRate: number | null; realValue: number | null } | null;
};

export type ReputationCopy = {
  accountName: string;
  available: boolean;
  reputationPresent: boolean;
  medal?: string | null;
  medalKnown: boolean;
  levelId?: string | null;
  levelKnown: boolean;
  realLevel?: string | null;
  realLevelKnown: boolean;
  protectionEndDate?: string | null;
  protectionKnown: boolean;
  claims?: ReputationMetricCopy | null;
  cancellations?: ReputationMetricCopy | null;
  delayedHandlingTime?: ReputationMetricCopy | null;
};

export type ShipmentCopy = {
  unavailableReason?: string | null;
  truncated: boolean;
  pendingExact: boolean;
  consulted: number;
  pendingNonFull: number;
  skippedUnknownLogistic: number;
  rows: Array<{ slaStatus?: string | null; expectedDate?: string | null }>;
};

export type ClaimsCopy = {
  available: boolean;
  countComplete: boolean;
  returnsTruncated: boolean;
  openCount?: number | null;
  accountsFailed: number;
  rows: Array<{ dueDate?: string | null; dueDateKnown: boolean; returnStatus?: string | null; returnFound?: boolean | null }>;
};

const integer = (value: number) => new Intl.NumberFormat("pt-BR").format(Math.round(value));

export const brlExact = (value: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 2 }).format(value);

export function percentPoints(value: number): string {
  return `${value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
}

export function rateFromApi(rate: number): string {
  return percentPoints(Math.round(rate * 10_000) / 100);
}

export function formatSpStamp(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date).replace(".", "");
}

const MEDALS: Record<string, string> = {
  platinum: "MercadoLíder Platinum",
  gold: "MercadoLíder Gold",
  silver: "MercadoLíder Silver",
};

const THERMOMETER: Record<string, string> = {
  "1_red": "vermelho",
  "2_orange": "laranja",
  "3_yellow": "amarelo",
  "4_light_green": "verde-claro",
  "5_green": "verde",
  red: "vermelho",
  orange: "laranja",
  yellow: "amarelo",
  light_green: "verde-claro",
  green: "verde",
};

export function medalText(row: ReputationCopy): string {
  if (!row.medalKnown) return "medalha indisponível";
  if (row.medal == null) return "sem medalha";
  return MEDALS[row.medal.toLowerCase()] ?? row.medal;
}

export function thermometerText(levelId: string | null | undefined, known: boolean): string {
  if (!known) return "termômetro indisponível";
  if (levelId == null) return "sem termômetro";
  const color = THERMOMETER[levelId] ?? THERMOMETER[levelId.toLowerCase()];
  return color ? `termômetro ${color}` : `termômetro ${levelId}`;
}

function metricText(label: string, metric: ReputationMetricCopy | null | undefined): string {
  if (!metric) return `${label} indisponível`;
  const rate = metric.rate == null ? "taxa indisponível" : rateFromApi(metric.rate);
  const count = metric.value == null ? "" : ` (${integer(metric.value)})`;
  const period = metric.period ? `, ${metric.period}` : "";
  let text = `${label} ${rate}${count}${period}`;
  const excluded = metric.excluded;
  const differs = Boolean(excluded && (
    (excluded.realRate != null && excluded.realRate !== metric.rate)
    || (excluded.realValue != null && excluded.realValue !== metric.value)
  ));
  if (excluded && differs) {
    const realRate = excluded.realRate == null ? "taxa real indisponível" : rateFromApi(excluded.realRate);
    const realCount = excluded.realValue == null ? "" : ` (${integer(excluded.realValue)})`;
    text += `. Fora da proteção: ${realRate}${realCount}`;
  }
  return text;
}

export function reputationSentence(row: ReputationCopy): string {
  if (!row.available) return `${row.accountName}: reputação indisponível nesta consulta.`;
  if (!row.reputationPresent) return `${row.accountName}: a API não devolveu seller_reputation.`;
  const realLevel = row.realLevelKnown && row.realLevel
    ? ` Nível real: ${thermometerText(row.realLevel, true).replace(/^termômetro /, "")}.`
    : "";
  const protection = row.protectionKnown
    ? ` Proteção${row.protectionEndDate ? ` até ${formatSpStamp(row.protectionEndDate)}` : ""}.${realLevel}`
    : "";
  return `${row.accountName}: ${medalText(row)}, ${thermometerText(row.levelId, row.levelKnown)}. ${metricText("Reclamações", row.claims)}. ${metricText("Cancelamentos", row.cancellations)}. ${metricText("Atrasos de manuseio", row.delayedHandlingTime)}.${protection}`;
}

export function strategyLabel(strategy: string | null | undefined): string {
  if (strategy == null || strategy === "") return "Estratégia indisponível";
  const key = strategy.toLowerCase();
  if (key === "profitability") return "Rentabilidade";
  if (key === "increase") return "Crescimento";
  if (key === "visibility") return "Visibilidade";
  return strategy;
}

export function budgetLabel(budget: number | null | undefined, automatic: boolean | null | undefined): string {
  if (budget == null && automatic == null) return "Orçamento indisponível";
  if (budget == null && automatic === true) return "Orçamento automático";
  if (budget == null) return "Orçamento indisponível";
  const money = brlExact(budget);
  return automatic === true ? `${money} · automático` : money;
}

const SLA_LABEL: Record<string, string> = {
  on_time: "No prazo",
  delayed: "Atrasado",
  early: "Adiantado",
  insuficient_info: "Sem informação de SLA",
};

export function slaLabel(status: string | null, service: string | null): string {
  if (status == null) return "Indisponível";
  const base = SLA_LABEL[status] ?? status;
  return service ? `${base} · ${service}` : base;
}

const DELAY_LABEL: Record<string, string> = {
  handling_delayed: "atraso de manuseio",
  sla_delayed: "passou do prazo de despacho",
};

export function delayLabel(status: string | null, types: string[] | null): string {
  if (status !== "delayed") return "—";
  if (types == null) return "Indisponível";
  if (types.length === 0) return "—";
  return types.map((type) => DELAY_LABEL[type] ?? type).join(", ");
}

const CLAIM_TYPE: Record<string, string> = {
  mediations: "Mediação",
  return: "Devolução",
  returns: "Devolução",
  cancel_purchase: "Cancelamento do comprador",
  cancel_sale: "Cancelamento do vendedor",
  fulfillment: "Full",
  change: "Troca",
  ml_case: "Caso Mercado Livre",
  service: "Serviço",
};

export function claimTypeLabel(type: string | null): string {
  if (type == null) return "Indisponível";
  return CLAIM_TYPE[type] ?? type;
}

export function dueLabel(dueDate: string | null, known: boolean): string {
  if (!known) return "Indisponível";
  if (dueDate == null) return "Sem prazo";
  return formatSpStamp(dueDate);
}

const CLOSED_RETURN = new Set(["closed", "delivered", "cancelled", "canceled"]);

const RETURN_STATUS: Record<string, string> = {
  opened: "aberta",
  closed: "fechada",
  delivered: "entregue",
  shipped: "enviada",
  ready_to_ship: "pronta para despacho",
  handling: "em manuseio",
  pending: "pendente",
  cancelled: "cancelada",
  canceled: "cancelada",
};

function returnStatusLabel(value: string): string {
  return RETURN_STATUS[value.toLowerCase()] ?? value;
}

export function returnLabel(status: string | null, shippingStatus: string | null, found: boolean | null): string {
  if (found === false) return "Sem devolução";
  if (found == null) return "Indisponível";
  if (status == null && shippingStatus == null) return "Indisponível";
  const main = status ? returnStatusLabel(status) : null;
  const shipping = shippingStatus ? returnStatusLabel(shippingStatus) : null;
  if (main && shipping && shippingStatus !== status) return `${main} · envio ${shipping}`;
  return main ?? shipping ?? "Indisponível";
}

export function shipmentAlert(report: ShipmentCopy): string | null {
  if (report.unavailableReason === "full") return "O filtro está em Full. O SLA de despacho não se aplica a envios Fulfillment.";
  const delayed = report.rows.filter((row) => row.slaStatus === "delayed").length;
  const unknown = report.rows.filter((row) => row.slaStatus == null).length;
  const ready = report.rows.length - delayed - unknown;
  if (report.rows.length === 0 && report.pendingNonFull === 0 && report.skippedUnknownLogistic === 0) return null;
  const parts: string[] = [];
  if (delayed > 0) parts.push(`${integer(delayed)} ${delayed === 1 ? "envio não-Full atrasado" : "envios não-Full atrasados"}`);
  if (ready > 0) parts.push(`${integer(ready)} ${ready === 1 ? "envio não-Full a despachar" : "envios não-Full a despachar"}`);
  if (unknown > 0) parts.push(`${integer(unknown)} com prazo indisponível`);
  if (parts.length === 0) return null;
  const limited = report.truncated ? ` Consulta de SLA limitada a ${integer(report.consulted)} envios.` : "";
  return `${parts.join(". ")}.${limited}`;
}

export function claimAlert(report: ClaimsCopy): string | null {
  if (!report.available) return "Reclamações indisponíveis nesta consulta.";
  if (report.openCount == null) return report.countComplete ? null : "Reclamações incompletas nesta consulta.";
  if (report.openCount === 0 && report.countComplete) return null;
  if (report.openCount === 0) return "Reclamações incompletas nesta consulta.";
  const dates = report.rows
    .filter((row) => row.dueDateKnown && row.dueDate)
    .map((row) => row.dueDate as string)
    .sort((left, right) => Date.parse(left) - Date.parse(right));
  const nearest = dates[0] ? ` Prazo mais próximo: ${formatSpStamp(dates[0])}.` : "";
  const openReturns = report.rows.filter((row) => {
    const status = row.returnStatus?.toLowerCase();
    return row.returnFound === true && status != null && !CLOSED_RETURN.has(status);
  }).length;
  const returns = openReturns > 0
    ? ` ${integer(openReturns)} ${openReturns === 1 ? "devolução ainda aberta" : "devoluções ainda abertas"}.`
    : "";
  const partial = report.countComplete ? "" : " A contagem não inclui conta que falhou ou busca que passou do teto.";
  return `${integer(report.openCount)} ${report.openCount === 1 ? "reclamação aberta" : "reclamações abertas"}.${nearest}${returns}${partial}`;
}

export function visitsCount(value: number | null | undefined, available = true): string {
  if (!available || value == null) return "Indisponível";
  return integer(value);
}
