export type CurveState = "critical" | "attention" | "watch" | "safe" | "stuck" | "unknown";

export const CURVE_STATE_LABEL: Record<CurveState, string> = {
  critical: "Crítico",
  attention: "Atenção",
  watch: "Vigilância",
  safe: "Seguro",
  stuck: "Parado",
  unknown: "Indisponível",
};

const STATE_RANK: Record<CurveState, number> = {
  critical: 0,
  attention: 1,
  watch: 2,
  stuck: 3,
  safe: 4,
  unknown: 5,
};

/** Acima da faixa âmbar de estoque do iHub. Com venda ~0, isso é estoque parado. */
const HIGH_STOCK = 20;
/** Venda ~0 em 30 dias: nenhuma ou uma unidade. */
const QUIET_SALES = 1;

export type CurveInput = {
  id: string;
  name: string;
  sales: number | null;
  stockFull: number | null;
  localStock: number | null;
};

export type CurveRow = {
  id: string;
  name: string;
  salesLabel: string;
  stockLabel: string;
  coverage: string;
  state: CurveState;
  days: number | null;
  salesSort: number;
};

export type CurveTable = {
  rows: CurveRow[];
  hidden: number;
  replenishCount: number | null;
};

function finite(value: number | null): value is number {
  return value != null && Number.isFinite(value);
}

export function classifyCoverage(stockFull: number | null, sales: number | null): {
  state: CurveState;
  coverage: string;
  days: number | null;
} {
  if (!finite(stockFull) || !finite(sales)) {
    return { state: "unknown", coverage: "Indisponível", days: null };
  }
  if (stockFull === 0 && sales > 0) {
    return { state: "critical", coverage: "0 dias", days: 0 };
  }
  if (sales <= QUIET_SALES && stockFull > HIGH_STOCK) {
    return { state: "stuck", coverage: "Excesso", days: null };
  }
  if (sales <= 0) {
    return { state: "unknown", coverage: "—", days: null };
  }
  const rounded = Math.max(0, Math.round(stockFull / (sales / 30)));
  const coverage = rounded <= 0 ? "0 dias" : `~${rounded} ${rounded === 1 ? "dia" : "dias"}`;
  if (rounded <= 7) return { state: "critical", coverage, days: rounded };
  if (rounded <= 15) return { state: "attention", coverage, days: rounded };
  if (rounded <= 30) return { state: "watch", coverage, days: rounded };
  return { state: "safe", coverage, days: rounded };
}

function stockLabel(stockFull: number | null, localStock: number | null): string {
  if (!finite(stockFull)) return "Indisponível";
  const full = `Full ${new Intl.NumberFormat("pt-BR").format(stockFull)}`;
  if (!finite(localStock)) return full;
  return `${full} · próprio ${new Intl.NumberFormat("pt-BR").format(localStock)}`;
}

function paretoIds(items: Array<{ id: string; sales: number }>): Set<string> {
  const ranked = items.filter((item) => item.sales > 0).sort((left, right) => right.sales - left.sales);
  const total = ranked.reduce((sum, item) => sum + item.sales, 0);
  const picked = new Set<string>();
  if (total <= 0) return picked;
  let cumulative = 0;
  for (const item of ranked) {
    picked.add(item.id);
    cumulative += item.sales;
    if (cumulative >= total * 0.8) break;
  }
  return picked;
}

export function buildCurveRows(items: CurveInput[], windowIs30: boolean, limit = 40): CurveTable {
  const prepared = items.map((item) => {
    const sales = finite(item.sales) ? item.sales : null;
    const classified = windowIs30
      ? classifyCoverage(item.stockFull, sales)
      : { state: "unknown" as const, coverage: "Indisponível", days: null };
    return {
      id: item.id,
      name: item.name,
      salesLabel: sales == null ? "Indisponível" : new Intl.NumberFormat("pt-BR").format(sales),
      stockLabel: stockLabel(item.stockFull, item.localStock),
      coverage: classified.coverage,
      state: classified.state,
      days: classified.days,
      salesSort: sales ?? -1,
    };
  });

  const pareto = paretoIds(prepared.filter((row) => row.salesSort > 0).map((row) => ({ id: row.id, sales: row.salesSort })));
  const selected = prepared.filter((row) => {
    if (pareto.has(row.id)) return true;
    return row.state === "critical" || row.state === "attention" || row.state === "watch" || row.state === "stuck";
  });
  selected.sort((left, right) => {
    const byState = STATE_RANK[left.state] - STATE_RANK[right.state];
    if (byState !== 0) return byState;
    const leftDays = left.days ?? Number.POSITIVE_INFINITY;
    const rightDays = right.days ?? Number.POSITIVE_INFINITY;
    if (leftDays !== rightDays) return leftDays - rightDays;
    return right.salesSort - left.salesSort;
  });

  const replenishCount = windowIs30
    ? prepared.filter((row) => row.state === "critical" || row.state === "attention").length
    : null;

  return {
    rows: selected.slice(0, limit),
    hidden: Math.max(0, selected.length - limit),
    replenishCount,
  };
}
