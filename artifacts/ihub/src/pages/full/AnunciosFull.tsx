import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "wouter";
import {
  useListAccounts,
  useGetFullFamilies,
  getGetFullFamiliesQueryKey,
  GetFullFamiliesStatus,
  GetFullFamiliesPeriodDays,
  GetFullFamiliesFocus,
  FullFamilyVariationSalesSource,
  type FullFamilyCard,
  type FullFamilyVariation,
  type FullSkuStatus,
  type GetFullFamiliesParams,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Boxes, Loader2, Package, Search } from "lucide-react";
import { cn, stockColor } from "@/lib/utils";

type StatusFilter = "all" | FullSkuStatus;
type FocusFilter = "all" | "pareto_risk" | "box_locked" | "pareto_no_promo";

const STATUS_LABEL: Record<FullSkuStatus, string> = {
  ruptura: "Ruptura",
  critico: "Crítico",
  saudavel: "Saudável",
  parado: "Parado",
};

function toStatus(status: StatusFilter) {
  if (status === "ruptura") return GetFullFamiliesStatus.ruptura;
  if (status === "critico") return GetFullFamiliesStatus.critico;
  if (status === "saudavel") return GetFullFamiliesStatus.saudavel;
  if (status === "parado") return GetFullFamiliesStatus.parado;
  return GetFullFamiliesStatus.all;
}

function toPeriod(n: number) {
  if (n === 7) return GetFullFamiliesPeriodDays.NUMBER_7;
  if (n === 15) return GetFullFamiliesPeriodDays.NUMBER_15;
  if (n === 60) return GetFullFamiliesPeriodDays.NUMBER_60;
  return GetFullFamiliesPeriodDays.NUMBER_30;
}

function toFocus(focus: FocusFilter) {
  if (focus === "pareto_risk") return GetFullFamiliesFocus.pareto_risk;
  if (focus === "box_locked") return GetFullFamiliesFocus.box_locked;
  if (focus === "pareto_no_promo") return GetFullFamiliesFocus.pareto_no_promo;
  return GetFullFamiliesFocus.all;
}

function statusBadgeClass(status: FullSkuStatus): string {
  switch (status) {
    case "ruptura":
      return "bg-red-50 text-red-700 border-red-200";
    case "critico":
      return "bg-amber-50 text-amber-800 border-amber-200";
    case "parado":
      return "bg-slate-100 text-slate-600 border-slate-200";
    default:
      return "bg-emerald-50 text-emerald-700 border-emerald-200";
  }
}

function formatCoverage(days: number | null | undefined): string {
  if (days == null) return "—";
  if (days >= 100) return `${Math.round(days)}d`;
  return `${days.toFixed(1)}d`;
}

function formatSendBy(ymd: string | null | undefined): string {
  if (!ymd) return "—";
  const [y, m, d] = ymd.split("-");
  if (!y || !m || !d) return ymd;
  return `${d}/${m}/${y}`;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="text-sm font-medium text-foreground mt-0.5 break-words">{children}</div>
    </div>
  );
}

function VariationBlock({
  variation,
  accountId,
}: {
  variation: FullFamilyVariation;
  accountId: string;
}) {
  const lifetime = variation.salesSource === FullFamilyVariationSalesSource.lifetime;
  const promoText =
    variation.promotions.length > 0
      ? variation.promotions
      : variation.onPromotion
        ? "Em promoção"
        : "Sem promoção";

  return (
    <section
      className={cn(
        "rounded-xl border p-4 sm:p-5 space-y-4",
        variation.isTopSeller ? "border-primary/50 bg-primary/5" : "border-border bg-background",
      )}
    >
      <div className="flex items-start gap-4">
        {variation.thumbnail ? (
          <img
            src={variation.thumbnail}
            alt=""
            className="w-20 h-20 rounded-lg object-cover flex-shrink-0 bg-muted"
          />
        ) : (
          <div className="w-20 h-20 rounded-lg bg-muted flex items-center justify-center flex-shrink-0">
            <Package className="w-7 h-7 text-muted-foreground" />
          </div>
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to={`/products/${variation.productId}`}
              className="text-base font-semibold text-foreground hover:underline leading-snug"
            >
              {variation.label}
            </Link>
            {variation.isTopSeller ? (
              <span className="text-xs font-medium text-primary bg-primary/10 border border-primary/20 rounded px-2 py-0.5">
                Mais vende
              </span>
            ) : null}
          </div>
          <p className="text-sm text-muted-foreground">
            {variation.sku ? <span className="font-mono">{variation.sku}</span> : "Sem SKU"}
            {variation.mlItemId ? <span> · {variation.mlItemId}</span> : null}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Fact label="Vendas no período">
          {lifetime ? `${variation.unitsSold} un. acumuladas` : `${variation.unitsSold} un.`}
        </Fact>
        <Fact label="Parte da família">
          {variation.salesSharePct != null ? `${variation.salesSharePct}%` : "—"}
        </Fact>
        <Fact label="Estoque Full">
          <span className={stockColor(variation.stockFull)}>
            {variation.stockFull == null ? "—" : `${variation.stockFull} un.`}
          </span>
        </Fact>
        <Fact label="Cobertura">{formatCoverage(variation.coverageDays)}</Fact>
        <Fact label="Status">
          <span className={cn("inline-block border rounded px-2 py-0.5 text-xs", statusBadgeClass(variation.status))}>
            {STATUS_LABEL[variation.status]}
          </span>
        </Fact>
        <Fact label="Enviar até">
          {variation.sendBy || variation.suggestedQty > 0 ? (
            <Link to="/full" className="text-amber-700 hover:underline">
              {formatSendBy(variation.sendBy)}
              {variation.suggestedQty > 0 ? ` · ${variation.suggestedQty} un.` : ""}
            </Link>
          ) : (
            "Sem envio"
          )}
        </Fact>
        <Fact label="Promoção">
          {Array.isArray(promoText) ? (
            <span className="flex flex-col gap-1">
              {promoText.map((promo) => (
                <Link
                  key={`${promo.id}:${promo.type}`}
                  to={`/promotions/${encodeURIComponent(promo.id)}?account_id=${accountId}&promotion_type=${encodeURIComponent(promo.type)}`}
                  className="text-red-700 hover:underline"
                >
                  {promo.name}
                </Link>
              ))}
            </span>
          ) : (
            <span className={variation.onPromotion ? "text-red-700" : "text-muted-foreground font-normal"}>
              {promoText}
            </span>
          )}
        </Fact>
      </div>
    </section>
  );
}

function FamilyCard({ family, accountId }: { family: FullFamilyCard; accountId: string }) {
  const variations = [...family.variations].sort((a, b) => Number(b.isTopSeller) - Number(a.isTopSeller));

  return (
    <article className="bg-card border border-card-border rounded-xl p-5 sm:p-6 flex flex-col gap-5 w-full">
      <div className="flex items-start gap-4">
        {family.thumbnail ? (
          <img
            src={family.thumbnail}
            alt=""
            className="w-24 h-24 rounded-xl object-cover bg-muted flex-shrink-0"
          />
        ) : (
          <div className="w-24 h-24 rounded-xl bg-muted flex items-center justify-center flex-shrink-0">
            <Package className="w-8 h-8 text-muted-foreground" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="text-xl font-bold text-foreground leading-snug">{family.name}</h2>
          <p className="text-sm text-muted-foreground mt-1">
            {family.variationCount} {family.variationCount === 1 ? "variação" : "variações"} ·{" "}
            {family.unitsSoldPeriod} un. no período
            {family.paretoSharePct > 0 ? ` · ${family.paretoSharePct}% das vendas` : ""}
          </p>
          <div className="flex flex-wrap gap-2 mt-3">
            {family.isPareto ? (
              <span className="text-xs font-medium bg-primary/10 text-primary border border-primary/20 rounded px-2 py-0.5">
                80/20
              </span>
            ) : null}
            <span className={cn("text-xs border rounded px-2 py-0.5", statusBadgeClass(family.status))}>
              {STATUS_LABEL[family.status]}
            </span>
            <span className="text-xs text-muted-foreground border border-border rounded px-2 py-0.5">
              {family.onPromotionCount} de {family.variationCount} em promoção
            </span>
          </div>
        </div>
      </div>

      {family.boxLocked ? (
        <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
          Caixa travada por {family.boxLockedByLabel}: a que mais vende cobre só{" "}
          {formatCoverage(family.winnerCoverageDays)}.
        </p>
      ) : null}

      <div className="flex flex-col gap-4">
        {variations.map((variation, index) => (
          <VariationBlock
            key={`${family.id}:${index}:${variation.productId}:${variation.label}`}
            variation={variation}
            accountId={accountId}
          />
        ))}
      </div>
    </article>
  );
}

export default function AnunciosFull() {
  const { data: accountsData, isLoading: accountsLoading } = useListAccounts();
  const mlAccounts = useMemo(
    () =>
      (accountsData?.data ?? []).filter(
        (a) => (a.platform ?? "mercadolivre") === "mercadolivre" && a.isActive !== false,
      ),
    [accountsData],
  );

  const [accountId, setAccountId] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [periodDays, setPeriodDays] = useState(30);
  const [search, setSearch] = useState("");
  const [searchDebounced, setSearchDebounced] = useState("");
  const [paretoOnly, setParetoOnly] = useState(false);
  const [withoutPromotion, setWithoutPromotion] = useState(false);
  const [focus, setFocus] = useState<FocusFilter>("all");

  useEffect(() => {
    if (!accountId && mlAccounts.length > 0) setAccountId(mlAccounts[0]!.id);
  }, [accountId, mlAccounts]);

  useEffect(() => {
    const timer = setTimeout(() => setSearchDebounced(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const params: GetFullFamiliesParams = {
    account_id: accountId,
    status: toStatus(status),
    period_days: toPeriod(periodDays),
    ...(searchDebounced ? { search: searchDebounced } : {}),
    ...(paretoOnly ? { pareto_only: true } : {}),
    ...(withoutPromotion ? { without_promotion: true } : {}),
    ...(focus !== "all" ? { focus: toFocus(focus) } : {}),
  };

  const { data, isLoading, isFetching, error } = useGetFullFamilies(params, {
    query: {
      enabled: !!accountId,
      queryKey: getGetFullFamiliesQueryKey(params),
    },
  });

  const kpis = data?.kpis;
  const families = data?.families ?? [];

  const toggleFocus = (next: FocusFilter) => {
    setFocus((current) => (current === next ? "all" : next));
  };

  if (accountsLoading) {
    return (
      <div className="h-full flex items-center justify-center text-muted-foreground gap-2">
        <Loader2 className="w-5 h-5 animate-spin" />
        Carregando contas…
      </div>
    );
  }

  if (mlAccounts.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 px-6 text-center">
        <Boxes className="w-10 h-10 text-muted-foreground" />
        <h1 className="text-base font-bold text-foreground">Anúncios Full</h1>
        <p className="text-sm text-muted-foreground max-w-md">
          Conecte uma conta Mercado Livre em Integrações para ver as famílias Full.
        </p>
        <Link to="/integrations">
          <Button size="sm">Conectar Mercado Livre</Button>
        </Link>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto bg-background">
      <div className="p-4 sm:p-6 space-y-5 max-w-[1400px]">
        <div>
          <h1 className="text-xl font-bold text-foreground">Anúncios Full</h1>
          <p className="text-muted-foreground text-sm mt-0.5">
            Famílias, 80/20, ruptura e promoção
            {isFetching && !isLoading ? " · atualizando…" : ""}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <button
            type="button"
            onClick={() => toggleFocus("pareto_risk")}
            className={cn(
              "bg-card border border-card-border rounded-xl p-4 text-left hover:border-primary/40 transition-all",
              focus === "pareto_risk" && "border-primary",
            )}
          >
            <p className="text-muted-foreground text-xs font-medium">80/20 em risco</p>
            <p className="text-2xl font-bold text-red-600 mt-1">
              {isLoading ? "—" : (kpis?.paretoAtRiskCount ?? 0)}
            </p>
            <p className="text-muted-foreground text-xs">ruptura ou crítico</p>
          </button>
          <button
            type="button"
            onClick={() => toggleFocus("box_locked")}
            className={cn(
              "bg-card border border-card-border rounded-xl p-4 text-left hover:border-primary/40 transition-all",
              focus === "box_locked" && "border-primary",
            )}
          >
            <p className="text-muted-foreground text-xs font-medium">Caixa travada</p>
            <p className="text-2xl font-bold text-amber-600 mt-1">
              {isLoading ? "—" : (kpis?.boxLockedCount ?? 0)}
            </p>
            <p className="text-muted-foreground text-xs">variação lenta segura a compra</p>
          </button>
          <button
            type="button"
            onClick={() => toggleFocus("pareto_no_promo")}
            className={cn(
              "bg-card border border-card-border rounded-xl p-4 text-left hover:border-primary/40 transition-all",
              focus === "pareto_no_promo" && "border-primary",
            )}
          >
            <p className="text-muted-foreground text-xs font-medium">80/20 sem promoção</p>
            <p className="text-2xl font-bold text-foreground mt-1">
              {isLoading ? "—" : (kpis?.paretoWithoutPromotionCount ?? 0)}
            </p>
            <p className="text-muted-foreground text-xs">fora de campanha</p>
          </button>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1 min-w-[160px]">
            <Label className="text-xs text-muted-foreground">Conta ML</Label>
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger className="h-9 w-full sm:w-[180px]">
                <SelectValue placeholder="Selecione a conta" />
              </SelectTrigger>
              <SelectContent>
                {mlAccounts.map((account) => (
                  <SelectItem key={account.id} value={account.id}>
                    {account.mlNickname ?? account.id.slice(0, 8)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Período</Label>
            <Select value={String(periodDays)} onValueChange={(value) => setPeriodDays(Number(value))}>
              <SelectTrigger className="h-9 w-[120px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[7, 15, 30, 60].map((days) => (
                  <SelectItem key={days} value={String(days)}>
                    {days} dias
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Status</Label>
            <Select value={status} onValueChange={(value) => setStatus(value as StatusFilter)}>
              <SelectTrigger className="h-9 w-[140px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos</SelectItem>
                <SelectItem value="ruptura">Ruptura</SelectItem>
                <SelectItem value="critico">Crítico</SelectItem>
                <SelectItem value="parado">Parado</SelectItem>
                <SelectItem value="saudavel">Saudável</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button
            type="button"
            size="sm"
            variant={paretoOnly ? "default" : "outline"}
            className="h-9"
            onClick={() => setParetoOnly((value) => !value)}
          >
            Só 80/20
          </Button>
          <Button
            type="button"
            size="sm"
            variant={withoutPromotion ? "default" : "outline"}
            className="h-9"
            onClick={() => setWithoutPromotion((value) => !value)}
          >
            Só sem promoção
          </Button>
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Família, MLB ou SKU"
              className="h-9 pl-9"
            />
          </div>
        </div>

        {error ? (
          <p className="text-sm text-red-600">
            {error instanceof Error ? error.message : "Não foi possível carregar os anúncios Full."}
          </p>
        ) : isLoading ? (
          <p className="text-sm text-muted-foreground text-center py-10">Carregando…</p>
        ) : families.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-10">
            {(data?.totalFamilies ?? 0) === 0
              ? "Nenhum anúncio Full nesta conta. Sincronize os anúncios em Produtos."
              : "Nenhuma família com esse filtro."}
          </p>
        ) : (
          <div className="flex flex-col gap-6 max-w-3xl">
            {families.map((family) => (
              <FamilyCard key={family.id} family={family} accountId={accountId} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
