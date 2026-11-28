import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CSVLink } from "react-csv";
import {
  getGetAdsOverviewQueryKey,
  getGetConnectUrlQueryKey,
  getGetDashboardSummaryQueryKey,
  getGetFullFamiliesQueryKey,
  getGetMarketplaceHealthSummaryQueryKey,
  getGetMlExtraCostsQueryKey,
  getListAccountsQueryKey,
  getListCriticalAdsQueryKey,
  useConsentToMarketplaceDiagnostic,
  useGetAdsOverview,
  useGetConnectUrl,
  useGetDashboardSummary,
  useGetFullFamilies,
  useGetMarketplaceHealthSummary,
  useGetMlExtraCosts,
  useListAccounts,
  useListCriticalAds,
  useRevokeMarketplaceDiagnostic,
  useSyncAccount,
} from "@workspace/api-client-react";
import type { GetFullFamiliesPeriodDays, MarketplaceHealthSummary } from "@workspace/api-client-react";
import {
  Activity,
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
  Moon,
  Printer,
  RefreshCw,
  ShieldCheck,
  Store,
  Sun,
  X,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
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

function formatMetric(value: number, format: "currency" | "money" | "number" | "roas") {
  if (format === "currency") return brl(value);
  if (format === "money") return brlExact(value);
  if (format === "roas") return roasLabel(value);
  return integer(value);
}

function MetricCard({ label, value, previous, format = "number", detail, deltaPct, loading }: {
  label: string;
  value: number;
  previous?: number;
  format?: "currency" | "money" | "number" | "roas";
  detail?: string;
  deltaPct?: number | null;
  loading?: boolean;
}) {
  const computed = previous && previous !== 0 ? ((value - previous) / previous) * 100 : null;
  const delta = deltaPct !== undefined ? deltaPct : computed;
  return (
    <article className="metric-card">
      <div className="metric-top"><span>{label}</span><span className="metric-mark"><Activity size={15} /></span></div>
      <div className="metric-value">{loading ? "—" : formatMetric(value, format)}</div>
      <div className="metric-foot">
        {delta !== null && !loading ? (
          <span className={`delta ${delta >= 0 ? "positive" : "negative"}`}>
            {delta >= 0 ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}
            {Math.abs(delta).toFixed(1).replace(".", ",")}%
          </span>
        ) : null}
        <span>{detail ?? "no período selecionado"}</span>
      </div>
    </article>
  );
}

function LinkedMetric({ href, label, value, detail, loading, testId }: {
  href: string;
  label: string;
  value: string;
  detail: string;
  loading?: boolean;
  testId: string;
}) {
  return (
    <a className="metric-card metric-link" href={href} data-testid={testId}>
      <div className="metric-top"><span>{label}</span><span className="metric-mark"><Activity size={15} /></span></div>
      <div className="metric-value">{loading ? "—" : value}</div>
      <div className="metric-foot"><span>{detail}</span></div>
    </a>
  );
}

function SkeletonDashboard() {
  return (
    <div className="space-y-5" aria-label="Carregando painel">
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
        {[0, 1, 2, 3].map((item) => <div className="skeleton-block h-32" key={item} />)}
      </div>
      <div className="skeleton-block h-80" />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4"><div className="skeleton-block h-56" /><div className="skeleton-block h-56" /></div>
    </div>
  );
}

export default function MarketplaceHealthPage() {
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
      enabled: !demoMode && !accountsQuery.isLoading && rangeIsValid,
      queryKey: getGetMarketplaceHealthSummaryQueryKey(queryParams),
      staleTime: 5 * 60 * 1000,
      refetchOnWindowFocus: false,
      refetchInterval: autoRefreshMs || false,
      retry: false,
    },
  });
  const opsEnabled = !demoMode && accountType === "owner" && rangeIsValid && !accountsQuery.isLoading;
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
    limit: 1,
    ...(accountId && selectedAccount?.mlNickname ? { store: selectedAccount.mlNickname } : {}),
  }), [accountId, selectedAccount?.mlNickname]);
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
  const paretoDetail = accountId ? `janela de ${paretoDays} dias` : "Selecione uma conta";
  const actionBandError = dashboardQuery.isError || criticalQuery.isError || adsQuery.isError || (!!accountId && fullQuery.isError);
  const moneyBandError = dashboardQuery.isError || adsQuery.isError || extraCostsQuery.isError;
  const marketplaceAccounts = demoMode ? [] : accounts.filter((account) => account.platform === "mercadolivre");
  const filteredAccounts = marketplaceAccounts.filter((account) => account.accountType === accountType);
  const availableForConsent = marketplaceAccounts.filter((account) => account.accountType === "owner" && account.isActive);
  const isLoading = !demoMode && (accountsQuery.isLoading || (rangeIsValid && (summaryQuery.isLoading || summaryQuery.isFetching)));
  const refreshLoading = accountsQuery.isFetching || summaryQuery.isFetching
    || dashboardQuery.isFetching || adsQuery.isFetching || extraCostsQuery.isFetching
    || criticalQuery.isFetching || fullQuery.isFetching;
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
      jobs.push(dashboardQuery.refetch(), adsQuery.refetch(), extraCostsQuery.refetch(), criticalQuery.refetch());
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
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [refreshMenuOpen]);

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

  return (
    <div className="app-shell min-h-[100dvh]">
      <aside className="sidebar">
        <div className="brand-lockup">
          <div className="brand-icon"><span>i</span></div>
          <div><strong>ihub</strong><small>workspace</small></div>
        </div>
        <div className="nav-caption">Operação</div>
        <button className="nav-item selected" data-testid="nav-marketplace-health"><LayoutDashboard size={17} /><span>Saúde do marketplace</span></button>
        <div className="sidebar-rule" />
        <div className="sidebar-bottom">
          <div className="sidebar-status"><span className="live-dot" /><span>Conexões seguras</span></div>
          <p>Dados de contas conectadas ao iHub</p>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="crumb"><span>iHub</span><span className="crumb-slash">/</span><strong>Saúde do marketplace</strong></div>
          <div className="topbar-right">
            <span className="workspace-tag"><span className="workspace-dot" /> Workspace</span>
            <div className="profile-chip" aria-label="Perfil do operador">OP</div>
          </div>
        </header>

        <div className="dashboard-wrap page-enter">
          <section className="page-heading">
            <div>
              <div className="eyebrow"><span className="eyebrow-line" /> VISÃO DIÁRIA</div>
              <h1 className="font-display">Saúde do marketplace</h1>
              <p className="heading-sub">Catálogo e vendas, com os dados das suas contas conectadas.</p>
              {lastRefreshed && !demoMode && <p className="last-refreshed">Atualizado {lastRefreshed}</p>}
            </div>
            <div className="heading-actions print:hidden">
              <button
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
              <button className={`period-chip ${period === "today" ? "active" : ""}`} onClick={applyToday} data-testid="filter-period-today">Hoje</button>
              {[7, 30, 90].map((days) => <button key={days} className={`period-chip ${period === `${days}d` ? "active" : ""}`} onClick={() => applyPreset(days)} data-testid={`filter-period-${days}`}>{days} dias</button>)}
              <button className={`period-chip ${period === "current-month" ? "active" : ""}`} onClick={() => applyMonthPreset(0)} data-testid="filter-period-current-month">Mês atual</button>
              <button className={`period-chip ${period === "previous-month" ? "active" : ""}`} onClick={() => applyMonthPreset(-1)} data-testid="filter-period-previous-month">Mês anterior</button>
              <div className="date-control"><label htmlFor="date-from">De</label><input id="date-from" type="date" value={dateFrom} onChange={(event) => { setDateFrom(event.target.value); setPeriod("custom"); }} data-testid="input-date-from" /></div>
              <div className="date-control"><label htmlFor="date-to">Até</label><input id="date-to" type="date" value={dateTo} onChange={(event) => { setDateTo(event.target.value); setPeriod("custom"); }} data-testid="input-date-to" /></div>
            </div>
            <div className="filter-divider" />
            <div className="select-control"><label htmlFor="account-type">Visão</label><div className="select-wrap"><select id="account-type" value={accountType} onChange={(event) => { setAccountType(event.target.value as "owner" | "prospect"); setAccountId(""); }} data-testid="select-account-type"><option value="owner">Minhas contas</option><option value="prospect">Oportunidades</option></select><ChevronDown size={14} /></div></div>
            <div className="select-control"><label htmlFor="account-filter">Conta</label><div className="select-wrap"><select id="account-filter" value={accountId} onChange={(event) => setAccountId(event.target.value)} data-testid="select-account-filter"><option value="">Todas as contas</option>{filteredAccounts.map((account) => <option key={account.id} value={account.id}>{account.mlNickname || account.amazonStoreName || account.id}</option>)}</select><ChevronDown size={14} /></div></div>
            <div className="select-control small-select"><label htmlFor="listing-status">Anúncios</label><div className="select-wrap"><select id="listing-status" value={listingStatus} onChange={(event) => setListingStatus(event.target.value)} data-testid="select-listing-status"><option value="all">Todos</option><option value="active">Ativos</option><option value="paused">Pausados</option></select><ChevronDown size={14} /></div></div>
            <div className="select-control small-select"><label htmlFor="logistic-type">Logística</label><div className="select-wrap"><select id="logistic-type" value={logisticType} onChange={(event) => setLogisticType(event.target.value)} data-testid="select-logistic-type"><option value="all">Todas</option><option value="full">Full</option><option value="flex">Flex</option><option value="other">Outras</option></select><ChevronDown size={14} /></div></div>
            <div className="select-control compare-select"><label htmlFor="comparison-period">Comparar com</label><div className="select-wrap"><select id="comparison-period" value={comparisonPeriod} onChange={(event) => setComparisonPeriod(event.target.value as typeof comparisonPeriod)} data-testid="select-comparison-period"><option value="none">Sem comparação</option><option value="previous">Período anterior</option><option value="previous_month">Mesmo período do mês anterior</option><option value="previous_year">Mesmo período do ano anterior</option><option value="custom">Período personalizado</option></select><ChevronDown size={14} /></div></div>
            {comparisonPeriod === "custom" && <><div className="date-control comparison-date"><label htmlFor="comparison-from">Comparação de</label><input id="comparison-from" type="date" value={comparisonFrom} onChange={(event) => setComparisonFrom(event.target.value)} data-testid="input-comparison-from" /></div><div className="date-control comparison-date"><label htmlFor="comparison-to">Até</label><input id="comparison-to" type="date" value={comparisonTo} onChange={(event) => setComparisonTo(event.target.value)} data-testid="input-comparison-to" /></div></>}
          </section>
          {!rangeIsValid && <div className="filter-warning" role="alert" data-testid="status-invalid-date-range">Confira as datas: cada intervalo deve ter até 366 dias; uma comparação personalizada precisa ter a mesma duração.</div>}

          {!rangeIsValid ? <section className="empty-panel filter-empty"><div className="empty-icon"><CircleAlert size={22} /></div><h2>Revise o intervalo selecionado</h2><p>As datas precisam estar em ordem e cobrir no máximo 366 dias.</p></section> : isLoading ? <SkeletonDashboard /> : (summaryQuery.isError || accountsQuery.isError) && !demoMode ? (
            <section className="empty-panel error-panel"><div className="empty-icon"><CircleAlert size={22} /></div><h2>{authRequired ? "Entre no iHub para ver seus dados" : "Não foi possível carregar os indicadores"}</h2><p>{authRequired ? "Use a mesma sessão do iHub para acessar suas contas conectadas." : "Confira sua conexão e tente atualizar os dados."}</p>{authRequired ? <a className="button-primary" href="/auth/login" data-testid="link-login-ihub">Entrar no iHub</a> : <button className="button-secondary" onClick={refreshDashboard} data-testid="button-retry-dashboard"><RefreshCw size={15} />Tentar novamente</button>}</section>
          ) : !view || (!demoMode && filteredAccounts.length === 0) ? (
            <section className="empty-panel"><div className="empty-icon">{accountType === "owner" ? <Store size={23} /> : <Eye size={23} />}</div><h2>{accountType === "owner" ? "Conecte uma conta para começar" : "Nenhum diagnóstico ativo"}</h2><p>{accountType === "owner" ? "O painel mostra a saúde do catálogo e as vendas das contas do Mercado Livre já conectadas ao iHub." : "Para começar, selecione uma conta própria e registre o consentimento explícito para o diagnóstico."}</p>{accountType === "owner" ? <button className="button-primary" onClick={() => setConnectRequested(true)} data-testid="button-connect-empty"><Link2 size={16} />Conectar Mercado Livre</button> : <button className="button-secondary" onClick={() => setAccountType("owner")} data-testid="button-back-to-owner">Voltar para minhas contas</button>}<span className="empty-foot"><ShieldCheck size={14} />A autorização acontece no Mercado Livre. O iHub não pede sua senha.</span></section>
          ) : (
            <>
              {showOps && (
                <section className="kpi-band" aria-label="Ação imediata">
                  <div className="band-heading">
                    <div className="panel-kicker">AGORA</div>
                    <h2>O que fazer</h2>
                  </div>
                  {actionBandError && <div className="filter-warning" role="alert" data-testid="status-action-band-error">Parte dos indicadores de ação não carregou. O resumo de saúde continua disponível.</div>}
                  <div className="metric-grid">
                    <LinkedMetric href="/orders" label="Pedidos pendentes" testId="kpi-pending-orders" loading={dashboardQuery.isLoading || dashboardQuery.isError} value={integer(dashboardQuery.data?.pendingOrders ?? 0)} detail="aguardando ação" />
                    <LinkedMetric href="/questions" label="Perguntas sem resposta" testId="kpi-unanswered-questions" loading={dashboardQuery.isLoading || dashboardQuery.isError} value={integer(dashboardQuery.data?.unansweredQuestions ?? 0)} detail="perguntas abertas" />
                    <LinkedMetric href="/products" label="Estoque crítico" testId="kpi-critical-stock" loading={dashboardQuery.isLoading || dashboardQuery.isError} value={integer(dashboardQuery.data?.criticalStockCount ?? 0)} detail="estoque crítico (< 5)" />
                    <LinkedMetric href="/critical-ads" label="Anúncios críticos" testId="kpi-critical-ads" loading={criticalQuery.isLoading || criticalQuery.isError} value={integer(criticalQuery.data?.pagination.total ?? 0)} detail="diagnóstico do anúncio" />
                    <LinkedMetric href="/anuncios-full" label="80/20 em risco" testId="kpi-pareto-risk" loading={!!accountId && (fullQuery.isLoading || fullQuery.isError)} value={accountId ? integer(fullQuery.data?.kpis.paretoAtRiskCount ?? 0) : "—"} detail={paretoDetail} />
                    <LinkedMetric href="/anuncios-full" label="Caixa travada" testId="kpi-box-locked" loading={!!accountId && (fullQuery.isLoading || fullQuery.isError)} value={accountId ? integer(fullQuery.data?.kpis.boxLockedCount ?? 0) : "—"} detail={paretoDetail} />
                    <LinkedMetric href="/anuncios-full" label="80/20 sem promoção" testId="kpi-pareto-no-promo" loading={!!accountId && (fullQuery.isLoading || fullQuery.isError)} value={accountId ? integer(fullQuery.data?.kpis.paretoWithoutPromotionCount ?? 0) : "—"} detail={paretoDetail} />
                    <LinkedMetric
                      href="/ads"
                      label="Ads sem venda"
                      testId="kpi-ads-no-sales"
                      loading={adsQuery.isLoading || adsQuery.isError}
                      value={!adsQuery.data || adsReady ? integer(spentNoSales?.quantity ?? 0) : "—"}
                      detail={adsQuery.data && !adsReady ? (adsQuery.data.message ?? "Product Ads indisponível") : spentNoSales ? `${brlExact(spentNoSales.cost)} de custo` : "no período selecionado"}
                    />
                  </div>
                </section>
              )}

              <section className="metric-grid" aria-label="Resumo de vendas">
                <MetricCard label="GMV" value={view.sales.gmv} previous={comparisonPeriod === "none" ? undefined : view.previousSales.gmv} format="currency" />
                <MetricCard label="Pedidos" value={view.sales.orders} previous={comparisonPeriod === "none" ? undefined : view.previousSales.orders} />
                <MetricCard label="Unidades vendidas" value={view.sales.units} previous={comparisonPeriod === "none" ? undefined : view.previousSales.units} />
                <MetricCard label="Ticket médio" value={view.sales.averageOrderValue} previous={comparisonPeriod === "none" ? undefined : view.previousSales.averageOrderValue} format="currency" />
              </section>

              {showOps && (
                <section className="kpi-band" aria-label="Dinheiro">
                  <div className="band-heading">
                    <div className="panel-kicker">DINHEIRO</div>
                    <h2>Hoje, mês e anúncios</h2>
                  </div>
                  {moneyBandError && <div className="filter-warning" role="alert" data-testid="status-money-band-error">Parte dos indicadores de dinheiro não carregou. O resumo de saúde continua disponível.</div>}
                  <div className="metric-grid">
                    <MetricCard label="Pedidos hoje" value={dashboardQuery.data?.ordersToday ?? 0} loading={dashboardQuery.isLoading || dashboardQuery.isError} detail="hoje" />
                    <MetricCard label="Vendas hoje" value={dashboardQuery.data?.salesToday ?? 0} loading={dashboardQuery.isLoading || dashboardQuery.isError} format="money" detail="hoje" />
                    <MetricCard label="Pedidos no mês" value={dashboardQuery.data?.ordersMonth ?? 0} loading={dashboardQuery.isLoading || dashboardQuery.isError} detail="neste mês" />
                    <MetricCard label="Vendas no mês" value={dashboardQuery.data?.salesMonth ?? 0} loading={dashboardQuery.isLoading || dashboardQuery.isError} format="money" detail="neste mês" />
                  </div>
                  {adsQuery.data && !adsReady ? (
                    <div className="filter-warning" role="status" data-testid="status-ads-unavailable">{adsQuery.data.message ?? "Conecte uma conta com Product Ads ativo para ver o desempenho."}</div>
                  ) : (
                    <div className="metric-grid">
                      <MetricCard label="Impressões" value={adsQuery.data?.kpis.impressions ?? 0} loading={adsQuery.isLoading || adsQuery.isError} deltaPct={adsQuery.data?.kpiDeltas.impressions} detail="no período selecionado" />
                      <MetricCard label="Cliques" value={adsQuery.data?.kpis.clicks ?? 0} loading={adsQuery.isLoading || adsQuery.isError} deltaPct={adsQuery.data?.kpiDeltas.clicks} detail="no período selecionado" />
                      <MetricCard label="Gasto Ads" value={adsQuery.data?.kpis.cost ?? 0} loading={adsQuery.isLoading || adsQuery.isError} format="money" deltaPct={adsQuery.data?.kpiDeltas.cost} detail="no período selecionado" />
                      <MetricCard label="Faturamento Ads" value={adsQuery.data?.kpis.revenue ?? 0} loading={adsQuery.isLoading || adsQuery.isError} format="money" deltaPct={adsQuery.data?.kpiDeltas.revenue} detail="no período selecionado" />
                      <MetricCard label="CPC" value={adsQuery.data?.kpis.cpc ?? 0} loading={adsQuery.isLoading || adsQuery.isError} format="money" deltaPct={adsQuery.data?.kpiDeltas.cpc} detail="no período selecionado" />
                      <MetricCard label="ROAS" value={adsQuery.data?.kpis.roas ?? 0} loading={adsQuery.isLoading || adsQuery.isError} format="roas" deltaPct={adsQuery.data?.kpiDeltas.roas} detail="no período selecionado" />
                    </div>
                  )}
                  {extraCostsQuery.data && !costsReady ? (
                    <div className="filter-warning" role="status" data-testid="status-extra-costs-unavailable">{extraCostsQuery.data.message ?? "Custos extras indisponíveis neste mês."}</div>
                  ) : (
                    <div className="metric-grid">
                      <MetricCard label="Product Ads" value={extraCostsQuery.data?.productAds ?? 0} loading={extraCostsQuery.isLoading || extraCostsQuery.isError} format="money" detail={`mês de ${monthLabel(dateTo)}`} />
                      <MetricCard label="Frete Full" value={extraCostsQuery.data?.fullShipping ?? 0} loading={extraCostsQuery.isLoading || extraCostsQuery.isError} format="money" detail={`mês de ${monthLabel(dateTo)}`} />
                      <MetricCard label="Armazenagem" value={extraCostsQuery.data?.fullStorage ?? 0} loading={extraCostsQuery.isLoading || extraCostsQuery.isError} format="money" detail={`mês de ${monthLabel(dateTo)}`} />
                    </div>
                  )}
                </section>
              )}

              <section className="insight-grid">
                <article className="panel sales-panel">
                  <div className="panel-heading">
                    <div><div className="panel-kicker">VENDAS</div><h2>Ritmo de vendas</h2><p>GMV por {chartGranularity === "day" ? "dia" : chartGranularity === "week" ? "semana" : "mês"} no período selecionado</p></div>
                    <div className="chart-actions">
                      <div className="select-wrap chart-granularity"><select aria-label="Agrupar vendas por" value={chartGranularity} onChange={(event) => setChartGranularity(event.target.value as typeof chartGranularity)} data-testid="select-chart-granularity"><option value="day">Dia</option><option value="week">Semana</option><option value="month">Mês</option></select><ChevronDown size={13} /></div>
                      {!isLoading && chartSeries.length > 0 && <CSVLink data={chartSeries.map((row) => ({ Período: row.label, GMV: row.gmv, ...(comparisonPeriod !== "none" ? { Comparação: row.comparisonGmv } : {}), Pedidos: row.orders, Unidades: row.units }))} filename={`vendas-${chartGranularity === "day" ? "diarias" : chartGranularity === "week" ? "semanais" : "mensais"}.csv`} separator=";" uFEFF className="chart-export print:hidden" aria-label="Exportar vendas em CSV" data-testid="export-daily-sales-csv"><Download size={14} /></CSVLink>}
                      <div className="chart-total"><small>Total do período</small><strong>{brl(view.sales.gmv)}</strong></div>
                    </div>
                  </div>
                  <div className="chart-wrap">
                    {chartSeries.length ? (
                      <ResponsiveContainer width="100%" height="100%" debounce={0}>
                        <AreaChart data={chartSeries} margin={{ top: 12, right: 8, left: -12, bottom: 0 }}>
                          <defs><linearGradient id="salesFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#24766d" stopOpacity={0.22} /><stop offset="100%" stopColor="#24766d" stopOpacity={0.01} /></linearGradient></defs>
                          <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeDasharray="3 5" />
                          <XAxis dataKey="label" tick={{ fill: chartAxis, fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={28} />
                          <YAxis tickFormatter={(value: number) => value >= 1000 ? `${(value / 1000).toFixed(0)}k` : `${value}`} tick={{ fill: chartAxis, fontSize: 11 }} axisLine={false} tickLine={false} />
                          <Tooltip formatter={(value: number, name: string) => [brl(value), name]} contentStyle={{ borderRadius: 10, border: "1px solid hsl(var(--border))", background: "hsl(var(--card))", color: "hsl(var(--foreground))", fontSize: 12 }} />
                          <Legend />
                          <Area type="monotone" dataKey="gmv" name="Período atual" stroke="#24766d" strokeWidth={2.5} fill="url(#salesFill)" isAnimationActive={false} activeDot={{ r: 4, fill: "#24766d", stroke: "hsl(var(--card))", strokeWidth: 2 }} />
                          {comparisonPeriod !== "none" && <Line type="monotone" dataKey="comparisonGmv" name="Período comparado" stroke="#d8a548" strokeWidth={2} dot={false} isAnimationActive={false} />}
                        </AreaChart>
                      </ResponsiveContainer>
                    ) : <div className="chart-empty">Sem vendas registradas neste período.</div>}
                  </div>
                  <div className="chart-foot"><span><i className="legend-dot" />GMV</span><span>{comparisonPeriod === "none" ? "Valores agregados das contas selecionadas" : `Comparação: ${comparisonPeriod === "previous" ? "período anterior" : comparisonPeriod === "previous_month" ? "mês anterior" : comparisonPeriod === "previous_year" ? "ano anterior" : "período personalizado"}`}</span></div>
                </article>

                <article className="panel catalog-panel">
                  <div className="panel-heading"><div><div className="panel-kicker">CATÁLOGO</div><h2>Anúncios ativos</h2><p>Distribuição do catálogo conectado</p></div><div className="catalog-icon"><BarChart3 size={17} /></div></div>
                  <div className="catalog-count"><strong>{integer(view.catalog.activeListings)}</strong><span>ativos</span></div>
                  <div className="catalog-meter" aria-label={`${catalogPercent}% de anúncios ativos`}><span style={{ width: `${catalogPercent}%` }} /></div>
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
                </article>
              </section>

              <section className="detail-chart-grid">
                <article className="panel detail-chart-panel">
                  <div className="panel-heading">
                    <div><div className="panel-kicker">CONTAS</div><h2>Vendas por conta</h2><p>GMV no mesmo período selecionado</p></div>
                    {!isLoading && accountSeries.length > 0 && <CSVLink data={accountSeries.map((row) => ({ Conta: row.accountName, GMV: row.gmv, Pedidos: row.orders, Unidades: row.units }))} filename="vendas-por-conta.csv" separator=";" uFEFF className="chart-export print:hidden" aria-label="Exportar vendas por conta em CSV" data-testid="export-sales-by-account-csv"><Download size={14} /></CSVLink>}
                  </div>
                  <div className="detail-chart-wrap">
                    {accountSeries.length ? (
                      <ResponsiveContainer width="100%" height="100%" debounce={0}>
                        <BarChart data={accountSeries} layout="vertical" margin={{ top: 4, right: 18, left: 16, bottom: 4 }}>
                          <CartesianGrid horizontal={false} stroke="hsl(var(--border))" strokeDasharray="3 5" />
                          <XAxis type="number" tickFormatter={(value: number) => value >= 1000 ? `${(value / 1000).toFixed(0)}k` : `${value}`} tick={{ fill: chartAxis, fontSize: 11 }} axisLine={false} tickLine={false} />
                          <YAxis type="category" dataKey="accountName" width={112} tick={{ fill: chartAxis, fontSize: 11 }} axisLine={false} tickLine={false} />
                          <Tooltip formatter={(value: number) => [brl(value), "GMV"]} contentStyle={{ borderRadius: 10, border: "1px solid hsl(var(--border))", background: "hsl(var(--card))", color: "hsl(var(--foreground))", fontSize: 12 }} />
                          <Bar dataKey="gmv" name="GMV" fill="#24766d" radius={[0, 4, 4, 0]} isAnimationActive={false} />
                        </BarChart>
                      </ResponsiveContainer>
                    ) : <div className="chart-empty">Sem contas no período selecionado.</div>}
                  </div>
                  {accountSeries.length > 0 && <div className="account-sales-table">
                    <table>
                      <thead><tr><th>Conta</th><th>GMV</th><th>Pedidos</th><th>Unidades</th></tr></thead>
                      <tbody>{accountSeries.map((row) => <tr key={row.accountId} data-testid={`sales-account-row-${row.accountId}`}><td>{row.accountName}</td><td>{brl(row.gmv)}</td><td>{integer(row.orders)}</td><td>{integer(row.units)}</td></tr>)}</tbody>
                    </table>
                  </div>}
                </article>

                <article className="panel detail-chart-panel">
                  <div className="panel-heading">
                    <div><div className="panel-kicker">EVOLUÇÃO DO CATÁLOGO</div><h2>Histórico diário</h2><p>Fotografias começam no primeiro dia observado</p></div>
                    {!isLoading && snapshotSeries.length > 0 && <CSVLink data={snapshotSeries.map((row) => ({ Data: row.date, Ativos: row.activeListings, Pausados: row.pausedListings, Full: row.fullListings, Flex: row.flexListings }))} filename="historico-catalogo.csv" separator=";" uFEFF className="chart-export print:hidden" aria-label="Exportar histórico do catálogo em CSV" data-testid="export-catalog-history-csv"><Download size={14} /></CSVLink>}
                  </div>
                  <div className="detail-chart-wrap">
                    {snapshotSeries.length ? (
                      <ResponsiveContainer width="100%" height="100%" debounce={0}>
                        <LineChart data={snapshotSeries} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                          <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeDasharray="3 5" />
                          <XAxis dataKey="date" tickFormatter={shortDate} tick={{ fill: chartAxis, fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={24} />
                          <YAxis tick={{ fill: chartAxis, fontSize: 11 }} axisLine={false} tickLine={false} />
                          <Tooltip labelFormatter={(label) => shortDate(String(label))} contentStyle={{ borderRadius: 10, border: "1px solid hsl(var(--border))", background: "hsl(var(--card))", color: "hsl(var(--foreground))", fontSize: 12 }} />
                          <Legend />
                          <Line dataKey="activeListings" name="Ativos" stroke="#24766d" strokeWidth={2} dot={false} isAnimationActive={false} />
                          <Line dataKey="pausedListings" name="Pausados" stroke="#b9a782" strokeWidth={2} dot={false} isAnimationActive={false} />
                          <Line dataKey="fullListings" name="Full" stroke="#d8a548" strokeWidth={2} dot={false} isAnimationActive={false} />
                          <Line dataKey="flexListings" name="Flex" stroke="#699bb2" strokeWidth={2} dot={false} isAnimationActive={false} />
                        </LineChart>
                      </ResponsiveContainer>
                    ) : <div className="chart-empty">A série histórica começa após o primeiro acesso.</div>}
                  </div>
                </article>
              </section>

              <section className="lower-grid">
                <article className="panel account-panel">
                  <div className="panel-heading compact-heading"><div><div className="panel-kicker">{demoMode ? "DADOS SINTÉTICOS" : accountType === "owner" ? "CONTAS CONECTADAS" : "DIAGNÓSTICOS"}</div><h2>{demoMode ? "Conta demonstrativa" : accountType === "owner" ? "Suas contas" : "Contas de oportunidade"}</h2></div><span className="count-pill">{demoMode ? "Demonstração" : `${filteredAccounts.length} ${filteredAccounts.length === 1 ? "conta" : "contas"}`}</span></div>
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
                  <div className="panel-heading compact-heading"><div><div className="panel-kicker">COBERTURA DE DADOS</div><h2>O que está disponível</h2></div><Database size={17} className="coverage-icon" /></div>
                  <div className="coverage-row"><div className="coverage-copy"><strong>Visitas</strong><span>Volume de visitas aos anúncios</span></div><span className="availability unavailable"><EyeOff size={13} />Indisponível</span></div>
                  <div className="coverage-row"><div className="coverage-copy"><strong>Conversão</strong><span>Visitas convertidas em pedidos</span></div><span className="availability unavailable"><EyeOff size={13} />Indisponível</span></div>
                  <div className="coverage-row"><div className="coverage-copy"><strong>Qualidade dos anúncios</strong><span>Indicador de qualidade do catálogo</span></div><span className="availability unavailable"><EyeOff size={13} />Indisponível</span></div>
                  <div className="coverage-note"><CircleHelp size={14} /><span>Esses indicadores não fazem parte dos dados disponíveis. Não são estimados.</span></div>
                </article>
              </section>
              <footer className="page-footer"><span>Visão somente leitura para indicadores de saúde.</span><span><ShieldCheck size={13} /> Fonte: contas conectadas ao iHub</span></footer>
            </>
          )}
        </div>
      </main>

      {consentAccountId && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setConsentAccountId(""); }}>
          <section className="consent-modal" role="dialog" aria-modal="true" aria-labelledby="consent-title">
            <button className="modal-close" onClick={() => setConsentAccountId("")} aria-label="Fechar"><X size={18} /></button>
            <div className="modal-symbol"><Eye size={20} /></div>
            <div className="modal-kicker">DIAGNÓSTICO DE OPORTUNIDADE</div>
            <h2 id="consent-title">Confirme o consentimento</h2>
            <p>Você está classificando <strong>{accounts.find((account) => account.id === consentAccountId)?.mlNickname || "esta conta"}</strong> como uma conta de oportunidade. O diagnóstico é somente leitura e seus dados ficam separados das contas próprias.</p>
            <div className="consent-scope"><ShieldCheck size={17} /><span>Revogar o diagnóstico remove esta conta e os dados locais armazenados no iHub.</span></div>
            <label className="consent-check"><input type="checkbox" checked={consentChecked} onChange={(event) => setConsentChecked(event.target.checked)} data-testid="checkbox-explicit-consent" /><span>Tenho autorização explícita para analisar esta conta e concordo com o diagnóstico somente leitura.</span></label>
            <div className="modal-actions"><button className="button-secondary" onClick={() => setConsentAccountId("")}>Cancelar</button><button className="button-primary" onClick={handleConsent} disabled={!consentChecked || consentMutation.isPending} data-testid="button-confirm-consent">{consentMutation.isPending ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}Confirmar consentimento</button></div>
          </section>
        </div>
      )}
      {revokeAccountId && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setRevokeAccountId(""); }}>
          <section className="consent-modal revoke-modal" role="dialog" aria-modal="true" aria-labelledby="revoke-title">
            <button className="modal-close" onClick={() => setRevokeAccountId("")} aria-label="Fechar"><X size={18} /></button>
            <div className="modal-symbol danger-symbol"><X size={20} /></div><div className="modal-kicker">REMOVER DIAGNÓSTICO</div>
            <h2 id="revoke-title">Revogar e excluir os dados?</h2>
            <p>O iHub vai remover a conta de oportunidade e apagar os dados locais associados a este diagnóstico. A ação não pode ser desfeita.</p>
            <div className="modal-actions"><button className="button-secondary" onClick={() => setRevokeAccountId("")}>Manter diagnóstico</button><button className="button-danger" onClick={handleRevoke} disabled={revokeMutation.isPending} data-testid="button-confirm-revoke">{revokeMutation.isPending ? <LoaderCircle size={15} className="spin" /> : null}Revogar e excluir</button></div>
          </section>
        </div>
      )}
    </div>
  );
}
