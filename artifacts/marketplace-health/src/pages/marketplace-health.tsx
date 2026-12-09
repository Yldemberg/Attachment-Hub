import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CSVLink } from "react-csv";
import {
  getGetAdsOverviewQueryKey,
  getGetConnectUrlQueryKey,
  getGetDashboardSummaryQueryKey,
  getGetFullFamiliesQueryKey,
  getGetLowStockProductsQueryKey,
  getGetMarketplaceHealthSummaryQueryKey,
  getGetMlExtraCostsQueryKey,
  getListAccountsQueryKey,
  getListCriticalAdsQueryKey,
  useConsentToMarketplaceDiagnostic,
  useGetAdsOverview,
  useGetConnectUrl,
  useGetDashboardSummary,
  useGetFullFamilies,
  useGetLowStockProducts,
  useGetMarketplaceHealthSummary,
  useGetMlExtraCosts,
  useListAccounts,
  useListCriticalAds,
  useRevokeMarketplaceDiagnostic,
  useSyncAccount,
} from "@workspace/api-client-react";
import type {
  AdsCampaignRow,
  CriticalAd,
  FullFamilyCard,
  GetFullFamiliesPeriodDays,
  MarketplaceHealthSummary,
  Product,
} from "@workspace/api-client-react";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Check,
  ChevronDown,
  CircleAlert,
  CircleHelp,
  Database,
  Download,
  Eye,
  EyeOff,
  LayoutDashboard,
  Link2,
  LoaderCircle,
  Lock,
  Megaphone,
  Minus,
  Moon,
  Package,
  Printer,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  Store,
  Sun,
  Tag,
  X,
} from "lucide-react";
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  LabelList,
  Line,
  LineChart,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

type DemoView = MarketplaceHealthSummary;
const isoToday = () => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
};
const dateAgo = (days: number) => {
  const date = new Date(`${isoToday()}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
};
const monthRange = (monthOffset: number) => {
  const [year, month] = isoToday().split("-").map(Number);
  const start = new Date(Date.UTC(year, month - 1 + monthOffset, 1));
  const end = monthOffset === 0
    ? new Date(`${isoToday()}T00:00:00.000Z`)
    : new Date(Date.UTC(year, month + monthOffset, 0));
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
};
const refreshIntervals: { label: string; value: number | false }[] = [
  { label: "Desativada", value: false },
  { label: "A cada 5 minutos", value: 300000 },
  { label: "A cada 15 minutos", value: 900000 },
  { label: "A cada 1 hora", value: 3600000 },
];
const brl = (value: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 }).format(value);
const brlExact = (value: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 2 }).format(value);
const integer = (value: number) => new Intl.NumberFormat("pt-BR").format(value);
const roasLabel = (value: number) =>
  `${value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}x`;
const monthLabel = (ymd: string) => {
  const [year, month] = ymd.slice(0, 7).split("-").map(Number);
  const label = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" }).format(new Date(year, month - 1, 1));
  return label.charAt(0).toUpperCase() + label.slice(1);
};
const fullPeriodDays = (from: string, to: string): GetFullFamiliesPeriodDays => {
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
  if (days <= 7) return 7;
  if (days <= 15) return 15;
  if (days <= 30) return 30;
  return 60;
};
const shortDate = (date: string) => {
  const [year, month, day] = date.slice(0, 10).split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" }).replace(".", "");
};
const demoData: DemoView = {
  period: { dateFrom: dateAgo(29), dateTo: isoToday() },
  accounts: [{ id: "demo-vila", name: "Vila do Norte", accountType: "owner", lastSyncAt: new Date().toISOString() }],
  sales: { gmv: 184730, orders: 426, units: 583, averageOrderValue: 433.64 },
  previousSales: { gmv: 162480, orders: 391, units: 521, averageOrderValue: 415.55 },
  catalog: {
    activeListings: 1824, pausedListings: 117, fullListings: 642, flexListings: 286, totalListings: 1941,
    uniqueSkus: 1428, averageListingsPerSku: 1.17, missingSkuListings: 83,
    snapshots: Array.from({ length: 12 }, (_, index) => ({
      date: dateAgo((11 - index) * 2),
      activeListings: 1692 + index * 12 + (index % 3) * 8,
      pausedListings: 154 - index * 3,
      fullListings: 574 + index * 6,
      flexListings: 232 + index * 5,
    })),
  },
  dailySales: Array.from({ length: 14 }, (_, index) => {
    const scale = [0.73, 0.94, 0.82, 1.12, 0.91, 1.31, 1.15, 0.78, 0.97, 1.08, 0.88, 1.27, 1.16, 1.43][index];
    return { date: dateAgo(13 - index), gmv: Math.round(5900 * scale), orders: Math.round(14 * scale), units: Math.round(19 * scale) };
  }),
  comparisonDailySales: Array.from({ length: 14 }, (_, index) => {
    const scale = [0.66, 0.85, 0.76, 1.01, 0.82, 1.19, 1.06, 0.72, 0.89, 0.98, 0.81, 1.15, 1.04, 1.29][index];
    return { date: dateAgo(27 - index), gmv: Math.round(5200 * scale), orders: Math.round(12 * scale), units: Math.round(16 * scale) };
  }),
  salesByAccount: [{ accountId: "demo-vila", accountName: "Vila do Norte", gmv: 184730, orders: 426, units: 583 }],
  availability: { visits: false, conversionRate: false, listingQuality: false, snapshotHistory: true },
};

type Tone = "critical" | "attention" | "safe" | "unavailable" | "neutral";
type HeaderLevel = "critical" | "attention" | "partial" | "clear" | "checking" | "demo" | "info" | "error";

const toneCopy: Record<Exclude<Tone, "neutral">, string> = {
  critical: "Crítico",
  attention: "Atenção",
  safe: "Nenhum",
  unavailable: "Não verificado",
};

function countTone(loading: boolean, errored: boolean, count: number | null, whenPositive: "critical" | "attention"): Tone {
  if (loading) return "neutral";
  if (errored || count === null) return "unavailable";
  return count === 0 ? "safe" : whenPositive;
}

function shownCount(tone: Tone, count: number | null) {
  if (tone === "neutral" || tone === "unavailable" || count === null) return "—";
  return integer(count);
}

type MetricFormat = "currency" | "money" | "number" | "roas" | "ratio";

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function ratio(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return null;
  return numerator / denominator;
}

function percentChange(current: number | null, previous: number | null): number | null {
  if (current == null || previous == null || previous === 0) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

function percentText(ratioValue: number): string {
  return `${(ratioValue * 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
}

function formatMetric(value: number, format: MetricFormat) {
  if (format === "currency") return brl(value);
  if (format === "money") return brlExact(value);
  if (format === "roas") return roasLabel(value);
  if (format === "ratio") return percentText(value);
  return integer(value);
}

function MetricCard({ label, value, previous, format = "number", detail, deltaPct, loading, comparisonLabel, higherIsBetter = true, missing }: {
  label: string;
  value: number | null;
  previous?: number;
  format?: MetricFormat;
  detail?: string;
  deltaPct?: number | null;
  loading?: boolean;
  comparisonLabel?: string;
  higherIsBetter?: boolean;
  missing?: boolean;
}) {
  const absent = !loading && (missing || value == null);
  const computed = !absent && value != null && previous && previous !== 0 ? ((value - previous) / previous) * 100 : null;
  const delta = absent ? null : deltaPct !== undefined ? deltaPct : computed;
  const improved = delta !== null && delta !== 0 && (higherIsBetter ? delta > 0 : delta < 0);
  const changeWord = delta === null ? "" : delta === 0 ? "sem mudança" : improved ? "melhora" : "piora";
  const pct = delta === null ? "" : `${Math.abs(delta).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  const deltaClass = delta === null || delta === 0 ? "flat" : improved ? "positive" : "negative";
  return (
    <article className="metric-card" aria-label={label}>
      <div className="metric-top"><span>{label}</span></div>
      <div className="metric-value">{loading ? "—" : absent ? "Indisponível" : formatMetric(value as number, format)}</div>
      <div className="metric-foot">
        {!absent && delta !== null && !loading ? (
          <span className={`delta ${deltaClass}`}>
            {delta > 0 ? <ArrowUpRight size={14} aria-hidden /> : delta < 0 ? <ArrowDownRight size={14} aria-hidden /> : <Minus size={14} aria-hidden />}
            <span>{pct}</span>
            <span className="delta-word">{changeWord}</span>
            {comparisonLabel ? <span className="delta-label">{comparisonLabel}</span> : null}
          </span>
        ) : null}
        {(loading || delta === null || !comparisonLabel) && detail ? <span>{detail}</span> : null}
      </div>
    </article>
  );
}

function LinkedMetric({ href, label, value, detail, tone, testId, icon, priority = false }: {
  href: string;
  label: string;
  value: string;
  detail: string;
  tone: Tone;
  testId: string;
  icon: ReactNode;
  priority?: boolean;
}) {
  return (
    <a className={`metric-card metric-link tone-${tone}${priority ? " is-priority" : ""}`} href={href} data-testid={testId}>
      <div className="metric-top">
        <span>{label}</span>
        <span className="metric-mark" aria-hidden>{icon}</span>
      </div>
      <div className="metric-value">{tone === "neutral" || tone === "unavailable" ? "—" : value}</div>
      <div className="metric-foot">
        {tone === "neutral" ? <span>Carregando</span> : <span className={`tone-badge tone-${tone}`}>{toneCopy[tone]}</span>}
        <span>{detail}</span>
      </div>
    </a>
  );
}

type ActionRow = {
  key: string;
  subject: string;
  problem: string;
  impact: string;
  next: string;
  href: string;
  rank: number;
};

const FULL_STATUS_LABEL: Record<string, string> = {
  ruptura: "Ruptura",
  critico: "Crítico",
  saudavel: "Saudável",
  parado: "Parado",
};

function stockCriticalQuantity(product: Product): number | null {
  const lines = (product as Product & { stockLines?: Array<{ quantity?: number | null }> }).stockLines;
  if (Array.isArray(lines)) {
    const critical = lines
      .map((line) => line?.quantity)
      .filter((qty): qty is number => typeof qty === "number" && Number.isFinite(qty) && qty < 5);
    if (critical.length > 0) return Math.min(...critical);
  }
  if (Number.isFinite(product.availableQuantity) && product.availableQuantity < 5) return product.availableQuantity;
  return null;
}

function shareLabel(value: number): string {
  if (!Number.isFinite(value)) return "Participação indisponível";
  return `${value.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}% das vendas`;
}

function buildActionRows(input: {
  pendingOrders: number | null;
  unansweredQuestions: number | null;
  criticalStockCount: number | null;
  lowStock: Product[] | null;
  lowStockFailed: boolean;
  criticalAds: CriticalAd[] | null;
  criticalAdsTotal: number | null;
  families: FullFamilyCard[] | null;
  campaigns: AdsCampaignRow[] | null;
  adsReady: boolean;
  spentNoSales: { quantity: number; cost: number } | null;
}): ActionRow[] {
  const rows: ActionRow[] = [];
  if (input.pendingOrders != null && input.pendingOrders > 0) {
    rows.push({
      key: "pending-orders",
      subject: "Pedidos pendentes",
      problem: "Pedidos confirmados aguardando ação",
      impact: `${integer(input.pendingOrders)} ${input.pendingOrders === 1 ? "pedido" : "pedidos"}`,
      next: "Abrir pedidos",
      href: "/orders",
      rank: 10,
    });
  }
  if (input.unansweredQuestions != null && input.unansweredQuestions > 0) {
    rows.push({
      key: "questions",
      subject: "Perguntas sem resposta",
      problem: "Perguntas abertas sem resposta",
      impact: `${integer(input.unansweredQuestions)} ${input.unansweredQuestions === 1 ? "pergunta" : "perguntas"}`,
      next: "Responder perguntas",
      href: "/questions",
      rank: 20,
    });
  }
  if (input.lowStock && input.lowStock.length > 0) {
    [...input.lowStock]
      .sort((left, right) => {
        const leftQty = stockCriticalQuantity(left);
        const rightQty = stockCriticalQuantity(right);
        if (leftQty == null && rightQty == null) return 0;
        if (leftQty == null) return 1;
        if (rightQty == null) return -1;
        return leftQty - rightQty;
      })
      .slice(0, 10)
      .forEach((product, index) => {
        const qty = stockCriticalQuantity(product);
        rows.push({
          key: `stock-${product.id}`,
          subject: product.title?.trim() || product.mlItemId || product.sku || "Anúncio sem nome",
          problem: "Estoque crítico",
          impact: qty == null ? "Quantidade crítica indisponível" : `${integer(qty)} un. abaixo de 5`,
          next: "Abrir anúncio",
          href: `/products/${encodeURIComponent(product.id)}`,
          rank: 30 + index / 100,
        });
      });
  } else if ((input.lowStockFailed || input.lowStock?.length === 0) && input.criticalStockCount != null && input.criticalStockCount > 0) {
    rows.push({
      key: "stock-category",
      subject: "Estoque crítico",
      problem: "Anúncios com quantidade conhecida abaixo de 5",
      impact: `${integer(input.criticalStockCount)} anúncios. A lista individual não veio nesta resposta.`,
      next: "Abrir produtos",
      href: "/products",
      rank: 30,
    });
  }
  if (input.criticalAds && input.criticalAds.length > 0) {
    input.criticalAds.slice(0, 10).forEach((ad, index) => {
      const firstProblem = ad.problemas?.split("\n").map((line) => line.trim()).find(Boolean);
      const days = ad.diasSemVend?.trim();
      rows.push({
        key: `critical-${ad.itemId}`,
        subject: ad.titulo?.trim() || ad.itemId,
        problem: firstProblem || "Problema não descrito nesta resposta",
        impact: days ? `Sem venda: ${days}` : "Dias sem venda indisponíveis",
        next: "Abrir anúncios críticos",
        href: "/critical-ads",
        rank: 50 + index / 100,
      });
    });
  } else if (input.criticalAds && input.criticalAds.length === 0 && input.criticalAdsTotal != null && input.criticalAdsTotal > 0) {
    rows.push({
      key: "critical-category",
      subject: "Anúncios críticos",
      problem: "Diagnóstico, sem venda ou pausado com estoque",
      impact: `${integer(input.criticalAdsTotal)} anúncios. A lista individual não veio nesta resposta.`,
      next: "Abrir anúncios críticos",
      href: "/critical-ads",
      rank: 50,
    });
  }
  if (input.families) {
    const familyRows: Array<{ family: FullFamilyCard; kind: "risk" | "box" | "promo"; rank: number }> = [];
    for (const family of input.families) {
      const atRisk = family.isPareto && (family.status === "ruptura" || family.status === "critico");
      if (atRisk) familyRows.push({ family, kind: "risk", rank: family.status === "ruptura" ? 60 : 62 });
      else if (family.boxLocked) familyRows.push({ family, kind: "box", rank: 64 });
      else if (family.isPareto && family.onPromotionCount === 0) familyRows.push({ family, kind: "promo", rank: 66 });
    }
    familyRows
      .sort((left, right) => left.rank - right.rank || right.family.paretoSharePct - left.family.paretoSharePct)
      .slice(0, 10)
      .forEach((row, index) => {
        const share = shareLabel(row.family.paretoSharePct);
        const units = Number.isFinite(row.family.unitsSoldPeriod) ? `${integer(row.family.unitsSoldPeriod)} un. no período` : null;
        const status = FULL_STATUS_LABEL[row.family.status] ?? row.family.status;
        let problem = "80/20 em risco";
        let impact = [status, share, units].filter(Boolean).join(" · ");
        if (row.kind === "box") {
          problem = "Caixa travada";
          const coverage = finiteNumber(row.family.winnerCoverageDays);
          impact = [
            row.family.boxLockedByLabel?.trim() || "Variação responsável indisponível",
            coverage == null ? null : `cobertura do vencedor: ${coverage.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} dias`,
            share,
          ].filter(Boolean).join(" · ");
        } else if (row.kind === "promo") {
          problem = "80/20 sem promoção";
          impact = [share, units].filter(Boolean).join(" · ");
        }
        rows.push({
          key: `family-${row.family.id}-${row.kind}`,
          subject: row.family.name?.trim() || "Família sem nome",
          problem,
          impact,
          next: "Abrir anúncios Full",
          href: "/anuncios-full",
          rank: row.rank + index / 100,
        });
      });
  }
  if (input.adsReady && input.campaigns) {
    const troubled = input.campaigns
      .filter((campaign) => campaign.alertBucket === "spent_no_sales" || campaign.alertBucket === "below_target")
      .sort((left, right) => {
        const weight = (bucket: string) => (bucket === "spent_no_sales" ? 0 : 1);
        return weight(left.alertBucket) - weight(right.alertBucket) || right.cost - left.cost;
      })
      .slice(0, 10);
    if (troubled.length > 0) {
      troubled.forEach((campaign, index) => {
        const noSales = campaign.alertBucket === "spent_no_sales";
        rows.push({
          key: `campaign-${campaign.id}`,
          subject: campaign.name?.trim() || "Campanha sem nome",
          problem: noSales ? "Ads com gasto e sem venda" : "Ads abaixo da meta",
          impact: `Gasto ${brlExact(campaign.cost)} · faturamento ${brlExact(campaign.revenue)}`,
          next: "Abrir Ads",
          href: "/ads",
          rank: (noSales ? 80 : 82) + index / 100,
        });
      });
    } else if (input.spentNoSales && input.spentNoSales.quantity > 0) {
      rows.push({
        key: "ads-no-sales-category",
        subject: "Ads sem venda",
        problem: "Campanhas com gasto e sem venda",
        impact: `${integer(input.spentNoSales.quantity)} campanhas · ${brlExact(input.spentNoSales.cost)} de gasto. A lista de campanhas não veio nesta resposta.`,
        next: "Abrir Ads",
        href: "/ads",
        rank: 80,
      });
    }
  }
  return rows.sort((left, right) => left.rank - right.rank).slice(0, 10);
}

function SkeletonDashboard() {
  return (
    <div className="skeleton-stack" aria-busy="true" aria-label="Carregando painel">
      <div className="metric-grid action-grid">
        {[0, 1, 2, 3, 4].map((item) => <div className="skeleton-block h-28" key={item} />)}
      </div>
      <div className="metric-grid money-grid">
        {[0, 1, 2, 3, 4, 5].map((item) => <div className="skeleton-block h-24" key={item} />)}
      </div>
      <div className="skeleton-block h-72" />
    </div>
  );
}

export default function MarketplaceHealthPage() {
  const isMobile = useIsMobile();
  const queryClient = useQueryClient();
  const accountsQuery = useListAccounts({
    query: {
      queryKey: getListAccountsQueryKey(),
      retry: false,
      staleTime: 5 * 60 * 1000,
      refetchOnWindowFocus: false,
    },
  });
  const accounts = accountsQuery.data?.data ?? [];
  const [period, setPeriod] = useState("30d");
  const [dateFrom, setDateFrom] = useState(dateAgo(29));
  const [dateTo, setDateTo] = useState(isoToday());
  const [comparisonPeriod, setComparisonPeriod] = useState<"none" | "previous" | "previous_month" | "previous_year" | "custom">("previous");
  const [comparisonFrom, setComparisonFrom] = useState(dateAgo(59));
  const [comparisonTo, setComparisonTo] = useState(dateAgo(30));
  const [chartGranularity, setChartGranularity] = useState<"day" | "week" | "month">("day");
  const [accountId, setAccountId] = useState("");
  const [accountChosen, setAccountChosen] = useState(false);
  const [accountType, setAccountType] = useState<"owner" | "prospect">("owner");
  const [listingStatus, setListingStatus] = useState("all");
  const [logisticType, setLogisticType] = useState("all");
  const [demoMode, setDemoMode] = useState(false);
  const [consentAccountId, setConsentAccountId] = useState("");
  const [consentChecked, setConsentChecked] = useState(false);
  const [showProspectPicker, setShowProspectPicker] = useState(false);
  const [revokeAccountId, setRevokeAccountId] = useState("");
  const [connectRequested, setConnectRequested] = useState(false);
  const [actionMessage, setActionMessage] = useState("");
  const [darkMode, setDarkMode] = useState(() => localStorage.getItem("marketplace-health-dark") === "true");
  const [autoRefreshMs, setAutoRefreshMs] = useState<number | false>(false);
  const [refreshMenuOpen, setRefreshMenuOpen] = useState(false);
  const [isSpinning, setIsSpinning] = useState(false);
  const refreshMenuRef = useRef<HTMLDivElement>(null);
  const currentRangeDays = (Date.parse(`${dateTo}T00:00:00Z`) - Date.parse(`${dateFrom}T00:00:00Z`)) / 86400000;
  const comparisonRangeDays = (Date.parse(`${comparisonTo}T00:00:00Z`) - Date.parse(`${comparisonFrom}T00:00:00Z`)) / 86400000;
  const comparisonRangeIsValid = comparisonPeriod !== "custom"
    || (comparisonFrom <= comparisonTo && comparisonRangeDays === currentRangeDays && comparisonRangeDays < 366);
  const rangeIsValid = dateFrom <= dateTo && currentRangeDays < 366 && comparisonRangeIsValid;
  const defaultPoolReady = accounts.some((account) => account.platform === "mercadolivre" && account.accountType === accountType);
  const awaitingDefaultAccount = !demoMode
    && !accountChosen
    && !accountsQuery.isError
    && (accountsQuery.isLoading || (accountId === "" && defaultPoolReady));

  useEffect(() => {
    if (accountChosen || accountsQuery.isLoading || accountsQuery.isError || accountId !== "") return;
    const pool = accounts.filter((account) => account.platform === "mercadolivre" && account.accountType === accountType);
    const first = pool.find((account) => account.isActive) ?? pool[0];
    if (first) setAccountId(first.id);
  }, [accountChosen, accountsQuery.isLoading, accountsQuery.isError, accounts, accountId, accountType]);

  const queryParams = useMemo(() => ({
    date_from: dateFrom,
    date_to: dateTo,
    comparison_period: comparisonPeriod,
    ...(comparisonPeriod === "custom" ? { comparison_from: comparisonFrom, comparison_to: comparisonTo } : {}),
    ...(accountId ? { account_id: accountId } : {}),
    account_type: accountType,
    listing_status: listingStatus as "all" | "active" | "paused",
    logistic_type: logisticType as "all" | "full" | "flex" | "other",
  }), [dateFrom, dateTo, comparisonPeriod, comparisonFrom, comparisonTo, accountId, accountType, listingStatus, logisticType]);
  const summaryQuery = useGetMarketplaceHealthSummary(queryParams, {
    query: {
      enabled: !demoMode && !accountsQuery.isLoading && rangeIsValid && !awaitingDefaultAccount,
      queryKey: getGetMarketplaceHealthSummaryQueryKey(queryParams),
      staleTime: 5 * 60 * 1000,
      refetchOnWindowFocus: false,
      refetchInterval: autoRefreshMs || false,
      retry: false,
    },
  });
  const opsEnabled = !demoMode && accountType === "owner" && rangeIsValid && !accountsQuery.isLoading && !awaitingDefaultAccount;
  const selectedAccount = accounts.find((account) => account.id === accountId);
  const paretoDays = fullPeriodDays(dateFrom, dateTo);
  const extraCostsPeriodKey = `${dateTo.slice(0, 7)}-01`;
  const dashboardParams = useMemo(() => ({
    ...(accountId ? { account_id: accountId } : {}),
  }), [accountId]);
  const adsParams = useMemo(() => ({
    date_from: dateFrom,
    date_to: dateTo,
    ...(accountId ? { account_id: accountId } : {}),
  }), [dateFrom, dateTo, accountId]);
  const extraCostsParams = useMemo(() => ({
    period_key: extraCostsPeriodKey,
    ...(accountId ? { account_id: accountId } : {}),
  }), [extraCostsPeriodKey, accountId]);
  const criticalParams = useMemo(() => ({
    limit: 10,
    ...(accountId && selectedAccount?.mlNickname ? { store: selectedAccount.mlNickname } : {}),
  }), [accountId, selectedAccount?.mlNickname]);
  const lowStockParams = useMemo(() => ({
    threshold: 5,
    ...(accountId ? { account_id: accountId } : {}),
  }), [accountId]);
  const fullParams = useMemo(() => ({
    account_id: accountId,
    period_days: paretoDays,
  }), [accountId, paretoDays]);
  const liveQueryOptions = {
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false as const,
    refetchInterval: (autoRefreshMs || false) as number | false,
    retry: false as const,
  };
  const dashboardQuery = useGetDashboardSummary(dashboardParams, {
    query: { ...liveQueryOptions, enabled: opsEnabled, queryKey: getGetDashboardSummaryQueryKey(dashboardParams) },
  });
  const adsQuery = useGetAdsOverview(adsParams, {
    query: { ...liveQueryOptions, enabled: opsEnabled, queryKey: getGetAdsOverviewQueryKey(adsParams) },
  });
  const extraCostsQuery = useGetMlExtraCosts(extraCostsParams, {
    query: { ...liveQueryOptions, enabled: opsEnabled, queryKey: getGetMlExtraCostsQueryKey(extraCostsParams) },
  });
  const criticalQuery = useListCriticalAds(criticalParams, {
    query: { ...liveQueryOptions, enabled: opsEnabled, queryKey: getListCriticalAdsQueryKey(criticalParams) },
  });
  const lowStockQuery = useGetLowStockProducts(lowStockParams, {
    query: { ...liveQueryOptions, enabled: opsEnabled, queryKey: getGetLowStockProductsQueryKey(lowStockParams) },
  });
  const fullQuery = useGetFullFamilies(fullParams, {
    query: { ...liveQueryOptions, enabled: opsEnabled && !!accountId, queryKey: getGetFullFamiliesQueryKey(fullParams) },
  });
  const connectQuery = useGetConnectUrl({
    query: { enabled: connectRequested, queryKey: getGetConnectUrlQueryKey(), retry: false },
  });
  const syncMutation = useSyncAccount();
  const consentMutation = useConsentToMarketplaceDiagnostic();
  const revokeMutation = useRevokeMarketplaceDiagnostic();

  useEffect(() => {
    if (connectRequested && connectQuery.data?.url) window.location.assign(connectQuery.data.url);
  }, [connectRequested, connectQuery.data]);

  const view = demoMode ? demoData : summaryQuery.data;
  const showOps = opsEnabled && !accountsQuery.isLoading;
  const spentNoSales = adsQuery.data?.alerts.find((alert) => alert.id === "spent_no_sales");
  const adsReady = adsQuery.data?.available === true;
  const costsReady = extraCostsQuery.data?.available === true;
  const paretoDetail = accountId ? `janela de ${paretoDays} dias` : "Selecione uma conta. Não há cálculo para todas as contas.";
  const actionBandError = dashboardQuery.isError || criticalQuery.isError || lowStockQuery.isError || adsQuery.isError || (!!accountId && fullQuery.isError);
  const moneyBandError = dashboardQuery.isError || adsQuery.isError || extraCostsQuery.isError;
  const marketplaceAccounts = demoMode ? [] : accounts.filter((account) => account.platform === "mercadolivre");
  const filteredAccounts = marketplaceAccounts.filter((account) => account.accountType === accountType);
  const availableForConsent = marketplaceAccounts.filter((account) => account.accountType === "owner" && account.isActive);
  const isLoading = !demoMode && (accountsQuery.isLoading || awaitingDefaultAccount || (rangeIsValid && (summaryQuery.isLoading || summaryQuery.isFetching)));
  const refreshLoading = accountsQuery.isFetching || summaryQuery.isFetching
    || dashboardQuery.isFetching || adsQuery.isFetching || extraCostsQuery.isFetching
    || criticalQuery.isFetching || lowStockQuery.isFetching || fullQuery.isFetching;
  const lastRefreshed = summaryQuery.dataUpdatedAt
    ? new Date(summaryQuery.dataUpdatedAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })
    : null;
  const authRequired = [accountsQuery.error, summaryQuery.error].some((error) =>
    Boolean(error && ((error as { status?: number }).status === 401 || error.message.includes("401"))),
  );

  const applyPreset = (days: number) => {
    setPeriod(`${days}d`);
    setDateFrom(dateAgo(days - 1));
    setDateTo(isoToday());
  };
  const applyToday = () => {
    setPeriod("today");
    setDateFrom(isoToday());
    setDateTo(isoToday());
  };
  const applyMonthPreset = (monthOffset: number) => {
    const range = monthRange(monthOffset);
    setPeriod(monthOffset === 0 ? "current-month" : "previous-month");
    setDateFrom(range.from);
    setDateTo(range.to);
  };
  const handleConsent = () => {
    if (!consentAccountId || !consentChecked) return;
    consentMutation.mutate({ id: consentAccountId, data: { consented: true } }, {
      onSuccess: async () => {
        setConsentAccountId("");
        setConsentChecked(false);
        setAccountType("prospect");
        setActionMessage("Diagnóstico de oportunidade ativado com consentimento.");
        await queryClient.invalidateQueries({ queryKey: getListAccountsQueryKey() });
      },
      onError: () => setActionMessage("Não foi possível registrar o consentimento. Tente novamente."),
    });
  };
  const handleRevoke = () => {
    if (!revokeAccountId) return;
    revokeMutation.mutate({ id: revokeAccountId }, {
      onSuccess: async () => {
        setRevokeAccountId("");
        setAccountChosen(true);
        setAccountId("");
        setActionMessage("Diagnóstico revogado. Os dados locais da conta foram excluídos.");
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: getListAccountsQueryKey() }),
          queryClient.invalidateQueries({ queryKey: getGetMarketplaceHealthSummaryQueryKey(queryParams) }),
        ]);
      },
      onError: () => setActionMessage("Não foi possível revogar o diagnóstico. Tente novamente."),
    });
  };
  const syncAccount = (id: string) => syncMutation.mutate({ id }, {
    onSuccess: async () => {
      setActionMessage("Sincronização iniciada. Os dados serão atualizados após a conclusão.");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getGetMarketplaceHealthSummaryQueryKey(queryParams) }),
        queryClient.invalidateQueries({ queryKey: getListAccountsQueryKey() }),
      ]);
    },
    onError: () => setActionMessage("Falha ao iniciar a sincronização desta conta."),
  });
  const refreshDashboard = async () => {
    setIsSpinning(true);
    const jobs: Promise<unknown>[] = [accountsQuery.refetch(), summaryQuery.refetch()];
    if (opsEnabled) {
      jobs.push(dashboardQuery.refetch(), adsQuery.refetch(), extraCostsQuery.refetch(), criticalQuery.refetch(), lowStockQuery.refetch());
      if (accountId) jobs.push(fullQuery.refetch());
    }
    await Promise.all(jobs);
    window.setTimeout(() => setIsSpinning(false), 600);
  };

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    localStorage.setItem("marketplace-health-dark", String(darkMode));
  }, [darkMode]);

  useEffect(() => {
    if (!refreshMenuOpen) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (refreshMenuRef.current && !refreshMenuRef.current.contains(event.target as Node)) {
        setRefreshMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setRefreshMenuOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [refreshMenuOpen]);

  useEffect(() => {
    const dialogId = consentAccountId ? "consent-dialog" : revokeAccountId ? "revoke-dialog" : "";
    if (!dialogId) return;
    const dialog = document.getElementById(dialogId);
    dialog?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setConsentAccountId("");
        setRevokeAccountId("");
        return;
      }
      if (event.key !== "Tab" || !dialog) return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>("button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled)")];
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [consentAccountId, revokeAccountId]);

  const catalogPercent = view?.catalog.totalListings ? Math.round(view.catalog.activeListings / view.catalog.totalListings * 100) : 0;
  const series = view?.dailySales ?? [];
  const comparisonSeries = view?.comparisonDailySales ?? [];
  const accountSeries = [...(view?.salesByAccount ?? [])].sort((left, right) => right.gmv - left.gmv);
  const snapshotSeries = view?.catalog.snapshots ?? [];
  const chartAxis = "hsl(var(--muted-foreground))";
  const activePercent = view?.catalog.totalListings ? Math.round(view.catalog.activeListings / view.catalog.totalListings * 100) : 0;
  const pausedPercent = view?.catalog.totalListings ? Math.round(view.catalog.pausedListings / view.catalog.totalListings * 100) : 0;
  const fullPercent = view?.catalog.activeListings ? Math.round(view.catalog.fullListings / view.catalog.activeListings * 100) : 0;
  const flexPercent = view?.catalog.activeListings ? Math.round(view.catalog.flexListings / view.catalog.activeListings * 100) : 0;
  const chartSeries = useMemo(() => {
    const grouped = new Map<string, {
      label: string;
      gmv: number;
      comparisonGmv: number | null;
      orders: number;
      units: number;
    }>();

    series.forEach((row, index) => {
      const date = new Date(`${row.date}T00:00:00.000Z`);
      let bucketDate = row.date;
      if (chartGranularity === "week") {
        const day = (date.getUTCDay() + 6) % 7;
        date.setUTCDate(date.getUTCDate() - day);
        bucketDate = date.toISOString().slice(0, 10);
      } else if (chartGranularity === "month") {
        bucketDate = `${row.date.slice(0, 7)}-01`;
      }
      const label = chartGranularity === "month"
        ? new Date(`${bucketDate}T00:00:00.000Z`).toLocaleDateString("pt-BR", { month: "short", year: "2-digit", timeZone: "UTC" }).replace(".", "")
        : shortDate(bucketDate);
      const item = grouped.get(bucketDate) ?? { label, gmv: 0, comparisonGmv: null, orders: 0, units: 0 };
      item.gmv += row.gmv;
      if (comparisonSeries[index]) item.comparisonGmv = (item.comparisonGmv ?? 0) + comparisonSeries[index].gmv;
      item.orders += row.orders;
      item.units += row.units;
      grouped.set(bucketDate, item);
    });
    return [...grouped.values()].map((row) => ({
      ...row,
      gmv: Math.round(row.gmv * 100) / 100,
      comparisonGmv: row.comparisonGmv === null ? null : Math.round(row.comparisonGmv * 100) / 100,
    }));
  }, [series, comparisonSeries, chartGranularity]);
  const hasComparisonLine = comparisonPeriod !== "none" && chartSeries.some((row) => row.comparisonGmv != null);
  const comparisonLegend = comparisonPeriod === "previous"
    ? "Período anterior"
    : comparisonPeriod === "previous_month"
      ? "Mês anterior"
      : comparisonPeriod === "previous_year"
        ? "Ano anterior"
        : "Período comparado";
  const adsKpis = adsQuery.data?.available ? adsQuery.data.kpis : null;
  const adsPreviousKpis = adsQuery.data?.available ? adsQuery.data.previousKpis : null;
  const ctr = adsKpis ? ratio(adsKpis.clicks, adsKpis.impressions) : null;
  const previousCtr = adsPreviousKpis ? ratio(adsPreviousKpis.clicks, adsPreviousKpis.impressions) : null;
  const acos = adsKpis ? ratio(adsKpis.cost, adsKpis.revenue) : null;
  const previousAcos = adsPreviousKpis ? ratio(adsPreviousKpis.cost, adsPreviousKpis.revenue) : null;
  const adsMetricsLoading = adsQuery.isLoading || adsQuery.isError;
  const actionRows = useMemo(() => buildActionRows({
    pendingOrders: dashboardQuery.isSuccess ? finiteNumber(dashboardQuery.data?.pendingOrders) : null,
    unansweredQuestions: dashboardQuery.isSuccess ? finiteNumber(dashboardQuery.data?.unansweredQuestions) : null,
    criticalStockCount: dashboardQuery.isSuccess ? finiteNumber(dashboardQuery.data?.criticalStockCount) : null,
    lowStock: lowStockQuery.isSuccess ? (lowStockQuery.data?.data ?? []) : null,
    lowStockFailed: lowStockQuery.isError,
    criticalAds: criticalQuery.isSuccess ? (criticalQuery.data?.data ?? []) : null,
    criticalAdsTotal: criticalQuery.isSuccess ? finiteNumber(criticalQuery.data?.pagination.total) : null,
    families: fullQuery.isSuccess ? (fullQuery.data?.families ?? []) : null,
    campaigns: adsQuery.isSuccess ? (adsQuery.data?.campaigns ?? []) : null,
    adsReady,
    spentNoSales: spentNoSales ? { quantity: spentNoSales.quantity, cost: spentNoSales.cost } : null,
  }), [
    dashboardQuery.isSuccess,
    dashboardQuery.data,
    lowStockQuery.isSuccess,
    lowStockQuery.isError,
    lowStockQuery.data,
    criticalQuery.isSuccess,
    criticalQuery.data,
    fullQuery.isSuccess,
    fullQuery.data,
    adsQuery.isSuccess,
    adsQuery.data,
    adsReady,
    spentNoSales,
  ]);
  const actionsLoading = showOps && (dashboardQuery.isLoading || criticalQuery.isLoading || lowStockQuery.isLoading || adsQuery.isLoading || (!!accountId && fullQuery.isLoading));

  const comparisonCaption = comparisonPeriod === "none" ? "sem comparação"
    : comparisonPeriod === "previous" ? "vs período anterior"
    : comparisonPeriod === "previous_month" ? "vs mesmo período do mês anterior"
    : comparisonPeriod === "previous_year" ? "vs mesmo período do ano anterior"
    : "vs período personalizado";
  const periodLabel = `${shortDate(dateFrom)} a ${shortDate(dateTo)}`;
  const accountLabel = demoMode
    ? "Conta demonstrativa"
    : accountId
      ? (selectedAccount?.mlNickname || selectedAccount?.amazonStoreName || "Conta selecionada")
      : accountType === "prospect" ? "Todas as oportunidades" : "Todas as contas";
  const listingLabel = listingStatus === "active" ? "Anúncios ativos" : listingStatus === "paused" ? "Anúncios pausados" : "Todos os anúncios";
  const logisticLabel = logisticType === "full" ? "Full" : logisticType === "flex" ? "Flex" : logisticType === "other" ? "Outras logísticas" : "Todas as logísticas";
  const salesComparisonLabel = comparisonPeriod === "none" ? undefined : demoMode ? "vs base sintética" : comparisonCaption;
  const criticalCount = criticalQuery.data ? criticalQuery.data.pagination.total : null;
  const pendingCount = dashboardQuery.data ? dashboardQuery.data.pendingOrders : null;
  const questionCount = dashboardQuery.data ? dashboardQuery.data.unansweredQuestions : null;
  const stockCount = dashboardQuery.data ? dashboardQuery.data.criticalStockCount : null;
  const paretoRiskCount = accountId && fullQuery.data ? fullQuery.data.kpis.paretoAtRiskCount : null;
  const boxCount = accountId && fullQuery.data ? fullQuery.data.kpis.boxLockedCount : null;
  const promoCount = accountId && fullQuery.data ? fullQuery.data.kpis.paretoWithoutPromotionCount : null;
  const adsNoSalesCount = adsReady ? (spentNoSales?.quantity ?? 0) : null;
  const criticalTone = countTone(criticalQuery.isLoading, criticalQuery.isError, criticalCount, "critical");
  const pendingTone = countTone(dashboardQuery.isLoading, dashboardQuery.isError, pendingCount, "attention");
  const questionsTone = countTone(dashboardQuery.isLoading, dashboardQuery.isError, questionCount, "attention");
  const stockTone = countTone(dashboardQuery.isLoading, dashboardQuery.isError, stockCount, "critical");
  const paretoLoading = !!accountId && fullQuery.isLoading;
  const paretoError = !!accountId && fullQuery.isError;
  const paretoRiskTone = countTone(paretoLoading, paretoError, paretoRiskCount, "attention");
  const boxTone = countTone(paretoLoading, paretoError, boxCount, "critical");
  const promoTone = countTone(paretoLoading, paretoError, promoCount, "attention");
  const adsNoSalesTone = countTone(adsQuery.isLoading, adsQuery.isError || (!!adsQuery.data && !adsReady), adsNoSalesCount, "critical");
  const evidence = [
    criticalTone === "critical" ? `${integer(criticalCount ?? 0)} anúncios críticos` : "",
    boxTone === "critical" ? `${integer(boxCount ?? 0)} com caixa travada` : "",
    adsNoSalesTone === "critical" ? `${integer(adsNoSalesCount ?? 0)} Ads sem venda` : "",
    stockTone === "critical" ? `${integer(stockCount ?? 0)} com estoque crítico` : "",
    paretoRiskTone === "attention" ? `${integer(paretoRiskCount ?? 0)} no 80/20 em risco` : "",
    promoTone === "attention" ? `${integer(promoCount ?? 0)} no 80/20 sem promoção` : "",
    pendingTone === "attention" ? `${integer(pendingCount ?? 0)} pedidos pendentes` : "",
    questionsTone === "attention" ? `${integer(questionCount ?? 0)} perguntas sem resposta` : "",
  ].filter(Boolean);
  const failedBits = [
    dashboardQuery.isError ? "pedidos, perguntas e estoque" : "",
    criticalQuery.isError ? "anúncios críticos" : "",
    adsQuery.isError ? "Product Ads" : "",
    accountId && fullQuery.isError ? "80/20 e Full" : "",
    extraCostsQuery.isError ? "custos extras" : "",
  ].filter(Boolean);
  const limitationNotes = [
    !accountId ? "80/20 e Full não verificados sem uma conta" : "",
    adsQuery.data && !adsReady ? "Product Ads indisponível" : "",
    extraCostsQuery.data && !costsReady ? "Custos extras indisponíveis" : "",
  ].filter(Boolean);
  const actionLoading = showOps && [criticalTone, pendingTone, questionsTone, stockTone, paretoRiskTone, boxTone, promoTone, adsNoSalesTone].includes("neutral");
  const headerState: { level: HeaderLevel; label: string; summary: string } = (() => {
    if (demoMode) return { level: "demo", label: "Demonstração", summary: "Números sintéticos, separados das contas conectadas." };
    if (!rangeIsValid) return { level: "attention", label: "Revisar filtros", summary: "Cada intervalo precisa estar em ordem e ter até 366 dias. A comparação personalizada precisa ter a mesma duração." };
    if (isLoading) return { level: "checking", label: "Atualizando", summary: "Lendo catálogo, vendas e alertas." };
    if (authRequired && (summaryQuery.isError || accountsQuery.isError)) return { level: "error", label: "Sessão", summary: "Entre no iHub para ver as contas conectadas." };
    if (summaryQuery.isError || accountsQuery.isError) return { level: "error", label: "Falha", summary: "Os indicadores de saúde não foram carregados." };
    if (filteredAccounts.length === 0) return { level: "info", label: accountType === "owner" ? "Sem contas" : "Sem diagnóstico", summary: accountType === "owner" ? "Conecte uma conta do Mercado Livre para ver o diagnóstico." : "Nenhum diagnóstico de oportunidade ativo." };
    if (!showOps) return { level: "info", label: "Oportunidades", summary: "Diagnóstico somente leitura. Anúncios críticos, 80/20, Ads e custos extras ficam na visão de contas próprias." };
    if (actionLoading) return { level: "checking", label: "Atualizando", summary: "Lendo alertas de ação, Ads e custos." };
    const parts = [...evidence, failedBits.length ? `Não carregou: ${failedBits.join(", ")}` : "", ...limitationNotes].filter(Boolean);
    if ([criticalTone, boxTone, adsNoSalesTone, stockTone].includes("critical")) return { level: "critical", label: "Crítico", summary: parts.join(" · ") };
    if ([paretoRiskTone, promoTone, pendingTone, questionsTone].includes("attention")) return { level: "attention", label: "Atenção", summary: parts.join(" · ") };
    if (failedBits.length) return { level: "partial", label: "Parcial", summary: parts.join(" · ") };
    return { level: "clear", label: "Sem alerta", summary: parts.length ? `Nenhum alerta nos indicadores carregados. ${parts.join(" · ")}` : "Nenhum alerta nos indicadores carregados." };
  })();
  const alertItems: { key: string; testId: string; role: "alert" | "status"; tone: "partial" | "info"; title: string; text: string }[] = [];
  if (showOps && !actionLoading && actionBandError) {
    const missing = [dashboardQuery.isError ? "pedidos, perguntas e estoque" : "", lowStockQuery.isError ? "lista de estoque crítico" : "", criticalQuery.isError ? "anúncios críticos" : "", adsQuery.isError ? "Ads sem venda" : "", accountId && fullQuery.isError ? "80/20 e Full" : ""].filter(Boolean);
    alertItems.push({ key: "action", testId: "status-action-band-error", role: "alert", tone: "partial", title: "Parcial", text: `Não carregou: ${missing.join(", ")}. O resumo de saúde continua disponível.` });
  }
  if (showOps && !actionLoading && moneyBandError) {
    const missing = [dashboardQuery.isError ? "vendas de hoje e do mês" : "", adsQuery.isError ? "Product Ads" : "", extraCostsQuery.isError ? "custos extras" : ""].filter(Boolean);
    alertItems.push({ key: "money", testId: "status-money-band-error", role: "alert", tone: "partial", title: "Parcial", text: `Não carregou: ${missing.join(", ")}. O resumo de saúde continua disponível.` });
  }
  if (showOps && adsQuery.data && !adsReady) {
    alertItems.push({ key: "ads", testId: "status-ads-unavailable", role: "status", tone: "info", title: "Não verificado", text: adsQuery.data.message ?? "Conecte uma conta com Product Ads ativo para ver o desempenho." });
  }
  if (showOps && extraCostsQuery.data && !costsReady) {
    alertItems.push({ key: "costs", testId: "status-extra-costs-unavailable", role: "status", tone: "info", title: "Não verificado", text: extraCostsQuery.data.message ?? "Custos extras indisponíveis neste mês." });
  }
  const headerIcon = headerState.level === "clear" ? <ShieldCheck size={15} aria-hidden />
    : headerState.level === "checking" ? <LoaderCircle size={15} className="spin" aria-hidden />
    : headerState.level === "critical" || headerState.level === "error" ? <CircleAlert size={15} aria-hidden />
    : headerState.level === "demo" ? <Eye size={15} aria-hidden />
    : <AlertTriangle size={15} aria-hidden />;

  return (
    <div className="app-shell min-h-[100dvh]">
      <a className="skip-link" href="#conteudo">Ir para o conteúdo</a>
      <aside className="sidebar" aria-label="Navegação do iHub">
        <div className="brand-lockup">
          <div className="brand-icon"><span>i</span></div>
          <div><strong>ihub</strong><small>workspace</small></div>
        </div>
        <div className="nav-caption">Operação</div>
        <button type="button" className="nav-item selected" aria-current="page" aria-label="Saúde do Marketplace" data-testid="nav-marketplace-health"><LayoutDashboard size={17} /><span>Saúde do Marketplace</span></button>
        <div className="sidebar-rule" />
        <div className="sidebar-bottom">
          <div className="sidebar-status"><span className="live-dot" /><span>Conexões seguras</span></div>
          <p>Dados de contas conectadas ao iHub</p>
        </div>
      </aside>

      <main className="main-area" id="conteudo" tabIndex={-1}>
        <header className="topbar">
          <div className="crumb"><span>iHub</span><span className="crumb-slash">/</span><strong>Saúde do Marketplace</strong></div>
          <div className="topbar-right">
            <span className="workspace-tag"><span className="workspace-dot" /> Workspace</span>
            <div className="profile-chip" aria-label="Perfil do operador">OP</div>
          </div>
        </header>

        <div className="dashboard-wrap page-enter">
          <section className="page-heading">
            <div className="heading-copy">
              <h1 className="font-display">Saúde do Marketplace</h1>
              <p className="heading-sub">Diagnóstico das contas do Mercado Livre conectadas ao iHub.</p>
              <div className="ops-status" role="status" aria-live="polite">
                <span className={`status-pill level-${headerState.level}`}>{headerIcon}{headerState.label}</span>
                <span className="ops-summary">{headerState.summary}</span>
                {lastRefreshed && !demoMode ? <time className="last-refreshed" dateTime={new Date(summaryQuery.dataUpdatedAt).toISOString()}>Atualizado {lastRefreshed}</time> : null}
              </div>
              <p className="context-line">{demoMode ? "O recorte de período, conta e logística não altera estes números sintéticos." : `${periodLabel} · ${accountLabel} · ${listingLabel} · ${logisticLabel} · ${comparisonCaption}`}</p>
            </div>
            <div className="heading-actions print:hidden">
              <button
                type="button"
                className={`demo-toggle ${demoMode ? "demo-on" : ""}`}
                onClick={() => { setDemoMode((active) => !active); setActionMessage(""); }}
                aria-pressed={demoMode}
                data-testid="toggle-demo-mode"
              >
                <span className="demo-led" />{demoMode ? "Demonstração ativa" : "Modo demonstração"}
              </button>
              <div className="refresh-control" ref={refreshMenuRef}>
                <div className="refresh-split">
                  <button onClick={refreshDashboard} disabled={isLoading || demoMode || !rangeIsValid} data-testid="button-refresh-dashboard">
                    <RefreshCw size={14} className={isSpinning || refreshLoading ? "spin" : ""} />Atualizar
                  </button>
                  <button onClick={() => setRefreshMenuOpen((open) => !open)} aria-label="Opções de atualização" aria-expanded={refreshMenuOpen} data-testid="button-open-refresh-menu">
                    <ChevronDown size={14} />
                  </button>
                </div>
                {refreshMenuOpen && (
                  <div className="refresh-menu" role="menu">
                    <div className="refresh-menu-title">Atualização automática</div>
                    {refreshIntervals.map((option) => (
                      <button key={String(option.value)} role="menuitemradio" aria-checked={autoRefreshMs === option.value} onClick={() => { setAutoRefreshMs(option.value); setRefreshMenuOpen(false); }} data-testid={`refresh-option-${option.value || "off"}`}>
                        <span>{option.label}</span>{autoRefreshMs === option.value && <Check size={14} />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button className="header-icon" onClick={() => window.print()} aria-label="Exportar painel em PDF" title="Exportar em PDF" data-testid="button-export-pdf"><Printer size={15} /></button>
              <button className="header-icon" onClick={() => setDarkMode((value) => !value)} aria-label={darkMode ? "Ativar tema claro" : "Ativar tema escuro"} title={darkMode ? "Tema claro" : "Tema escuro"} data-testid="button-toggle-dark-mode">{darkMode ? <Sun size={15} /> : <Moon size={15} />}</button>
              <button className="button-primary" onClick={() => { setConnectRequested(true); setActionMessage(""); }} disabled={connectQuery.isFetching} data-testid="button-connect-account">
                {connectQuery.isFetching ? <LoaderCircle size={16} className="spin" /> : <Link2 size={16} />}
                Conectar conta
              </button>
            </div>
          </section>

          {demoMode && <div className="demo-banner" role="status"><CircleAlert size={16} /><span><strong>Modo de demonstração.</strong> Estes números são sintéticos e ficam separados das contas conectadas.</span><button onClick={() => setDemoMode(false)} aria-label="Fechar modo demonstração"><X size={15} /></button></div>}
          {actionMessage && <div className="notice" role="status"><Check size={15} />{actionMessage}<button onClick={() => setActionMessage("")} aria-label="Fechar aviso"><X size={14} /></button></div>}
          {connectQuery.isError && connectRequested && <div className="notice notice-error" role="alert"><CircleAlert size={15} />Não foi possível iniciar a conexão OAuth do iHub.<button onClick={() => { setConnectRequested(false); setTimeout(() => setConnectRequested(true), 0); }}>Tentar novamente</button></div>}

          <section className="control-row print:hidden" aria-label="Filtros do painel">
            <div className="control-label">Período</div>
            <div className="period-options">
              <button type="button" className={`period-chip ${period === "today" ? "active" : ""}`} aria-pressed={period === "today"} onClick={applyToday} data-testid="filter-period-today">Hoje</button>
              {[7, 30, 90].map((days) => <button type="button" key={days} className={`period-chip ${period === `${days}d` ? "active" : ""}`} aria-pressed={period === `${days}d`} onClick={() => applyPreset(days)} data-testid={`filter-period-${days}`}>{days} dias</button>)}
              <button type="button" className={`period-chip ${period === "current-month" ? "active" : ""}`} aria-pressed={period === "current-month"} onClick={() => applyMonthPreset(0)} data-testid="filter-period-current-month">Mês atual</button>
              <button type="button" className={`period-chip ${period === "previous-month" ? "active" : ""}`} aria-pressed={period === "previous-month"} onClick={() => applyMonthPreset(-1)} data-testid="filter-period-previous-month">Mês anterior</button>
              <div className="date-control"><label htmlFor="date-from">De</label><input id="date-from" type="date" value={dateFrom} onChange={(event) => { setDateFrom(event.target.value); setPeriod("custom"); }} data-testid="input-date-from" /></div>
              <div className="date-control"><label htmlFor="date-to">Até</label><input id="date-to" type="date" value={dateTo} onChange={(event) => { setDateTo(event.target.value); setPeriod("custom"); }} data-testid="input-date-to" /></div>
            </div>
            <div className="filter-divider" />
            <div className="select-control"><label htmlFor="account-type">Visão</label><div className="select-wrap"><select id="account-type" value={accountType} onChange={(event) => {
              const next = event.target.value as "owner" | "prospect";
              const pool = accounts.filter((account) => account.platform === "mercadolivre" && account.accountType === next);
              const first = pool.find((account) => account.isActive) ?? pool[0];
              setAccountType(next);
              setAccountChosen(true);
              setAccountId(first?.id ?? "");
            }} data-testid="select-account-type"><option value="owner">Minhas contas</option><option value="prospect">Oportunidades</option></select><ChevronDown size={14} /></div></div>
            <div className="select-control"><label htmlFor="account-filter">Conta</label><div className="select-wrap"><select id="account-filter" value={accountId} onChange={(event) => { setAccountChosen(true); setAccountId(event.target.value); }} data-testid="select-account-filter"><option value="">Todas as contas</option>{filteredAccounts.map((account) => <option key={account.id} value={account.id}>{account.mlNickname || account.amazonStoreName || account.id}</option>)}</select><ChevronDown size={14} /></div></div>
            <div className="select-control small-select"><label htmlFor="listing-status">Anúncios</label><div className="select-wrap"><select id="listing-status" value={listingStatus} onChange={(event) => setListingStatus(event.target.value)} data-testid="select-listing-status"><option value="all">Todos</option><option value="active">Ativos</option><option value="paused">Pausados</option></select><ChevronDown size={14} /></div></div>
            <div className="select-control small-select"><label htmlFor="logistic-type">Logística</label><div className="select-wrap"><select id="logistic-type" value={logisticType} onChange={(event) => setLogisticType(event.target.value)} data-testid="select-logistic-type"><option value="all">Todas</option><option value="full">Full</option><option value="flex">Flex</option><option value="other">Outras</option></select><ChevronDown size={14} /></div></div>
            <div className="select-control compare-select"><label htmlFor="comparison-period">Comparar com</label><div className="select-wrap"><select id="comparison-period" value={comparisonPeriod} onChange={(event) => setComparisonPeriod(event.target.value as typeof comparisonPeriod)} data-testid="select-comparison-period"><option value="none">Sem comparação</option><option value="previous">Período anterior</option><option value="previous_month">Mesmo período do mês anterior</option><option value="previous_year">Mesmo período do ano anterior</option><option value="custom">Período personalizado</option></select><ChevronDown size={14} /></div></div>
            {comparisonPeriod === "custom" && <><div className="date-control comparison-date"><label htmlFor="comparison-from">Comparação de</label><input id="comparison-from" type="date" value={comparisonFrom} onChange={(event) => setComparisonFrom(event.target.value)} data-testid="input-comparison-from" /></div><div className="date-control comparison-date"><label htmlFor="comparison-to">Até</label><input id="comparison-to" type="date" value={comparisonTo} onChange={(event) => setComparisonTo(event.target.value)} data-testid="input-comparison-to" /></div></>}
          </section>
          {!rangeIsValid && <div className="filter-warning" role="alert" data-testid="status-invalid-date-range"><CircleAlert size={15} aria-hidden />Confira as datas: cada intervalo deve ter até 366 dias; uma comparação personalizada precisa ter a mesma duração.</div>}

          {!rangeIsValid ? <section className="empty-panel filter-empty"><div className="empty-icon"><CircleAlert size={22} /></div><h2>Revise o intervalo selecionado</h2><p>As datas precisam estar em ordem e cobrir no máximo 366 dias.</p></section> : isLoading ? <SkeletonDashboard /> : (summaryQuery.isError || accountsQuery.isError) && !demoMode ? (
            <section className="empty-panel error-panel"><div className="empty-icon"><CircleAlert size={22} /></div><h2>{authRequired ? "Entre no iHub para ver seus dados" : "Não foi possível carregar os indicadores"}</h2><p>{authRequired ? "Use a mesma sessão do iHub para acessar suas contas conectadas." : "Confira sua conexão e tente atualizar os dados."}</p>{authRequired ? <a className="button-primary" href="/auth/login" data-testid="link-login-ihub">Entrar no iHub</a> : <button className="button-secondary" onClick={refreshDashboard} data-testid="button-retry-dashboard"><RefreshCw size={15} />Tentar novamente</button>}</section>
          ) : !view || (!demoMode && filteredAccounts.length === 0) ? (
            <section className="empty-panel"><div className="empty-icon">{accountType === "owner" ? <Store size={23} /> : <Eye size={23} />}</div><h2>{accountType === "owner" ? "Conecte uma conta para começar" : "Nenhum diagnóstico ativo"}</h2><p>{accountType === "owner" ? "O painel mostra a saúde do catálogo e as vendas das contas do Mercado Livre já conectadas ao iHub." : "Para começar, selecione uma conta própria e registre o consentimento explícito para o diagnóstico."}</p>{accountType === "owner" ? <button className="button-primary" onClick={() => setConnectRequested(true)} data-testid="button-connect-empty"><Link2 size={16} />Conectar Mercado Livre</button> : <button className="button-secondary" onClick={() => setAccountType("owner")} data-testid="button-back-to-owner">Voltar para minhas contas</button>}<span className="empty-foot"><ShieldCheck size={14} />A autorização acontece no Mercado Livre. O iHub não pede sua senha.</span></section>
          ) : (
            <>
              {showOps && alertItems.length > 0 && (
                <section className="alert-stack" aria-label="Alertas da consulta">
                  <h2>Alertas</h2>
                  <ul>
                    {alertItems.map((item) => (
                      <li key={item.key} className={`notice notice-${item.tone}`} role={item.role} data-testid={item.testId}>
                        {item.tone === "partial" ? <AlertTriangle size={16} aria-hidden /> : <CircleHelp size={16} aria-hidden />}
                        <span><strong>{item.title}.</strong> {item.text}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {showOps && (
                <section className="kpi-band" aria-label="Ação imediata">
                  <div className="band-block">
                    <div className="band-heading">
                      <h2>O que fazer agora</h2>
                      <p className="band-note">Anúncios críticos, 80/20, caixa travada e Ads sem venda. O número abre a tela dona no iHub.</p>
                    </div>
                    <div className="metric-grid action-grid">
                      <LinkedMetric href="/critical-ads" label="Anúncios críticos" testId="kpi-critical-ads" tone={criticalTone} priority icon={<CircleAlert size={15} />} value={shownCount(criticalTone, criticalCount)} detail="diagnóstico do anúncio" />
                      <LinkedMetric href="/anuncios-full" label="80/20 em risco" testId="kpi-pareto-risk" tone={paretoRiskTone} priority icon={<BarChart3 size={15} />} value={shownCount(paretoRiskTone, paretoRiskCount)} detail={paretoDetail} />
                      <LinkedMetric href="/anuncios-full" label="Caixa travada" testId="kpi-box-locked" tone={boxTone} priority icon={<Lock size={15} />} value={shownCount(boxTone, boxCount)} detail={paretoDetail} />
                      <LinkedMetric href="/anuncios-full" label="80/20 sem promoção" testId="kpi-pareto-no-promo" tone={promoTone} priority icon={<Tag size={15} />} value={shownCount(promoTone, promoCount)} detail={paretoDetail} />
                      <LinkedMetric href="/ads" label="Ads sem venda" testId="kpi-ads-no-sales" tone={adsNoSalesTone} priority icon={<Megaphone size={15} />} value={shownCount(adsNoSalesTone, adsNoSalesCount)} detail={adsQuery.data && !adsReady ? (adsQuery.data.message ?? "Product Ads indisponível") : spentNoSales ? `${brlExact(spentNoSales.cost)} de custo` : "no período selecionado"} />
                    </div>
                    <div className="action-board">
                      <div className="action-glossary">
                        <p><strong>Anúncios críticos</strong> são o diagnóstico do Mercado Livre, o anúncio ativo sem venda há mais de 2 dias e o pausado ou inativo que ainda tem estoque.</p>
                        <p><strong>Estoque crítico</strong> é outra fila: anúncio com alguma quantidade conhecida abaixo de 5. O mesmo anúncio pode estar nas duas listas ou em só uma.</p>
                      </div>
                      {actionRows.length > 0 ? (
                        <div className="action-table">
                          <div className="action-head">
                            <span>Produto ou anúncio</span>
                            <span>Problema</span>
                            <span>Impacto</span>
                            <span>Próxima ação</span>
                          </div>
                          <ol>
                            {actionRows.map((row) => (
                              <li key={row.key}>
                                <a href={row.href} data-testid={`action-row-${row.key}`}>
                                  <span className="action-subject">{row.subject}</span>
                                  <span className="action-problem">{row.problem}</span>
                                  <span className="action-impact">{row.impact}</span>
                                  <span className="action-next">{row.next}</span>
                                </a>
                              </li>
                            ))}
                          </ol>
                        </div>
                      ) : actionsLoading ? null : (
                        <p className="action-empty" data-testid="action-list-empty">Nenhuma ação urgente nesta seleção.</p>
                      )}
                      {actionsLoading && <p className="action-loading">Carregando ações…</p>}
                    </div>
                  </div>
                  <div className="band-block">
                    <div className="band-heading">
                      <h3>Fila operacional</h3>
                      <p className="band-note">Pedidos pendentes, perguntas sem resposta e estoque abaixo de 5.</p>
                    </div>
                    <div className="metric-grid ops-grid">
                      <LinkedMetric href="/orders" label="Pedidos pendentes" testId="kpi-pending-orders" tone={pendingTone} icon={<ShoppingBag size={15} />} value={shownCount(pendingTone, pendingCount)} detail="aguardando ação" />
                      <LinkedMetric href="/questions" label="Perguntas sem resposta" testId="kpi-unanswered-questions" tone={questionsTone} icon={<CircleHelp size={15} />} value={shownCount(questionsTone, questionCount)} detail="perguntas abertas" />
                      <LinkedMetric href="/products" label="Estoque crítico" testId="kpi-critical-stock" tone={stockTone} icon={<Package size={15} />} value={shownCount(stockTone, stockCount)} detail="estoque crítico (< 5)" />
                    </div>
                  </div>
                </section>
              )}

              {showOps && (
                <section className="kpi-band" aria-label="Dinheiro e Product Ads">
                  <div className="band-block">
                    <div className="band-heading">
                      <h2>Product Ads</h2>
                      <p className="band-note">No período selecionado. A variação, quando existe, compara com o período anterior de mesma duração.</p>
                    </div>
                    {adsQuery.data && !adsReady ? (
                      <p className="section-unavailable">Sem números de Product Ads nesta consulta.</p>
                    ) : (
                      <div className="metric-grid money-grid">
                        <MetricCard label="Impressões" value={adsQuery.data?.kpis.impressions ?? 0} loading={adsQuery.isLoading || adsQuery.isError} deltaPct={adsQuery.data?.kpiDeltas.impressions} comparisonLabel="vs período anterior" detail="no período selecionado" />
                        <MetricCard label="Cliques" value={adsQuery.data?.kpis.clicks ?? 0} loading={adsQuery.isLoading || adsQuery.isError} deltaPct={adsQuery.data?.kpiDeltas.clicks} comparisonLabel="vs período anterior" detail="no período selecionado" />
                        <MetricCard label="Gasto Ads" value={adsQuery.data?.kpis.cost ?? 0} loading={adsQuery.isLoading || adsQuery.isError} format="money" deltaPct={adsQuery.data?.kpiDeltas.cost} comparisonLabel="vs período anterior" higherIsBetter={false} detail="no período selecionado" />
                        <MetricCard label="Faturamento Ads" value={adsQuery.data?.kpis.revenue ?? 0} loading={adsQuery.isLoading || adsQuery.isError} format="money" deltaPct={adsQuery.data?.kpiDeltas.revenue} comparisonLabel="vs período anterior" detail="no período selecionado" />
                        <MetricCard label="CPC" value={adsQuery.data?.kpis.cpc ?? 0} loading={adsQuery.isLoading || adsQuery.isError} format="money" deltaPct={adsQuery.data?.kpiDeltas.cpc} comparisonLabel="vs período anterior" higherIsBetter={false} detail="no período selecionado" />
                        <MetricCard label="ROAS" value={adsQuery.data?.kpis.roas ?? 0} loading={adsQuery.isLoading || adsQuery.isError} format="roas" deltaPct={adsQuery.data?.kpiDeltas.roas} comparisonLabel="vs período anterior" detail="no período selecionado" />
                        <MetricCard label="CTR" value={ctr} loading={adsMetricsLoading} missing={!adsMetricsLoading && ctr == null} format="ratio" deltaPct={percentChange(ctr, previousCtr)} comparisonLabel="vs período anterior" detail={!adsMetricsLoading && ctr == null ? "Sem impressões para calcular" : "cliques ÷ impressões"} />
                        <MetricCard label="ACOS" value={acos} loading={adsMetricsLoading} missing={!adsMetricsLoading && acos == null} format="ratio" deltaPct={percentChange(acos, previousAcos)} comparisonLabel="vs período anterior" higherIsBetter={false} detail={!adsMetricsLoading && acos == null ? "Sem faturamento para calcular" : "gasto ÷ faturamento"} />
                      </div>
                    )}
                  </div>
                  <div className="band-block">
                    <div className="band-heading">
                      <h3>Custos extras</h3>
                      <p className="band-note">Mês de {monthLabel(dateTo)}, pelo fim do período selecionado.</p>
                    </div>
                    {extraCostsQuery.data && !costsReady ? (
                      <p className="section-unavailable">Sem custos extras nesta consulta.</p>
                    ) : (
                      <div className="metric-grid costs-grid">
                        <MetricCard label="Product Ads" value={finiteNumber(extraCostsQuery.data?.productAds)} loading={extraCostsQuery.isLoading || extraCostsQuery.isError} format="money" detail={`mês de ${monthLabel(dateTo)}`} />
                        <MetricCard label="Frete Full" value={finiteNumber(extraCostsQuery.data?.fullShipping)} loading={extraCostsQuery.isLoading || extraCostsQuery.isError} format="money" detail={`mês de ${monthLabel(dateTo)}`} />
                        <MetricCard label="Armazenagem" value={finiteNumber(extraCostsQuery.data?.fullStorage)} loading={extraCostsQuery.isLoading || extraCostsQuery.isError} format="money" detail={`mês de ${monthLabel(dateTo)}`} />
                      </div>
                    )}
                  </div>
                  <div className="band-block">
                    <div className="band-heading">
                      <h3>Vendas de hoje e do mês</h3>
                      <p className="band-note">Hoje e o mês calendário em Brasília. Este bloco não segue o período filtrado.</p>
                    </div>
                    <div className="metric-grid sales-grid">
                      <MetricCard label="Pedidos hoje" value={dashboardQuery.data?.ordersToday ?? 0} loading={dashboardQuery.isLoading || dashboardQuery.isError} detail="hoje, horário de Brasília" />
                      <MetricCard label="Vendas hoje" value={dashboardQuery.data?.salesToday ?? 0} loading={dashboardQuery.isLoading || dashboardQuery.isError} format="money" detail="hoje, horário de Brasília" />
                      <MetricCard label="Pedidos no mês" value={dashboardQuery.data?.ordersMonth ?? 0} loading={dashboardQuery.isLoading || dashboardQuery.isError} detail="mês calendário em Brasília" />
                      <MetricCard label="Vendas no mês" value={dashboardQuery.data?.salesMonth ?? 0} loading={dashboardQuery.isLoading || dashboardQuery.isError} format="money" detail="mês calendário em Brasília" />
                    </div>
                  </div>
                </section>
              )}

              <section className="kpi-band" aria-label="Desempenho de vendas">
                <div className="band-heading">
                  <h2>Ritmo de vendas</h2>
                  <p className="band-note">GMV, pedidos, unidades e ticket {demoMode ? "do período demonstrativo" : "no período selecionado"}{salesComparisonLabel ? `. Variação ${salesComparisonLabel}` : ""}.</p>
                </div>
                <div className="metric-grid sales-grid">
                  <MetricCard label="GMV" value={view.sales.gmv} previous={comparisonPeriod === "none" ? undefined : view.previousSales.gmv} format="currency" comparisonLabel={salesComparisonLabel} detail={demoMode ? "período demonstrativo" : "no período selecionado"} />
                  <MetricCard label="Pedidos" value={view.sales.orders} previous={comparisonPeriod === "none" ? undefined : view.previousSales.orders} comparisonLabel={salesComparisonLabel} detail={demoMode ? "período demonstrativo" : "no período selecionado"} />
                  <MetricCard label="Unidades vendidas" value={view.sales.units} previous={comparisonPeriod === "none" ? undefined : view.previousSales.units} comparisonLabel={salesComparisonLabel} detail={demoMode ? "período demonstrativo" : "no período selecionado"} />
                  <MetricCard label="Ticket médio" value={view.sales.averageOrderValue} previous={comparisonPeriod === "none" ? undefined : view.previousSales.averageOrderValue} format="currency" comparisonLabel={salesComparisonLabel} detail={demoMode ? "período demonstrativo" : "no período selecionado"} />
                </div>
                <article className="panel sales-panel">
                  <div className="panel-heading">
                    <div><h3>GMV por {chartGranularity === "day" ? "dia" : chartGranularity === "week" ? "semana" : "mês"}</h3><p>Pedidos pagos ou confirmados no recorte.</p></div>
                    <div className="chart-actions">
                      <div className="select-wrap chart-granularity"><select aria-label="Agrupar vendas por" value={chartGranularity} onChange={(event) => setChartGranularity(event.target.value as typeof chartGranularity)} data-testid="select-chart-granularity"><option value="day">Dia</option><option value="week">Semana</option><option value="month">Mês</option></select><ChevronDown size={13} /></div>
                      {!isLoading && chartSeries.length > 0 && <CSVLink data={chartSeries.map((row) => ({ Período: row.label, GMV: row.gmv, ...(comparisonPeriod !== "none" ? { Comparação: row.comparisonGmv } : {}), Pedidos: row.orders, Unidades: row.units }))} filename={`vendas-${chartGranularity === "day" ? "diarias" : chartGranularity === "week" ? "semanais" : "mensais"}.csv`} separator=";" uFEFF className="chart-export print:hidden" aria-label="Exportar vendas em CSV" data-testid="export-daily-sales-csv"><Download size={14} /></CSVLink>}
                      <div className="chart-total"><small>Total do período</small><strong>{brl(view.sales.gmv)}</strong></div>
                    </div>
                  </div>
                  <div className="chart-wrap" role="img" aria-label={chartSeries.length ? `Gráfico de GMV, total ${brl(view.sales.gmv)}` : "Sem vendas registradas neste período"}>
                    {chartSeries.length ? (
                      <ResponsiveContainer width="100%" height="100%" debounce={0}>
                        <ComposedChart data={chartSeries} margin={{ top: 12, right: 12, left: 0, bottom: 4 }}>
                          <defs><linearGradient id="salesFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--chart-sales)" stopOpacity={0.22} /><stop offset="100%" stopColor="var(--chart-sales)" stopOpacity={0.02} /></linearGradient></defs>
                          <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeDasharray="3 5" />
                          <XAxis dataKey="label" tick={{ fill: chartAxis, fontSize: 12 }} axisLine={false} tickLine={false} minTickGap={28} />
                          <YAxis tickFormatter={(value: number) => value >= 1000 ? `${(value / 1000).toFixed(0)}k` : `${value}`} tick={{ fill: chartAxis, fontSize: 12 }} axisLine={false} tickLine={false} />
                          <Tooltip formatter={(value: number, name: string) => [brl(value), name]} contentStyle={{ borderRadius: 10, border: "1px solid hsl(var(--border))", background: "hsl(var(--card))", color: "hsl(var(--foreground))", fontSize: 13 }} />
                          <Legend wrapperStyle={{ fontSize: 12 }} />
                          <Area type="monotone" dataKey="gmv" name="Período atual" stroke="var(--chart-sales)" strokeWidth={2.5} fill="url(#salesFill)" isAnimationActive={false} activeDot={{ r: 4, fill: "var(--chart-sales)", stroke: "hsl(var(--card))", strokeWidth: 2 }} />
                          {hasComparisonLine && <Line type="monotone" dataKey="comparisonGmv" name={comparisonLegend} stroke="var(--chart-compare)" strokeWidth={2.5} dot={false} isAnimationActive={false} />}
                        </ComposedChart>
                      </ResponsiveContainer>
                    ) : <div className="chart-empty">Sem vendas registradas neste período.</div>}
                  </div>
                  <div className="chart-foot"><span>{demoMode ? (comparisonPeriod === "none" ? "Valores sintéticos, separados das contas conectadas" : "Linha de comparação sintética, separada das contas conectadas") : comparisonPeriod === "none" ? "Valores agregados das contas selecionadas" : hasComparisonLine ? `Comparação: ${comparisonLegend.charAt(0).toLowerCase()}${comparisonLegend.slice(1)}` : "A linha do período anterior não veio nesta resposta."}</span></div>
                </article>
              </section>

              <section className="kpi-band" aria-label="Catálogo">
                <article className="panel catalog-panel">
                  <div className="panel-heading"><div><h2>Catálogo Full e Flex</h2><p>Distribuição dos anúncios conectados no recorte selecionado.</p></div></div>
                  <div className="catalog-layout">
                    <div className="catalog-heroes">
                      <div><span>Full</span><strong>{integer(view.catalog.fullListings)}</strong><small>{fullPercent}% dos ativos</small></div>
                      <div><span>Flex</span><strong>{integer(view.catalog.flexListings)}</strong><small>{flexPercent}% dos ativos</small></div>
                    </div>
                    <div className="catalog-side">
                      <div className="catalog-meter" aria-label={`${catalogPercent}% dos anúncios estão ativos`}><span style={{ width: `${catalogPercent}%` }} /></div>
                      <p className="meter-caption">{catalogPercent}% dos anúncios estão ativos</p>
                      <div className="catalog-breakdown">
                        <div><span className="break-dot active-dot" /><span>Ativos · {activePercent}%</span><strong>{integer(view.catalog.activeListings)}</strong></div>
                        <div><span className="break-dot paused-dot" /><span>Pausados · {pausedPercent}%</span><strong>{integer(view.catalog.pausedListings)}</strong></div>
                        <div><span className="break-dot full-dot" /><span>Full · {fullPercent}% dos ativos</span><strong>{integer(view.catalog.fullListings)}</strong></div>
                        <div><span className="break-dot flex-dot" /><span>Flex · {flexPercent}% dos ativos</span><strong>{integer(view.catalog.flexListings)}</strong></div>
                      </div>
                      <div className="catalog-total"><span>Total de anúncios</span><strong>{integer(view.catalog.totalListings)}</strong></div>
                      <div className="catalog-sku-stats">
                        <div><span>SKUs únicos</span><strong>{integer(view.catalog.uniqueSkus)}</strong></div>
                        <div><span>Anúncios sem SKU</span><strong>{integer(view.catalog.missingSkuListings)}</strong></div>
                        <div><span>Anúncios por SKU, em média</span><strong>{view.catalog.averageListingsPerSku.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}</strong></div>
                      </div>
                    </div>
                  </div>
                </article>
              </section>

              <section className="detail-chart-grid">
                <article className="panel detail-chart-panel">
                  <div className="panel-heading">
                    <div><h2>Vendas por conta</h2><p>GMV no mesmo período selecionado.</p></div>
                    {!isLoading && accountSeries.length > 0 && <CSVLink data={accountSeries.map((row) => ({ Conta: row.accountName, GMV: row.gmv, Pedidos: row.orders, Unidades: row.units }))} filename="vendas-por-conta.csv" separator=";" uFEFF className="chart-export print:hidden" aria-label="Exportar vendas por conta em CSV" data-testid="export-sales-by-account-csv"><Download size={14} /></CSVLink>}
                  </div>
                  <div className="detail-chart-wrap" style={{ height: Math.max(230, accountSeries.length * 42) }} role="img" aria-label={accountSeries.length ? "Gráfico de GMV por conta" : "Sem contas no período selecionado"}>
                    {accountSeries.length ? (
                      <ResponsiveContainer width="100%" height="100%" debounce={0}>
                        <BarChart data={accountSeries} layout="vertical" margin={{ top: 4, right: isMobile ? 88 : 116, left: 8, bottom: 4 }}>
                          <CartesianGrid horizontal={false} stroke="hsl(var(--border))" strokeDasharray="3 5" />
                          <XAxis type="number" tickFormatter={(value: number) => value >= 1000 ? `${(value / 1000).toFixed(0)}k` : `${value}`} tick={{ fill: chartAxis, fontSize: 12 }} axisLine={false} tickLine={false} />
                          <YAxis type="category" dataKey="accountName" width={isMobile ? 84 : 128} tickFormatter={(value: string) => value.length > 16 ? `${value.slice(0, 15)}…` : value} tick={{ fill: chartAxis, fontSize: 12 }} axisLine={false} tickLine={false} />
                          <Tooltip formatter={(value: number) => [brl(value), "GMV"]} contentStyle={{ borderRadius: 10, border: "1px solid hsl(var(--border))", background: "hsl(var(--card))", color: "hsl(var(--foreground))", fontSize: 13 }} />
                          <Bar dataKey="gmv" name="GMV" fill="var(--chart-sales)" radius={[0, 4, 4, 0]} isAnimationActive={false}>
                            <LabelList dataKey="gmv" position="right" formatter={(label: unknown) => (typeof label === "number" ? brl(label) : "")} style={{ fontSize: 12, fontWeight: 650, fill: "currentColor" }} />
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    ) : <div className="chart-empty">Sem contas no período selecionado.</div>}
                  </div>
                  {accountSeries.length > 0 && <div className="account-sales-table">
                    <table>
                      <caption className="sr-only">Vendas por conta no período selecionado</caption>
                      <thead><tr><th>Conta</th><th>GMV</th><th>Pedidos</th><th>Unidades</th></tr></thead>
                      <tbody>{accountSeries.map((row) => <tr key={row.accountId} data-testid={`sales-account-row-${row.accountId}`}><td>{row.accountName}</td><td>{brl(row.gmv)}</td><td>{integer(row.orders)}</td><td>{integer(row.units)}</td></tr>)}</tbody>
                    </table>
                  </div>}
                </article>

                <article className="panel detail-chart-panel">
                  <div className="panel-heading">
                    <div><h2>Histórico do catálogo</h2><p>{view.availability.snapshotHistory ? "Série observada nas consultas deste painel. Não há preenchimento retroativo." : "A série começa no primeiro dia observado. Ainda sem histórico."}</p></div>
                    {!isLoading && snapshotSeries.length > 0 && <CSVLink data={snapshotSeries.map((row) => ({ Data: row.date, Ativos: row.activeListings, Pausados: row.pausedListings, Full: row.fullListings, Flex: row.flexListings }))} filename="historico-catalogo.csv" separator=";" uFEFF className="chart-export print:hidden" aria-label="Exportar histórico do catálogo em CSV" data-testid="export-catalog-history-csv"><Download size={14} /></CSVLink>}
                  </div>
                  <div className="detail-chart-wrap" role="img" aria-label={snapshotSeries.length ? "Histórico de anúncios ativos, pausados, Full e Flex" : "A série histórica começa após o primeiro acesso"}>
                    {snapshotSeries.length ? (
                      <ResponsiveContainer width="100%" height="100%" debounce={0}>
                        <LineChart data={snapshotSeries} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                          <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeDasharray="3 5" />
                          <XAxis dataKey="date" tickFormatter={shortDate} tick={{ fill: chartAxis, fontSize: 12 }} axisLine={false} tickLine={false} minTickGap={24} />
                          <YAxis tick={{ fill: chartAxis, fontSize: 12 }} axisLine={false} tickLine={false} />
                          <Tooltip labelFormatter={(label) => shortDate(String(label))} contentStyle={{ borderRadius: 10, border: "1px solid hsl(var(--border))", background: "hsl(var(--card))", color: "hsl(var(--foreground))", fontSize: 13 }} />
                          <Legend wrapperStyle={{ fontSize: 12 }} />
                          <Line dataKey="activeListings" name="Ativos" stroke="var(--chart-active)" strokeWidth={2} dot={false} isAnimationActive={false} />
                          <Line dataKey="pausedListings" name="Pausados" stroke="var(--chart-paused)" strokeWidth={2} dot={false} isAnimationActive={false} />
                          <Line dataKey="fullListings" name="Full" stroke="var(--chart-full)" strokeWidth={2} dot={false} isAnimationActive={false} />
                          <Line dataKey="flexListings" name="Flex" stroke="var(--chart-flex)" strokeWidth={2} dot={false} isAnimationActive={false} />
                        </LineChart>
                      </ResponsiveContainer>
                    ) : <div className="chart-empty">A série histórica começa após o primeiro acesso.</div>}
                  </div>
                </article>
              </section>

              <section className="lower-grid">
                <article className="panel account-panel">
                  <div className="panel-heading compact-heading"><div><h2>{demoMode ? "Conta demonstrativa" : accountType === "owner" ? "Suas contas" : "Contas de oportunidade"}</h2><p>{demoMode ? "Dados sintéticos, separados das contas conectadas." : accountType === "owner" ? "Contas conectadas ao iHub." : "Diagnósticos somente leitura."}</p></div><span className="count-pill">{demoMode ? "Demonstração" : `${filteredAccounts.length} ${filteredAccounts.length === 1 ? "conta" : "contas"}`}</span></div>
                  {demoMode ? (
                    <div className="account-empty"><span className="empty-mini-icon"><Activity size={17} /></span><div><strong>Vila do Norte · conta sintética</strong><p>Nenhuma conta conectada é exibida ou combinada com estes valores demonstrativos.</p></div></div>
                  ) : accountsQuery.isLoading ? <div className="account-loading"><div className="skeleton-block h-12" /><div className="skeleton-block h-12" /></div> : filteredAccounts.length ? (
                    <div className="account-list">
                      {filteredAccounts.map((account) => {
                        const name = account.mlNickname || account.amazonStoreName || "Conta sem apelido";
                        return (
                          <div className="account-row" key={account.id} data-testid={`account-row-${account.id}`}>
                            <div className="account-monogram">{name.slice(0, 1).toUpperCase()}</div>
                            <div className="account-main"><strong>{name}</strong><span>{account.platform === "mercadolivre" ? "Mercado Livre" : "Amazon"} · {account.accountType === "prospect" ? "Diagnóstico somente leitura" : "Conta própria"}</span></div>
                            <div className="account-sync-state"><span className={`state-dot ${account.isActive ? "is-active" : ""}`} />{account.isActive ? "Conectada" : "Inativa"}</div>
                            <div className="account-last-sync">{account.lastSyncAt ? `Atualizada ${new Date(account.lastSyncAt).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" }).replace(".", "")}` : "Sem sincronização"}</div>
                            {account.accountType === "owner" ? (
                              <button className="icon-action" title="Sincronizar conta" aria-label={`Sincronizar ${name}`} onClick={() => syncAccount(account.id)} disabled={syncMutation.isPending} data-testid={`button-sync-${account.id}`}><RefreshCw size={15} className={syncMutation.isPending ? "spin" : ""} /></button>
                            ) : (
                              <button className="revoke-action" onClick={() => setRevokeAccountId(account.id)} data-testid={`button-revoke-${account.id}`}>Revogar</button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="account-empty"><span className="empty-mini-icon">{accountType === "owner" ? <Store size={17} /> : <Eye size={17} />}</span><div><strong>{accountType === "owner" ? "Nenhuma conta própria conectada" : "Nenhum diagnóstico ativo"}</strong><p>{accountType === "owner" ? "Conecte sua conta pelo fluxo seguro do Mercado Livre." : "Peça consentimento antes de adicionar uma conta de oportunidade."}</p></div></div>
                  )}
                  {accountType === "owner" && availableForConsent.length > 0 && !showProspectPicker && <button className="inline-action" onClick={() => setShowProspectPicker(true)} data-testid="button-open-prospect-consent"><Eye size={15} />Adicionar conta para diagnóstico</button>}
                  {accountType === "owner" && showProspectPicker && availableForConsent.length > 0 && (
                    <div className="prospect-picker">
                      <label htmlFor="prospect-account">Conta conectada autorizada para diagnóstico</label>
                      <div className="picker-row"><select id="prospect-account" value="" onChange={(event) => { setConsentAccountId(event.target.value); setConsentChecked(false); setShowProspectPicker(false); }} data-testid="select-prospect-account"><option value="">Escolha uma conta própria</option>{availableForConsent.map((account) => <option key={account.id} value={account.id}>{account.mlNickname || account.id}</option>)}</select><span><CircleHelp size={14} />A classificação só muda após consentimento explícito.</span><button onClick={() => setShowProspectPicker(false)} aria-label="Cancelar seleção"><X size={14} /></button></div>
                    </div>
                  )}
                </article>

                <article className="panel availability-panel">
                  <div className="panel-heading compact-heading"><div><h2>Limitações dos dados</h2><p>O que a consulta informa, sem estimativa.</p></div><Database size={17} className="coverage-icon" aria-hidden /></div>
                  {([
                    ["Visitas", "Volume de visitas aos anúncios", view.availability.visits],
                    ["Conversão", "Visitas convertidas em pedidos", view.availability.conversionRate],
                    ["Qualidade dos anúncios", "Indicador de qualidade do catálogo", view.availability.listingQuality],
                  ] as const).map(([title, detail, available]) => (
                    <div className="coverage-row" key={title}>
                      <div className="coverage-copy"><strong>{title}</strong><span>{detail}</span></div>
                      <span className={`availability ${available ? "available" : "unavailable"}`}>{available ? <Check size={13} aria-hidden /> : <EyeOff size={13} aria-hidden />}{available ? "Disponível" : "Indisponível"}</span>
                    </div>
                  ))}
                  <div className="coverage-note"><CircleHelp size={14} aria-hidden /><span>Quando a API não envia visitas, conversão ou qualidade, o painel marca o item como indisponível. Esses números não são estimados.</span></div>
                </article>
              </section>
              <footer className="page-footer"><span>Visão somente leitura para indicadores de saúde.</span><span><ShieldCheck size={13} /> Fonte: contas conectadas ao iHub</span></footer>
            </>
          )}
        </div>
      </main>

      {consentAccountId && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setConsentAccountId(""); }}>
          <section className="consent-modal" id="consent-dialog" role="dialog" aria-modal="true" aria-labelledby="consent-title" tabIndex={-1}>
            <button type="button" className="modal-close" onClick={() => setConsentAccountId("")} aria-label="Fechar"><X size={18} /></button>
            <div className="modal-symbol"><Eye size={20} /></div>
            <div className="modal-kicker">Diagnóstico de oportunidade</div>
            <h2 id="consent-title">Confirme o consentimento</h2>
            <p>Você está classificando <strong>{accounts.find((account) => account.id === consentAccountId)?.mlNickname || "esta conta"}</strong> como uma conta de oportunidade. O diagnóstico é somente leitura e seus dados ficam separados das contas próprias.</p>
            <div className="consent-scope"><ShieldCheck size={17} /><span>Revogar o diagnóstico remove esta conta e os dados locais armazenados no iHub.</span></div>
            <label className="consent-check"><input type="checkbox" checked={consentChecked} onChange={(event) => setConsentChecked(event.target.checked)} data-testid="checkbox-explicit-consent" /><span>Tenho autorização explícita para analisar esta conta e concordo com o diagnóstico somente leitura.</span></label>
            <div className="modal-actions"><button type="button" className="button-secondary" onClick={() => setConsentAccountId("")}>Cancelar</button><button type="button" className="button-primary" onClick={handleConsent} disabled={!consentChecked || consentMutation.isPending} data-testid="button-confirm-consent">{consentMutation.isPending ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}Confirmar consentimento</button></div>
          </section>
        </div>
      )}
      {revokeAccountId && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setRevokeAccountId(""); }}>
          <section className="consent-modal revoke-modal" id="revoke-dialog" role="dialog" aria-modal="true" aria-labelledby="revoke-title" tabIndex={-1}>
            <button type="button" className="modal-close" onClick={() => setRevokeAccountId("")} aria-label="Fechar"><X size={18} /></button>
            <div className="modal-symbol danger-symbol"><X size={20} /></div><div className="modal-kicker">Remover diagnóstico</div>
            <h2 id="revoke-title">Revogar e excluir os dados?</h2>
            <p>O iHub vai remover a conta de oportunidade e apagar os dados locais associados a este diagnóstico. A ação não pode ser desfeita.</p>
            <div className="modal-actions"><button type="button" className="button-secondary" onClick={() => setRevokeAccountId("")}>Manter diagnóstico</button><button type="button" className="button-danger" onClick={handleRevoke} disabled={revokeMutation.isPending} data-testid="button-confirm-revoke">{revokeMutation.isPending ? <LoaderCircle size={15} className="spin" /> : null}Revogar e excluir</button></div>
          </section>
        </div>
      )}
    </div>
  );
}
