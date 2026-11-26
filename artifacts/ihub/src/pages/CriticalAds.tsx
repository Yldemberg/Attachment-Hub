import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getListCriticalAdsQueryKey,
  listCriticalAds,
  useListAccounts,
  useListCriticalAds,
  type CriticalAd,
  type ListCriticalAdsDaysWithoutSales,
} from "@workspace/api-client-react";
import { AlertTriangle, ExternalLink, RefreshCw, Search, Store } from "lucide-react";
import { Link } from "wouter";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const STATUS_COLORS: Record<string, string> = {
  active: "bg-emerald-50 text-emerald-700 border-emerald-200",
  paused: "bg-amber-50 text-amber-700 border-amber-200",
  inactive: "bg-slate-100 text-slate-600 border-slate-200",
  closed: "bg-slate-100 text-slate-500 border-slate-200",
  under_review: "bg-blue-50 text-blue-700 border-blue-200",
};

const STATUS_LABELS: Record<string, string> = {
  active: "Ativo",
  paused: "Pausado",
  inactive: "Inativo",
  closed: "Encerrado",
  under_review: "Em revisão",
};

function statusKey(status: string | null | undefined): string {
  return (status ?? "").toLowerCase().replace(/\s+/g, "_");
}

function statusBadgeClass(status: string | null | undefined): string {
  if (!status) return "bg-slate-100 text-slate-600 border-slate-200";
  return STATUS_COLORS[statusKey(status)] ?? "bg-red-50 text-red-600 border-red-200";
}

function statusLabel(status: string): string {
  return STATUS_LABELS[statusKey(status)] ?? status;
}

function reasonTone(ad: CriticalAd): "diagnostic" | "sales" | "stock" {
  const lines = (ad.problemas ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const operational = lines.length > 0 && lines.every(
    (line) => line.startsWith("Ativo sem vendas") || line.includes("com estoque:"),
  );
  if (!operational) return "diagnostic";
  if (lines.some((line) => line.startsWith("Ativo sem vendas"))) return "sales";
  return "stock";
}

function CriticalAdCard({ ad }: { ad: CriticalAd }) {
  const tone = reasonTone(ad);
  const iconClass =
    tone === "diagnostic"
      ? "bg-red-50 border-red-200 text-red-600"
      : "bg-amber-50 border-amber-200 text-amber-700";
  const days = ad.diasSemVend != null && ad.diasSemVend !== "" ? Number(ad.diasSemVend) : null;
  const stale = days != null && Number.isFinite(days) && days > 2;
  const problemLines = (ad.problemas ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  return (
    <article className="bg-card border border-card-border rounded-xl p-4 hover:border-primary/40 hover:shadow-sm transition-all">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <div className={`size-9 rounded-lg border flex items-center justify-center flex-shrink-0 ${iconClass}`}>
            <AlertTriangle className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-muted-foreground text-xs mb-0.5">
              <Store className="w-3 h-3 flex-shrink-0" />
              <span className="truncate">{ad.nomeLoja ?? "Loja não informada"}</span>
            </div>
            <h3 className="text-foreground text-sm font-semibold leading-snug line-clamp-2">
              {ad.titulo ?? "Sem título"}
            </h3>
            <p className="text-muted-foreground text-[10px] font-mono mt-0.5 truncate">{ad.itemId}</p>
          </div>
        </div>
        {ad.status && (
          <span
            className={`text-[10px] font-medium px-1.5 py-0.5 rounded-md border flex-shrink-0 ${statusBadgeClass(ad.status)}`}
          >
            {statusLabel(ad.status)}
          </span>
        )}
      </div>

      {problemLines.length > 0 && (
        <div
          className={`rounded-lg px-3 py-2 mb-3 border ${
            tone === "diagnostic"
              ? "bg-red-50/60 border-red-100"
              : "bg-amber-50/70 border-amber-100"
          }`}
        >
          <p
            className={`text-[10px] font-medium mb-1 uppercase tracking-wide ${
              tone === "diagnostic" ? "text-red-700" : "text-amber-800"
            }`}
          >
            {tone === "diagnostic" ? "Problemas" : "Motivo"}
          </p>
          <ul className="space-y-1">
            {problemLines.map((line) => (
              <li key={line} className="text-foreground/80 text-sm leading-relaxed">
                {line}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-3">
        <div className="bg-muted/40 rounded-lg px-2.5 py-2">
          <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Tipo de envio</p>
          <p className="text-sm font-medium text-foreground truncate">{ad.tipoEnvio ?? "—"}</p>
        </div>
        <div className="bg-muted/40 rounded-lg px-2.5 py-2">
          <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Faltas relevância</p>
          <p className="text-sm font-medium text-foreground">{ad.faltasRelevancia ?? "—"}</p>
        </div>
        <div className="bg-muted/40 rounded-lg px-2.5 py-2 col-span-2 sm:col-span-1">
          <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Dias sem vender</p>
          <p className={`text-sm font-medium ${stale ? "text-amber-700" : "text-foreground"}`}>
            {ad.diasSemVend ?? "—"}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Link
          href={`/products?q=${encodeURIComponent(ad.itemId)}`}
          className="inline-flex items-center gap-1.5 text-xs text-primary font-medium hover:underline"
        >
          Abrir no catálogo
        </Link>
        {ad.permalink && (
          <a
            href={ad.permalink}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs text-primary font-medium hover:underline"
          >
            <ExternalLink className="w-3 h-3 flex-shrink-0" />
            Ver anúncio no Mercado Livre
          </a>
        )}
      </div>
    </article>
  );
}

type DaysFilter = "all" | ListCriticalAdsDaysWithoutSales;

const DAYS_FILTERS: { value: DaysFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "2_5", label: "De 2 a 5 dias sem vendas" },
  { value: "6_10", label: "De 6 a 10 dias sem vendas" },
  { value: "over_11", label: "Acima de 11 dias" },
];

function storeLabel(account: {
  mlNickname?: string | null;
  mlEmail?: string | null;
  mlUserId?: string | null;
}): string {
  return (account.mlNickname ?? account.mlEmail ?? account.mlUserId ?? "").trim();
}

function SkeletonCard() {
  return (
    <div className="bg-card border border-card-border rounded-xl p-4 animate-pulse">
      <div className="flex gap-3 mb-3">
        <div className="size-9 rounded-lg bg-muted" />
        <div className="flex-1 space-y-2">
          <div className="h-3 bg-muted rounded w-1/3" />
          <div className="h-4 bg-muted rounded w-full" />
        </div>
      </div>
      <div className="h-16 bg-muted rounded-lg mb-3" />
      <div className="grid grid-cols-3 gap-2">
        <div className="h-12 bg-muted rounded-lg" />
        <div className="h-12 bg-muted rounded-lg" />
        <div className="h-12 bg-muted rounded-lg" />
      </div>
    </div>
  );
}

export default function CriticalAds() {
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [storeId, setStoreId] = useState("all");
  const [daysFilter, setDaysFilter] = useState<DaysFilter>("all");
  const [page, setPage] = useState(1);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const { data: accountsData } = useListAccounts();

  const stores = useMemo(() => {
    const seen = new Set<string>();
    return (accountsData?.data ?? []).flatMap((account) => {
      if ((account.platform ?? "mercadolivre") !== "mercadolivre" || account.isActive === false) return [];
      const label = storeLabel(account);
      const key = label.toLowerCase();
      if (!label || seen.has(key)) return [];
      seen.add(key);
      return [{ id: account.id, label }];
    });
  }, [accountsData]);

  const selectedStore = storeId === "all" ? undefined : stores.find((store) => store.id === storeId)?.label;

  const params = {
    search: search || undefined,
    store: selectedStore,
    days_without_sales: daysFilter === "all" ? undefined : daysFilter,
    page,
    limit: 20,
  };

  const { data, isLoading, isFetching, isError, error } = useListCriticalAds(params);

  async function handleRefresh() {
    setSyncing(true);
    setSyncError(null);
    try {
      const fresh = await listCriticalAds({ ...params, refresh: true });
      queryClient.setQueryData(getListCriticalAdsQueryKey(params), fresh);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : "Não foi possível atualizar no Mercado Livre.");
    } finally {
      setSyncing(false);
    }
  }

  const ads = data?.data ?? [];
  const pagination = data?.pagination;

  return (
    <div className="h-full overflow-y-auto bg-background">
      <div className="p-6 space-y-6 max-w-5xl mx-auto">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-foreground">Anúncios Críticos</h1>
            <p className="text-muted-foreground text-sm mt-1">
              Diagnóstico do Mercado Livre, ativos sem venda há mais de 2 dias e pausados ou inativos com estoque
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleRefresh()}
            disabled={syncing || isFetching}
          >
            <RefreshCw className={`w-4 h-4 mr-1.5 ${syncing || isFetching ? "animate-spin" : ""}`} />
            Atualizar
          </Button>
        </div>

        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(searchInput.trim());
            setPage(1);
          }}
        >
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Buscar por loja, título, MLB ou problema..."
              className="pl-9"
            />
          </div>
          <Button type="submit" variant="secondary">
            Buscar
          </Button>
        </form>

        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
          <div className="space-y-1 w-full sm:w-56">
            <p className="text-xs text-muted-foreground">Loja</p>
            <Select
              value={stores.some((store) => store.id === storeId) ? storeId : "all"}
              onValueChange={(value) => {
                setStoreId(value);
                setPage(1);
              }}
            >
              <SelectTrigger className="h-9 w-full">
                <SelectValue placeholder="Todas as lojas" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todas as lojas</SelectItem>
                {stores.map((store) => (
                  <SelectItem key={store.id} value={store.id}>
                    {store.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">Dias sem venda</p>
            <div className="flex flex-wrap gap-2">
              {DAYS_FILTERS.map((filter) => (
                <Button
                  key={filter.value}
                  type="button"
                  size="sm"
                  variant={daysFilter === filter.value ? "default" : "outline"}
                  className="h-9"
                  onClick={() => {
                    setDaysFilter(filter.value);
                    setPage(1);
                  }}
                >
                  {filter.label}
                </Button>
              ))}
            </div>
          </div>
        </div>

        {isLoading && (
          <div className="space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <SkeletonCard key={i} />
            ))}
          </div>
        )}

        {syncError && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-700">
            Não foi possível atualizar os anúncios no Mercado Livre.
            <p className="text-xs mt-1 text-red-600/80">{syncError}</p>
          </div>
        )}

        {isError && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-700">
            Não foi possível carregar os anúncios críticos.
            {error instanceof Error && (
              <p className="text-xs mt-1 text-red-600/80">{error.message}</p>
            )}
          </div>
        )}

        {!isLoading && !isError && ads.length === 0 && (
          <div className="bg-card border border-card-border rounded-xl p-10 text-center">
            <AlertTriangle className="w-10 h-10 text-muted-foreground/40 mx-auto mb-3" />
            <p className="text-foreground font-medium">Nenhum anúncio crítico encontrado</p>
            <p className="text-muted-foreground text-sm mt-1">
              {search || selectedStore || daysFilter !== "all"
                ? "Nenhum anúncio crítico com esses filtros. Ajuste a loja, os dias sem venda ou a busca."
                : "Quando houver diagnóstico, anúncio ativo sem venda há mais de 2 dias ou pausado/inativo com estoque, ele aparece aqui."}
            </p>
          </div>
        )}

        {!isLoading && !isError && ads.length > 0 && (
          <>
            <div className="space-y-3">
              {ads.map((ad) => (
                <CriticalAdCard key={ad.itemId} ad={ad} />
              ))}
            </div>

            {pagination && pagination.totalPages > 1 && (
              <div className="flex items-center justify-between pt-2">
                <p className="text-xs text-muted-foreground">
                  {pagination.total} anúncio{pagination.total !== 1 ? "s" : ""} · página {pagination.page} de {pagination.totalPages}
                </p>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => p - 1)}
                  >
                    Anterior
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page >= pagination.totalPages}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    Próxima
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
