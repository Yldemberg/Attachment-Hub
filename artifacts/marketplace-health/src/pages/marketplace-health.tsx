import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CSVLink } from "react-csv";
import {
  getGetAdsOverviewQueryKey,
  getGetConnectUrlQueryKey,
  getGetDashboardSummaryQueryKey,
  getGetFullOverviewQueryKey,
  getGetMarketplaceHealthSignalsQueryKey,
  getGetMarketplaceHealthSummaryQueryKey,
  getGetMlExtraCostsQueryKey,
  getListAccountsQueryKey,
  getListCriticalAdsQueryKey,
  getListFullInboundsQueryKey,
  useConsentToMarketplaceDiagnostic,
  useGetAdsOverview,
  useGetConnectUrl,
  useGetDashboardSummary,
  useGetFullOverview,
  useGetMarketplaceHealthSignals,
  useGetMarketplaceHealthSummary,
  useGetMlExtraCosts,
  useListAccounts,
  useListCriticalAds,
  useListFullInbounds,
  useRevokeMarketplaceDiagnostic,
  useSyncAccount,
} from "@workspace/api-client-react";
import type {
  AdsCampaignRow,
  FullInboundShipment,
  FullOverviewItem,
  MarketplaceHealthSummary,
} from "@workspace/api-client-react";
import { DiagnosisSignals, demoMarketplaceSignals, isMarketplaceSignals } from "@/components/diagnosis-signals";
import {
  CURVE_STATE_LABEL,
  buildCurveRows,
  type CurveInput,
  type CurveState,
} from "@/lib/diagnosis";
import {
  budgetLabel,
  claimAlert,
  percentPoints,
  reputationSentence,
  shipmentAlert,
  strategyLabel,
} from "@/lib/signals-copy";
import {
  Check,
  ChevronDown,
  CircleAlert,
  Download,
  Eye,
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
const shortDate = (date: string) => {
  const [year, month, day] = date.slice(0, 10).split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" }).replace(".", "");
};
const ymdOf = (value: unknown) => {
  if (typeof value === "string") return value.slice(0, 10);
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(value);
    return parts;
  }
  return "";
};
const finiteNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const percentText = (ratioValue: number) =>
  `${(ratioValue * 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
const percentChange = (current: number | null, previous: number | null) => {
  if (current == null || previous == null || previous === 0) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
};
const deltaText = (current: number | null, previous: number | null) => {
  const delta = percentChange(current, previous);
  if (delta == null) return "—";
  const abs = Math.abs(delta).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  if (delta > 0) return `+${abs}%`;
  if (delta < 0) return `−${abs}%`;
  return "0%";
};
const roasText = (cost: number, revenue: number, roas: number) => {
  if (!(cost > 0)) return "—";
  const value = roas > 0 ? roas : revenue / cost;
  return Number.isFinite(value) ? roasLabel(value) : "—";
};
const acosCell = (revenue: number, cost: number, official: number | null | undefined) => {
  if (!(revenue > 0)) return "—";
  if (official != null) return percentPoints(official);
  return percentText(cost / revenue);
};
const ctrCell = (impressions: number, clicks: number, official: number | null | undefined) => {
  if (!(impressions > 0)) return "—";
  if (official != null) return percentPoints(official);
  return percentText(clicks / impressions);
};
const moneyCell = (value: number | null | undefined) => (value == null ? "Indisponível" : brlExact(value));

const demoData: DemoView = {
  period: { dateFrom: dateAgo(29), dateTo: isoToday() },
  accounts: [{ id: "demo-vila", name: "Vila do Norte", accountType: "owner", lastSyncAt: new Date().toISOString() }],
  sales: { gmv: 184730.4, orders: 426, units: 583, averageOrderValue: 433.64 },
  previousSales: { gmv: 162480.2, orders: 391, units: 521, averageOrderValue: 415.55 },
  catalog: {
    activeListings: 1824, pausedListings: 117, fullListings: 642, flexListings: 286, totalListings: 1941,
    uniqueSkus: 1428, averageListingsPerSku: 1.17, missingSkuListings: 83,
    snapshots: Array.from({ length: 12 }, (_, index) => ({
      date: dateAgo((11 - index) * 2),
      activeListings: 1692 + index * 12,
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
  salesByAccount: [{ accountId: "demo-vila", accountName: "Vila do Norte", gmv: 184730.4, orders: 426, units: 583 }],
  availability: { visits: false, conversionRate: false, listingQuality: false, snapshotHistory: true },
};

const demoCurve: CurveInput[] = [
  { id: "demo-bag", name: "Mochila urbana 20 L", sales: 42, stockFull: 0, localStock: null },
  { id: "demo-case", name: "Estojo cinza", sales: 18, stockFull: 6, localStock: null },
  { id: "demo-bottle", name: "Garrafa 500 ml", sales: 11, stockFull: 8, localStock: null },
  { id: "demo-notebook", name: "Caderno A5", sales: 24, stockFull: 90, localStock: null },
  { id: "demo-key", name: "Chaveiro", sales: 1, stockFull: 30, localStock: null },
];

const demoCampaigns: AdsCampaignRow[] = [
  { id: "demo-ads-1", name: "Mochila urbana", accountId: "demo", cost: 210, revenue: 1785, roas: 8.5, clicks: 320, impressions: 8000, cpc: 0.66, unitsQuantity: 40, strategy: "profitability", budget: 80, automaticBudget: false, acosPercent: 11.76, ctrPercent: 4, alertBucket: "on_track" },
  { id: "demo-ads-2", name: "Caderno A5", accountId: "demo", cost: 86.4, revenue: 972, roas: 11.25, clicks: 140, impressions: 4100, cpc: 0.62, unitsQuantity: 18, strategy: "increase", budget: 40, automaticBudget: true, acosPercent: 8.89, ctrPercent: 3.41, alertBucket: "on_track" },
  { id: "demo-ads-3", name: "Kit demonstração", accountId: "demo", cost: 0, revenue: 0, roas: 0, clicks: 12, impressions: 900, cpc: 0, unitsQuantity: null, strategy: null, budget: null, automaticBudget: null, acosPercent: null, ctrPercent: 1.33, alertBucket: "on_track" },
];

function StateSeal({ state }: { state: CurveState }) {
  return <span className={`state-seal state-${state}`}>{CURVE_STATE_LABEL[state]}</span>;
}

function ReportTable({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div className="report-scroll">
      <table className="report-table">
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}

function inboundUnits(shipment: FullInboundShipment): number | null {
  let sum = 0;
  let any = false;
  for (const item of shipment.items ?? []) {
    if (typeof item.quantity === "number" && Number.isFinite(item.quantity)) {
      sum += item.quantity;
      any = true;
    }
  }
  return any ? sum : null;
}

function curveInputsFromOverview(items: FullOverviewItem[]): CurveInput[] {
  return items.map((item, index) => {
    const stockFull = finiteNumber(item.stockFull);
    const local = stockFull === 0 ? finiteNumber(item.localSaleQuantity) : null;
    return {
      id: item.sku || item.productId || item.mlItemId || `sku-${index}`,
      name: item.title?.trim() || item.sku || "Produto sem nome",
      sales: finiteNumber(item.unitsSoldPeriod),
      stockFull,
      localStock: local,
    };
  });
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
  const marketplaceAccounts = demoMode ? [] : accounts.filter((account) => account.platform === "mercadolivre");
  const filteredAccounts = marketplaceAccounts.filter((account) => account.accountType === accountType);
  const fullAccountId = accountId || (filteredAccounts.length === 1 ? filteredAccounts[0].id : "");
  const selectedAccount = accounts.find((account) => account.id === (accountId || fullAccountId));
  const extraCostsPeriodKey = `${dateTo.slice(0, 7)}-01`;
  const dashboardParams = useMemo(() => ({
    platform: "mercadolivre" as const,
    ...(accountId ? { account_id: accountId } : {}),
  }), [accountId]);
  const adsParams = useMemo(() => ({
    date_from: dateFrom,
    date_to: dateTo,
    ...(accountId ? { account_id: accountId } : {}),
  }), [dateFrom, dateTo, accountId]);
  const signalsParams = useMemo(() => ({
    date_from: dateFrom,
    date_to: dateTo,
    account_type: accountType,
    listing_status: listingStatus as "all" | "active" | "paused",
    logistic_type: logisticType as "all" | "full" | "flex" | "other",
    ...(accountId ? { account_id: accountId } : {}),
  }), [dateFrom, dateTo, accountType, listingStatus, logisticType, accountId]);
  const extraCostsParams = useMemo(() => ({
    period_key: extraCostsPeriodKey,
    platform: "mercadolivre" as const,
    ...(accountId ? { account_id: accountId } : {}),
  }), [extraCostsPeriodKey, accountId]);
  const criticalParams = useMemo(() => ({
    limit: 1,
    ...(accountId && selectedAccount?.mlNickname ? { store: selectedAccount.mlNickname } : {}),
  }), [accountId, selectedAccount?.mlNickname]);
  const fullParams = useMemo(() => ({
    account_id: fullAccountId || "pending",
    period_days: 30 as const,
  }), [fullAccountId]);
  const inboundParams = useMemo(() => ({ account_id: fullAccountId || "pending" }), [fullAccountId]);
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
  const signalsQuery = useGetMarketplaceHealthSignals(signalsParams, {
    query: { ...liveQueryOptions, enabled: opsEnabled, queryKey: getGetMarketplaceHealthSignalsQueryKey(signalsParams) },
  });
  const extraCostsQuery = useGetMlExtraCosts(extraCostsParams, {
    query: { ...liveQueryOptions, enabled: opsEnabled, queryKey: getGetMlExtraCostsQueryKey(extraCostsParams) },
  });
  const criticalQuery = useListCriticalAds(criticalParams, {
    query: { ...liveQueryOptions, enabled: opsEnabled, queryKey: getListCriticalAdsQueryKey(criticalParams) },
  });
  const fullQuery = useGetFullOverview(fullParams, {
    query: { ...liveQueryOptions, enabled: opsEnabled && !!fullAccountId, queryKey: getGetFullOverviewQueryKey(fullParams) },
  });
  const inboundQuery = useListFullInbounds(inboundParams, {
    query: { ...liveQueryOptions, enabled: opsEnabled && !!fullAccountId, queryKey: getListFullInboundsQueryKey(inboundParams) },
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

  const summary = summaryQuery.data && typeof summaryQuery.data === "object" && "sales" in summaryQuery.data
    ? summaryQuery.data
    : undefined;
  const view = demoMode ? demoData : summary;
  const showOps = opsEnabled && !accountsQuery.isLoading;
  const adsReady = adsQuery.data?.available === true;
  const costsReady = extraCostsQuery.data?.available === true;
  const availableForConsent = marketplaceAccounts.filter((account) => account.accountType === "owner" && account.isActive);
  const isLoading = !demoMode && (accountsQuery.isLoading || (rangeIsValid && summaryQuery.isLoading && !summaryQuery.data));
  const refreshLoading = accountsQuery.isFetching || summaryQuery.isFetching
    || dashboardQuery.isFetching || adsQuery.isFetching || signalsQuery.isFetching || extraCostsQuery.isFetching
    || criticalQuery.isFetching || fullQuery.isFetching || inboundQuery.isFetching;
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
        setAccountId("");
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
      jobs.push(dashboardQuery.refetch(), adsQuery.refetch(), signalsQuery.refetch(), extraCostsQuery.refetch(), criticalQuery.refetch());
      if (fullAccountId) jobs.push(fullQuery.refetch(), inboundQuery.refetch());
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
      if (refreshMenuRef.current && !refreshMenuRef.current.contains(event.target as Node)) setRefreshMenuOpen(false);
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

  const compare = comparisonPeriod !== "none";
  const comparisonCaption = comparisonPeriod === "none" ? "sem comparação"
    : comparisonPeriod === "previous" ? "vs período anterior"
    : comparisonPeriod === "previous_month" ? "vs mesmo período do mês anterior"
    : comparisonPeriod === "previous_year" ? "vs mesmo período do ano anterior"
    : "vs período personalizado";
  const periodLabel = `${shortDate(dateFrom)} a ${shortDate(dateTo)}`;
  const accountLabel = demoMode
    ? "Conta demonstrativa"
    : accountId
      ? (selectedAccount?.mlNickname || "Conta selecionada")
      : accountType === "prospect" ? "Todas as oportunidades" : "Todas as contas";
  const listingLabel = listingStatus === "active" ? "Anúncios ativos" : listingStatus === "paused" ? "Anúncios pausados" : "Todos os anúncios";
  const logisticLabel = logisticType === "full" ? "Full" : logisticType === "flex" ? "Flex" : logisticType === "other" ? "Outras logísticas" : "Todas as logísticas";
  const curve = useMemo(() => buildCurveRows(demoMode ? demoCurve : curveInputsFromOverview(fullQuery.data?.items ?? []), demoMode || fullQuery.data?.settings.salesPeriodDays === 30), [demoMode, fullQuery.data]);
  const campaigns = demoMode ? demoCampaigns : (adsReady ? adsQuery.data?.campaigns ?? [] : []);
  const showAcos = campaigns.some((campaign) => campaign.revenue > 0);
  const showCtr = campaigns.some((campaign) => campaign.impressions > 0);
  const adsFrom = ymdOf(adsQuery.data?.dateFrom);
  const adsTo = ymdOf(adsQuery.data?.dateTo);
  const adsRequestedFrom = ymdOf(adsQuery.data?.requestedDateFrom);
  const adsRequestedTo = ymdOf(adsQuery.data?.requestedDateTo);
  const adsWindowDiffers = !demoMode && adsReady && !!adsFrom && !!adsTo && (adsFrom !== dateFrom || adsTo !== dateTo);
  const openInbounds = (inboundQuery.data?.data ?? []).filter((shipment) => shipment.status === "planned" || shipment.status === "in_transit");
  const todayInbounds = openInbounds.filter((shipment) => shipment.scheduledDate === isoToday());
  const overdueInbounds = openInbounds.filter((shipment) => shipment.status === "planned" && shipment.scheduledDate < isoToday());
  const todayUnits = todayInbounds.reduce((sum, shipment) => sum + (inboundUnits(shipment) ?? 0), 0);
  const todayUnitsKnown = todayInbounds.every((shipment) => inboundUnits(shipment) != null);
  const accountSeries = [...(view?.salesByAccount ?? [])].sort((left, right) => right.gmv - left.gmv);
  const series = view?.dailySales ?? [];

  const alertSentences: ReactNode[] = [];
  if (demoMode) {
    const demoReplenish = curve.replenishCount ?? 0;
    const demoShip = shipmentAlert(demoMarketplaceSignals.shipments);
    const demoClaim = claimAlert(demoMarketplaceSignals.claims);
    alertSentences.push(
      <span key="demo-rep">{reputationSentence(demoMarketplaceSignals.reputations[0]!)}</span>,
    );
    if (demoShip) alertSentences.push(<span key="demo-ship"><a href="/orders">{demoShip}</a></span>);
    if (demoClaim) alertSentences.push(<span key="demo-claim">{demoClaim}</span>);
    alertSentences.push(
      <span key="demo-q"><a href="/questions"><strong>3</strong> perguntas sem resposta</a>.</span>,
      <span key="demo-c"><a href="/critical-ads"><strong>2</strong> anúncios críticos</a>.</span>,
      <span key="demo-s"><a href="/products"><strong>4</strong> anúncios com estoque abaixo de 5</a>.</span>,
      <span key="demo-f">Full: <a href="/full"><strong>{integer(demoReplenish)}</strong> {demoReplenish === 1 ? "item" : "itens"} para gerir ou repor</a>.</span>,
    );
  } else if (showOps) {
    if (isMarketplaceSignals(signalsQuery.data)) {
      for (const row of signalsQuery.data.reputations) {
        alertSentences.push(<span key={`rep-${row.accountId}`}>{reputationSentence(row)}</span>);
      }
      const ship = shipmentAlert(signalsQuery.data.shipments);
      const claim = claimAlert(signalsQuery.data.claims);
      if (ship) alertSentences.push(<span key="ship"><a href="/orders">{ship}</a></span>);
      if (claim) alertSentences.push(<span key="claims">{claim}</span>);
    }
    if (dashboardQuery.isSuccess && (dashboardQuery.data.unansweredQuestions ?? 0) > 0) {
      const count = dashboardQuery.data.unansweredQuestions;
      alertSentences.push(<span key="questions"><a href="/questions"><strong>{integer(count)}</strong> {count === 1 ? "pergunta sem resposta" : "perguntas sem resposta"}</a>.</span>);
    }
    if (criticalQuery.isSuccess && (criticalQuery.data.pagination?.total ?? 0) > 0) {
      const count = criticalQuery.data.pagination.total;
      alertSentences.push(<span key="critical"><a href="/critical-ads"><strong>{integer(count)}</strong> {count === 1 ? "anúncio crítico" : "anúncios críticos"}</a>.</span>);
    }
    if (dashboardQuery.isSuccess && (dashboardQuery.data.criticalStockCount ?? 0) > 0) {
      const count = dashboardQuery.data.criticalStockCount;
      alertSentences.push(<span key="stock"><a href="/products"><strong>{integer(count)}</strong> {count === 1 ? "anúncio com estoque abaixo de 5" : "anúncios com estoque abaixo de 5"}</a>.</span>);
    }
    if (dashboardQuery.isSuccess && (dashboardQuery.data.pendingOrders ?? 0) > 0) {
      const count = dashboardQuery.data.pendingOrders;
      alertSentences.push(<span key="orders"><a href="/orders"><strong>{integer(count)}</strong> {count === 1 ? "pedido confirmado aguardando ação" : "pedidos confirmados aguardando ação"}</a>.</span>);
    }
    if (fullAccountId && fullQuery.isSuccess && curve.replenishCount != null && curve.replenishCount > 0) {
      alertSentences.push(<span key="full">Full: <a href="/full"><strong>{integer(curve.replenishCount)}</strong> {curve.replenishCount === 1 ? "item para gerir ou repor" : "itens para gerir ou repor"}</a>.</span>);
    }
    if (fullAccountId && inboundQuery.isSuccess && todayInbounds.length > 0) {
      alertSentences.push(
        <span key="today-ship">
          <a href="/full"><strong>{integer(todayInbounds.length)}</strong> {todayInbounds.length === 1 ? "envio Full previsto para hoje" : "envios Full previstos para hoje"}</a>
          {todayUnitsKnown ? <>, somando <strong>{integer(todayUnits)}</strong> {todayUnits === 1 ? "unidade" : "unidades"}</> : null}.
        </span>,
      );
    }
    overdueInbounds.slice(0, 3).forEach((shipment) => {
      const units = inboundUnits(shipment);
      const note = shipment.notes?.trim();
      const shortNote = note && note.length <= 40 ? ` (${note})` : "";
      alertSentences.push(
        <span key={shipment.id}>
          O envio de {shortDate(shipment.scheduledDate)}{shortNote}{units == null ? "" : <> com <strong>{integer(units)}</strong> {units === 1 ? "unidade" : "unidades"}</>} continua por reagendar.
        </span>,
      );
    });
  }
  const alertFailures = [
    showOps && dashboardQuery.isError ? "perguntas, estoque e pedidos" : "",
    showOps && criticalQuery.isError ? "anúncios críticos" : "",
    showOps && !!fullAccountId && fullQuery.isError ? "itens Full" : "",
    showOps && !!fullAccountId && inboundQuery.isError ? "envios Full" : "",
    showOps && (signalsQuery.isError || (signalsQuery.isSuccess && !isMarketplaceSignals(signalsQuery.data))) ? "reputação, envios, reclamações e visitas" : "",
  ].filter(Boolean);

  const salesRows = view ? [
    ["Vendas", view.sales.gmv, view.previousSales.gmv, "money"],
    ["Pedidos", view.sales.orders, view.previousSales.orders, "count"],
    ["Unidades", view.sales.units, view.previousSales.units, "count"],
    ["Ticket médio", view.sales.averageOrderValue, view.previousSales.averageOrderValue, "money"],
  ] as const : [];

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
              <p className="context-line">{demoMode ? "Números sintéticos, separados das contas conectadas." : `${periodLabel} · ${accountLabel} · ${listingLabel} · ${logisticLabel} · ${comparisonCaption}`}</p>
              {lastRefreshed && !demoMode ? <time className="last-refreshed" dateTime={new Date(summaryQuery.dataUpdatedAt).toISOString()}>Atualizado {lastRefreshed}</time> : null}
            </div>
            <div className="heading-actions print:hidden">
              <button type="button" className={`demo-toggle ${demoMode ? "demo-on" : ""}`} onClick={() => { setDemoMode((active) => !active); setActionMessage(""); }} aria-pressed={demoMode} data-testid="toggle-demo-mode">
                <span className="demo-led" />{demoMode ? "Demonstração ativa" : "Modo demonstração"}
              </button>
              <div className="refresh-control" ref={refreshMenuRef}>
                <div className="refresh-split">
                  <button onClick={refreshDashboard} disabled={isLoading || demoMode || !rangeIsValid} data-testid="button-refresh-dashboard">
                    <RefreshCw size={14} className={isSpinning || refreshLoading ? "spin" : ""} />Atualizar
                  </button>
                  <button onClick={() => setRefreshMenuOpen((open) => !open)} aria-label="Opções de atualização" aria-expanded={refreshMenuOpen} data-testid="button-open-refresh-menu"><ChevronDown size={14} /></button>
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
            <div className="select-control"><label htmlFor="account-type">Visão</label><div className="select-wrap"><select id="account-type" value={accountType} onChange={(event) => { setAccountType(event.target.value as "owner" | "prospect"); setAccountId(""); }} data-testid="select-account-type"><option value="owner">Minhas contas</option><option value="prospect">Oportunidades</option></select><ChevronDown size={14} /></div></div>
            <div className="select-control"><label htmlFor="account-filter">Conta</label><div className="select-wrap"><select id="account-filter" value={accountId} onChange={(event) => setAccountId(event.target.value)} data-testid="select-account-filter"><option value="">Todas as contas</option>{filteredAccounts.map((account) => <option key={account.id} value={account.id}>{account.mlNickname || account.amazonStoreName || account.id}</option>)}</select><ChevronDown size={14} /></div></div>
            <div className="select-control small-select"><label htmlFor="listing-status">Anúncios</label><div className="select-wrap"><select id="listing-status" value={listingStatus} onChange={(event) => setListingStatus(event.target.value)} data-testid="select-listing-status"><option value="all">Todos</option><option value="active">Ativos</option><option value="paused">Pausados</option></select><ChevronDown size={14} /></div></div>
            <div className="select-control small-select"><label htmlFor="logistic-type">Logística</label><div className="select-wrap"><select id="logistic-type" value={logisticType} onChange={(event) => setLogisticType(event.target.value)} data-testid="select-logistic-type"><option value="all">Todas</option><option value="full">Full</option><option value="flex">Flex</option><option value="other">Outras</option></select><ChevronDown size={14} /></div></div>
            <div className="select-control compare-select"><label htmlFor="comparison-period">Comparar com</label><div className="select-wrap"><select id="comparison-period" value={comparisonPeriod} onChange={(event) => setComparisonPeriod(event.target.value as typeof comparisonPeriod)} data-testid="select-comparison-period"><option value="none">Sem comparação</option><option value="previous">Período anterior</option><option value="previous_month">Mesmo período do mês anterior</option><option value="previous_year">Mesmo período do ano anterior</option><option value="custom">Período personalizado</option></select><ChevronDown size={14} /></div></div>
            {comparisonPeriod === "custom" && <><div className="date-control comparison-date"><label htmlFor="comparison-from">Comparação de</label><input id="comparison-from" type="date" value={comparisonFrom} onChange={(event) => setComparisonFrom(event.target.value)} data-testid="input-comparison-from" /></div><div className="date-control comparison-date"><label htmlFor="comparison-to">Até</label><input id="comparison-to" type="date" value={comparisonTo} onChange={(event) => setComparisonTo(event.target.value)} data-testid="input-comparison-to" /></div></>}
          </section>
          {!rangeIsValid && <div className="filter-warning" role="alert" data-testid="status-invalid-date-range"><CircleAlert size={15} aria-hidden />Confira as datas: cada intervalo deve ter até 366 dias; uma comparação personalizada precisa ter a mesma duração.</div>}

          {!rangeIsValid ? <section className="empty-panel filter-empty"><div className="empty-icon"><CircleAlert size={22} /></div><h2>Revise o intervalo selecionado</h2><p>As datas precisam estar em ordem e cobrir no máximo 366 dias.</p></section> : isLoading ? (
            <div className="report-loading" aria-busy="true" aria-label="Carregando diagnóstico"><div className="skeleton-block" /><div className="skeleton-block" /><div className="skeleton-block h-28" /></div>
          ) : ((summaryQuery.isError || (summaryQuery.isSuccess && !summary) || accountsQuery.isError) && !demoMode) ? (
            <section className="empty-panel error-panel" data-testid="status-load-error"><div className="empty-icon"><CircleAlert size={22} /></div><h2>{authRequired ? "Entre no iHub para ver seus dados" : "Não foi possível carregar os indicadores"}</h2><p>{authRequired ? "Use a mesma sessão do iHub para acessar suas contas conectadas." : "Confira sua conexão e tente atualizar os dados."}</p>{authRequired ? <a className="button-primary" href="/auth/login" data-testid="link-login-ihub">Entrar no iHub</a> : <button className="button-secondary" onClick={refreshDashboard} data-testid="button-retry-dashboard"><RefreshCw size={15} />Tentar novamente</button>}</section>
          ) : !view || (!demoMode && filteredAccounts.length === 0) ? (
            <section className="empty-panel"><div className="empty-icon">{accountType === "owner" ? <Store size={23} /> : <Eye size={23} />}</div><h2>{accountType === "owner" ? "Conecte uma conta para começar" : "Nenhum diagnóstico ativo"}</h2><p>{accountType === "owner" ? "O diagnóstico mostra vendas, curva A e anúncios das contas do Mercado Livre já conectadas ao iHub." : "Para começar, selecione uma conta própria e registre o consentimento explícito para o diagnóstico."}</p>{accountType === "owner" ? <button className="button-primary" onClick={() => setConnectRequested(true)} data-testid="button-connect-empty"><Link2 size={16} />Conectar Mercado Livre</button> : <button className="button-secondary" onClick={() => { setAccountType("owner"); setAccountId(""); }} data-testid="button-back-to-owner">Voltar para minhas contas</button>}<span className="empty-foot"><ShieldCheck size={14} />A autorização acontece no Mercado Livre. O iHub não pede sua senha.</span></section>
          ) : (
            <div className="report" data-testid="marketplace-diagnosis">
              <section className="report-section" aria-label="Alertas imediatos" data-testid="section-alerts">
                <h2>Alertas imediatos</h2>
                <p className="report-prose">
                  {showOps && (dashboardQuery.isLoading || criticalQuery.isLoading || signalsQuery.isLoading || (!!fullAccountId && (fullQuery.isLoading || inboundQuery.isLoading))) && alertSentences.length === 0
                    ? <span>Lendo a fila de hoje…</span>
                    : alertSentences.length > 0
                      ? alertSentences.map((sentence, index) => <span key={index}>{index > 0 ? " " : null}{sentence}</span>)
                      : <span>{showOps || demoMode ? "Nenhum alerta imediato nesta seleção." : "Alertas de perguntas, anúncios e Full ficam na visão de contas próprias."}</span>}
                  {alertFailures.length > 0 ? <span> Não carregou: {alertFailures.join(", ")}.</span> : null}
                </p>
              </section>

              {!demoMode && showOps && signalsQuery.isLoading ? <p className="report-kicker">Lendo reputação, envios, reclamações e visitas…</p> : null}
              {demoMode ? <DiagnosisSignals ownerView data={demoMarketplaceSignals} /> : null}
              {!demoMode && showOps && isMarketplaceSignals(signalsQuery.data) ? <DiagnosisSignals ownerView data={signalsQuery.data} /> : null}
              {!demoMode && !showOps ? <DiagnosisSignals ownerView={false} data={null} /> : null}
              {!demoMode && showOps && (signalsQuery.isError || (signalsQuery.isSuccess && !isMarketplaceSignals(signalsQuery.data))) ? <p className="report-prose" role="alert">Reputação, envios, reclamações e visitas indisponíveis nesta consulta.</p> : null}

              <section className="report-section" aria-label="Resumo do período" data-testid="section-period">
                <div className="section-tools print:hidden">
                  {series.length > 0 && <CSVLink data={series.map((row) => ({ Data: row.date, GMV: row.gmv, Pedidos: row.orders, Unidades: row.units }))} filename="vendas-diarias.csv" separator=";" uFEFF className="chart-export" aria-label="Exportar vendas em CSV" data-testid="export-daily-sales-csv"><Download size={14} /></CSVLink>}
                </div>
                <h2>Resumo do período</h2>
                <p className="report-kicker">{demoMode ? "Período demonstrativo." : `${periodLabel}, horário de Brasília.`} Pedidos pagos ou confirmados, pela data de fechamento ou, se faltar, de criação. {listingStatus !== "all" || logisticType !== "all" ? "Com filtro de anúncio ou logística, vendas e unidades saem do preço × quantidade desses itens, não do total do pedido." : "Sem esses filtros, a venda é o total do pedido."} {compare ? `Variação ${comparisonCaption}.` : "Sem comparação."}</p>
                <ReportTable caption="Vendas, pedidos, unidades e ticket do período">
                  <thead>
                    <tr>
                      <th>Indicador</th>
                      <th className="num">Período</th>
                      {compare ? <th className="num">Anterior</th> : null}
                      {compare ? <th className="num">Variação</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {salesRows.map(([label, current, previous, kind]) => (
                      <tr key={label}>
                        <td>{label}</td>
                        <td className="num">{kind === "money" ? brlExact(current) : integer(current)}</td>
                        {compare ? <td className="num">{kind === "money" ? brlExact(previous) : integer(previous)}</td> : null}
                        {compare ? <td className="num">{deltaText(current, previous)}</td> : null}
                      </tr>
                    ))}
                  </tbody>
                </ReportTable>
                {accountSeries.length > 1 && (
                  <div className="report-scroll" style={{ marginTop: 18 }}>
                    <div className="section-tools print:hidden">
                      <CSVLink data={accountSeries.map((row) => ({ Conta: row.accountName, GMV: row.gmv, Pedidos: row.orders, Unidades: row.units }))} filename="vendas-por-conta.csv" separator=";" uFEFF className="chart-export" aria-label="Exportar vendas por conta em CSV" data-testid="export-sales-by-account-csv"><Download size={14} /></CSVLink>
                    </div>
                    <table className="report-table">
                      <caption className="sr-only">Vendas por conta no período</caption>
                      <thead><tr><th>Conta</th><th className="num">Vendas</th><th className="num">Pedidos</th><th className="num">Unidades</th></tr></thead>
                      <tbody>{accountSeries.map((row) => <tr key={row.accountId} data-testid={`sales-account-row-${row.accountId}`}><td>{row.accountName}</td><td className="num">{brlExact(row.gmv)}</td><td className="num">{integer(row.orders)}</td><td className="num">{integer(row.units)}</td></tr>)}</tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="report-section" aria-label="Curva A" data-testid="section-curve">
                <h2>Curva A / 80-20 — risco de ruptura</h2>
                <p className="report-kicker">Uma linha por SKU Full, não por anúncio. As vendas são itens de logística Full nos pedidos já sincronizados, exceto cancelados, nos 30 dias anteriores a agora pela data de criação — não é o calendário de São Paulo do resumo. Cobertura = estoque Full ÷ (essas vendas ÷ 30). Crítico até 7 dias ou Full 0 com venda; Atenção 8 a 15; Vigilância 16 a 30; Seguro acima de 30. Parado é estoque Full acima de 20 com até 1 venda.</p>
                {!demoMode && !showOps ? <p className="report-prose">A curva A fica na visão de contas próprias.</p> : null}
                {!demoMode && showOps && !fullAccountId ? <p className="report-prose" data-testid="curve-needs-account">Selecione uma conta. A curva A não soma várias contas.</p> : null}
                {(demoMode || (showOps && !!fullAccountId)) && (demoMode || fullQuery.isSuccess) ? (
                  curve.rows.length > 0 ? (
                    <>
                      <ReportTable caption="Curva A por SKU, vendas de 30 dias, estoque, cobertura e estado">
                        <thead>
                          <tr>
                            <th>Produto</th>
                            <th className="num">Vendas 30d</th>
                            <th className="num">Estoque</th>
                            <th className="num">Cobertura</th>
                            <th>Estado</th>
                          </tr>
                        </thead>
                        <tbody>
                          {curve.rows.map((row) => (
                            <tr key={row.id} data-testid={`curve-row-${row.id}`}>
                              <td className="name">{row.name}</td>
                              <td className="num">{row.salesLabel}</td>
                              <td className="num">{row.stockLabel}</td>
                              <td className="num">{row.coverage}</td>
                              <td><StateSeal state={row.state} /></td>
                            </tr>
                          ))}
                        </tbody>
                      </ReportTable>
                      {curve.hidden > 0 ? <p className="report-note">E mais {integer(curve.hidden)} {curve.hidden === 1 ? "produto" : "produtos"} na mesma ordenação.</p> : null}
                      {!demoMode && fullQuery.data?.settings.salesPeriodDays !== 30 ? <p className="report-note">A API não confirmou a janela de 30 dias. Cobertura e estado ficam indisponíveis.</p> : null}
                    </>
                  ) : <p className="report-prose">Nenhum SKU da curva A nem em risco de ruptura nesta conta.</p>
                ) : null}
                {!demoMode && showOps && !!fullAccountId && fullQuery.isLoading ? <p className="report-kicker">Carregando a curva A…</p> : null}
                {!demoMode && showOps && !!fullAccountId && fullQuery.isError ? <p className="report-prose" role="alert">Curva A indisponível nesta consulta.</p> : null}
              </section>

              <section className="report-section" aria-label="Product Ads" data-testid="section-ads">
                <h2>Product Ads — período</h2>
                <p className="report-kicker">{demoMode ? "Período demonstrativo." : `${periodLabel}.`} Investido, vendas atribuídas e ROAS. ACOS e CTR usam o campo oficial quando a campanha o devolve; sem faturamento ou impressão, a razão fica em branco.</p>
                {!demoMode && !showOps ? <p className="report-prose">Product Ads fica na visão de contas próprias.</p> : null}
                {!demoMode && showOps && adsQuery.isLoading ? <p className="report-kicker">Carregando Product Ads…</p> : null}
                {!demoMode && showOps && adsQuery.isError ? <p className="report-prose" role="alert" data-testid="status-ads-error">Product Ads indisponível nesta consulta.</p> : null}
                {!demoMode && showOps && adsQuery.data && !adsReady ? <p className="report-prose" data-testid="status-ads-unavailable">{adsQuery.data.message ?? "Product Ads indisponível."}</p> : null}
                {(demoMode || (showOps && adsReady)) && (
                  campaigns.length > 0 ? (
                    <ReportTable caption="Campanhas de Product Ads no período">
                      <thead>
                        <tr>
                          <th>Campanha</th>
                          <th className="num">Investido</th>
                          <th className="num">Vendas</th>
                          <th className="num">ROAS</th>
                          {showAcos ? <th className="num">ACOS</th> : null}
                          {showCtr ? <th className="num">CTR</th> : null}
                        </tr>
                      </thead>
                      <tbody>
                        {campaigns.map((campaign) => (
                          <tr key={campaign.id} data-testid={`ads-row-${campaign.id}`}>
                            <td className="name">{campaign.name?.trim() || "Campanha sem nome"}<span className="cell-meta">{strategyLabel(campaign.strategy)} · {budgetLabel(campaign.budget, campaign.automaticBudget)}</span></td>
                            <td className="num">{brlExact(campaign.cost)}</td>
                            <td className="num">{campaign.unitsQuantity == null ? "Indisponível" : integer(campaign.unitsQuantity)}</td>
                            <td className="num">{roasText(campaign.cost, campaign.revenue, campaign.roas)}</td>
                            {showAcos ? <td className="num">{acosCell(campaign.revenue, campaign.cost, campaign.acosPercent)}</td> : null}
                            {showCtr ? <td className="num">{ctrCell(campaign.impressions, campaign.clicks, campaign.ctrPercent)}</td> : null}
                          </tr>
                        ))}
                      </tbody>
                    </ReportTable>
                  ) : <p className="report-prose">Nenhuma campanha com investimento ou venda neste período.</p>
                )}
                {!demoMode && adsReady && adsQuery.data?.dateRangeClipped && adsRequestedFrom && adsRequestedTo ? <p className="report-note">O filtro vai de {shortDate(adsRequestedFrom)} a {shortDate(adsRequestedTo)}. A API de Product Ads aceita no máximo 90 dias: a consulta foi de {shortDate(adsFrom)} a {shortDate(adsTo)}.</p> : null}
                {!demoMode && adsReady && !adsQuery.data?.dateRangeClipped && adsWindowDiffers ? <p className="report-note">A API de Ads devolveu {shortDate(adsFrom)} a {shortDate(adsTo)}, diferente do período filtrado.</p> : null}
                {!demoMode && adsQuery.data?.campaignsTruncated ? <p className="report-note">A lista de campanhas parou em 1.000 linhas. O restante não entra como zero.</p> : null}
              </section>

              <section className="report-section" aria-label="Catálogo e custos extras" data-testid="section-catalog">
                <div className="section-tools print:hidden">
                  {view.catalog.snapshots.length > 0 && <CSVLink data={view.catalog.snapshots.map((row) => ({ Data: row.date, Ativos: row.activeListings, Pausados: row.pausedListings, Full: row.fullListings, Flex: row.flexListings }))} filename="historico-catalogo.csv" separator=";" uFEFF className="chart-export" aria-label="Exportar histórico do catálogo em CSV" data-testid="export-catalog-history-csv"><Download size={14} /></CSVLink>}
                </div>
                <h2>Catálogo Full/Flex e custos extras</h2>
                <p className="report-kicker">Catálogo no recorte de anúncio e logística. Custos extras são do mês de {monthLabel(dateTo)}, não do intervalo filtrado quando ele atravessa dois meses.</p>
                <ReportTable caption="Contagem do catálogo">
                  <thead><tr><th>Catálogo</th><th className="num">Quantidade</th></tr></thead>
                  <tbody>
                    <tr><td>Ativos</td><td className="num">{integer(view.catalog.activeListings)}</td></tr>
                    <tr><td>Pausados</td><td className="num">{integer(view.catalog.pausedListings)}</td></tr>
                    <tr><td>Full</td><td className="num">{integer(view.catalog.fullListings)}</td></tr>
                    <tr><td>Flex</td><td className="num">{integer(view.catalog.flexListings)}</td></tr>
                    <tr><td>Total de anúncios</td><td className="num">{integer(view.catalog.totalListings)}</td></tr>
                    <tr><td>SKUs únicos</td><td className="num">{integer(view.catalog.uniqueSkus)}</td></tr>
                    <tr><td>Anúncios sem SKU</td><td className="num">{integer(view.catalog.missingSkuListings)}</td></tr>
                    <tr><td>Anúncios por SKU, em média</td><td className="num">{view.catalog.averageListingsPerSku.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}</td></tr>
                  </tbody>
                </ReportTable>
                <div style={{ marginTop: 22 }}>
                  {!demoMode && !showOps ? <p className="report-prose">Custos extras ficam na visão de contas próprias.</p> : null}
                  {!demoMode && showOps && extraCostsQuery.isLoading ? <p className="report-kicker">Carregando custos extras…</p> : null}
                  {!demoMode && showOps && extraCostsQuery.isError ? <p className="report-prose" role="alert">Custos extras indisponíveis nesta consulta.</p> : null}
                  {!demoMode && showOps && extraCostsQuery.data && !costsReady ? <p className="report-prose" data-testid="status-extra-costs-unavailable">{extraCostsQuery.data.message ?? "Custos extras indisponíveis neste mês."}</p> : null}
                  {(demoMode || (showOps && costsReady)) && (
                    <ReportTable caption="Custos extras do mês">
                      <thead><tr><th>Custo extra</th><th className="num">Valor</th></tr></thead>
                      <tbody>
                        <tr><td>Product Ads</td><td className="num">{demoMode ? brlExact(296.4) : moneyCell(extraCostsQuery.data?.productAds)}</td></tr>
                        <tr><td>Frete Full</td><td className="num">{demoMode ? brlExact(140) : moneyCell(extraCostsQuery.data?.fullShipping)}</td></tr>
                        <tr><td>Armazenagem</td><td className="num">{demoMode ? brlExact(88.15) : moneyCell(extraCostsQuery.data?.fullStorage)}</td></tr>
                        <tr><td>Total</td><td className="num">{demoMode ? brlExact(524.55) : moneyCell(extraCostsQuery.data?.totalExtraCosts)}</td></tr>
                      </tbody>
                    </ReportTable>
                  )}
                  {!demoMode && costsReady && extraCostsQuery.data?.message ? <p className="report-note">{extraCostsQuery.data.message}</p> : null}
                </div>
              </section>

              <section className="report-section" aria-label="Limitações da API" data-testid="section-limits">
                <h2>Limitações da API</h2>
                <p className="limits-note">
                  O resumo segue o período filtrado em America/Sao_Paulo. A curva A não usa esse calendário: a janela é móvel, pela data de criação do pedido sincronizado.
                  {" "}Visitas vêm de time_window, com atraso de até 48 horas e teto de 150 dias. A taxa de conversão da Central não é calculada a partir delas. Qualidade do anúncio continua sem fonte nesta consulta.
                  {" "}Reclamações abertas e o prazo do vendedor vêm da busca de claims; a devolução só é lida quando a reclamação aponta return. A busca para em 200 por conta e a devolução em 40.
                  {" "}O SLA de despacho vale para envio que não é Full e cuja modalidade já está no pedido. No máximo 40 prazos por abertura, com até 4 leituras simultâneas na API.
                  {" "}Os envios Full citados nos alertas continuam sendo inbounds cadastrados no iHub, no máximo os 30 mais recentes, não a agenda de coleta do Mercado Livre.
                  {" "}Os custos extras são do mês calendário de faturamento. Estoque próprio só aparece quando o Full está em zero e o snapshot traz o saldo local.
                  {" "}Vendas de Ads só entram quando a campanha devolve <span lang="en">units_quantity</span>. Acima de 90 dias, Product Ads consulta os últimos 90. A lista de campanhas para em 1.000 linhas.
                  {view.availability.snapshotHistory ? " O histórico do catálogo começa no primeiro dia em que este painel foi consultado." : ""}
                </p>
              </section>

              <article className="panel account-panel">
                <div className="panel-heading compact-heading"><div><h2>{demoMode ? "Conta demonstrativa" : accountType === "owner" ? "Suas contas" : "Contas de oportunidade"}</h2><p>{demoMode ? "Dados sintéticos, separados das contas conectadas." : accountType === "owner" ? "Contas conectadas ao iHub." : "Diagnósticos somente leitura."}</p></div><span className="count-pill">{demoMode ? "Demonstração" : `${filteredAccounts.length} ${filteredAccounts.length === 1 ? "conta" : "contas"}`}</span></div>
                {demoMode ? (
                  <div className="account-empty"><div><strong>Vila do Norte · conta sintética</strong><p>Nenhuma conta conectada é exibida ou combinada com estes valores demonstrativos.</p></div></div>
                ) : filteredAccounts.length ? (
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
                  <div className="account-empty"><div><strong>{accountType === "owner" ? "Nenhuma conta própria conectada" : "Nenhum diagnóstico ativo"}</strong><p>{accountType === "owner" ? "Conecte sua conta pelo fluxo seguro do Mercado Livre." : "Peça consentimento antes de adicionar uma conta de oportunidade."}</p></div></div>
                )}
                {accountType === "owner" && availableForConsent.length > 0 && !showProspectPicker && <button className="inline-action" onClick={() => setShowProspectPicker(true)} data-testid="button-open-prospect-consent"><Eye size={15} />Adicionar conta para diagnóstico</button>}
                {accountType === "owner" && showProspectPicker && availableForConsent.length > 0 && (
                  <div className="prospect-picker">
                    <label htmlFor="prospect-account">Conta conectada autorizada para diagnóstico</label>
                    <div className="picker-row"><select id="prospect-account" value="" onChange={(event) => { setConsentAccountId(event.target.value); setConsentChecked(false); setShowProspectPicker(false); }} data-testid="select-prospect-account"><option value="">Escolha uma conta própria</option>{availableForConsent.map((account) => <option key={account.id} value={account.id}>{account.mlNickname || account.id}</option>)}</select><span>A classificação só muda após consentimento explícito.</span><button onClick={() => setShowProspectPicker(false)} aria-label="Cancelar seleção"><X size={14} /></button></div>
                  </div>
                )}
              </article>
              <footer className="page-footer"><span>Visão somente leitura para indicadores de saúde.</span><span><ShieldCheck size={13} /> Fonte: contas conectadas ao iHub</span></footer>
            </div>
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
