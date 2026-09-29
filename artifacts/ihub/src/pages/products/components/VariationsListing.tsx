import { useMemo, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Copy,
  ExternalLink,
  FileEdit,
  Library,
  MoreHorizontal,
  Package,
  Pencil,
  RefreshCw,
  Trash2,
  Truck,
  Warehouse,
  Zap,
} from "lucide-react";
import { cn, formatCurrency } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MLB_LISTING_TYPES } from "./listing-constants";

export interface VariationListingProduct {
  id: string;
  title?: string | null;
  sku?: string | null;
  availableQuantity?: number | null;
  soldQuantity?: number | null;
  price?: number | null;
  originalPrice?: number | null;
  amount?: number | null;
  regularAmount?: number | null;
  status?: string | null;
  isFull?: boolean | null;
  isFlex?: boolean | null;
  catalogListing?: boolean | null;
  logisticType?: string | null;
  thumbnail?: string | null;
  mlItemId?: string | null;
  permalink?: string | null;
  accountId?: string;
  videoId?: string | null;
  listingType?: string | null;
  variationsJson?: unknown;
}

interface ProductVariationRow {
  id: string;
  sku: string | null;
  pictureUrl: string | null;
  price: number | null;
  availableQuantity: number;
  soldQuantity: number;
  attributes: Array<{ name: string; value: string }>;
}

const GRID =
  "grid grid-cols-[1.25rem_minmax(12rem,1fr)_7.2rem_6.4rem_4rem_11.25rem] items-center gap-x-3";

const COLOR_SWATCHES: Array<{ test: RegExp; hex: string; bordered?: boolean }> = [
  { test: /preto|black/, hex: "#171717" },
  { test: /branco|white|off[\s-]?white/, hex: "#f4f4f5", bordered: true },
  { test: /azul|blue|marinho/, hex: "#2563eb" },
  { test: /bege|nude|creme|areia|caqui/, hex: "#d6c4a8" },
  { test: /vermelho|red|vinho|bordo|bordô/, hex: "#b91c1c" },
  { test: /verde|green/, hex: "#15803d" },
  { test: /rosa|pink/, hex: "#db2777" },
  { test: /roxo|lil[aá]s|purple/, hex: "#7c3aed" },
  { test: /amarelo|yellow/, hex: "#eab308" },
  { test: /laranja|orange/, hex: "#ea580c" },
  { test: /cinza|grey|gray|grafite/, hex: "#9ca3af" },
  { test: /marrom|brown|caramelo/, hex: "#92400e" },
  { test: /dourado|gold/, hex: "#d4a017" },
  { test: /prata|silver/, hex: "#cbd5e1", bordered: true },
];

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export function parseVariations(raw: unknown): ProductVariationRow[] {
  if (!Array.isArray(raw)) return [];
  const rows: ProductVariationRow[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const attributesRaw = Array.isArray(row.attributes) ? row.attributes : [];
    const attributes = attributesRaw
      .map((attr) => {
        if (!attr || typeof attr !== "object") return null;
        const a = attr as Record<string, unknown>;
        const name = typeof a.name === "string" ? a.name.trim() : "";
        const value = typeof a.value === "string" ? a.value.trim() : "";
        if (!name && !value) return null;
        return { name: name || "Atributo", value: value || "—" };
      })
      .filter((a): a is { name: string; value: string } => a != null);
    rows.push({
      id: String(row.id ?? `${attributes.map((a) => a.value).join("-")}-${rows.length}`),
      sku: typeof row.sku === "string" && row.sku.trim() ? row.sku.trim() : null,
      pictureUrl: typeof row.picture_url === "string" && row.picture_url.startsWith("https://") ? row.picture_url : null,
      price: asNumber(row.price),
      availableQuantity: asNumber(row.available_quantity) ?? 0,
      soldQuantity: asNumber(row.sold_quantity) ?? 0,
      attributes,
    });
  }
  return rows;
}

function variationLabel(v: ProductVariationRow): string {
  const values = v.attributes.map((a) => a.value).filter((value) => value && value !== "—");
  if (values.length > 0) return values.join(" | ");
  return v.sku ?? "Variação";
}

function colorName(v: ProductVariationRow): string | null {
  const named = v.attributes.find((a) => /cor|color/i.test(a.name));
  const candidate = (named?.value ?? "").trim();
  return candidate && candidate !== "—" ? candidate : null;
}

function swatchFor(v: ProductVariationRow): { hex: string; bordered?: boolean } | null {
  const named = colorName(v);
  const candidates = named ? [named, ...v.attributes.map((a) => a.value)] : v.attributes.map((a) => a.value);
  for (const candidate of candidates) {
    const found = COLOR_SWATCHES.find((entry) => entry.test.test(candidate.toLowerCase()));
    if (found) return { hex: found.hex, bordered: found.bordered };
  }
  return null;
}

function stockTextColor(qty: number): string {
  if (qty <= 0) return "text-red-600";
  if (qty < 3) return "text-red-600";
  if (qty <= 7) return "text-amber-600";
  return "text-emerald-600";
}

function offersFlex(p: Pick<VariationListingProduct, "isFlex" | "logisticType">): boolean {
  if (p.isFlex) return true;
  const logistic = p.logisticType ?? "";
  return logistic === "self_service" || logistic.includes("self_service");
}

function statusLabel(status?: string | null): string {
  if (status === "active") return "Ativo";
  if (status === "paused") return "Pausado";
  if (status === "closed") return "Encerrado";
  if (status === "under_review") return "Em revisão";
  return status ?? "—";
}

function statusBadgeClass(status?: string | null): string {
  if (status === "active") return "bg-emerald-50 text-emerald-700 border-emerald-200";
  if (status === "paused") return "bg-amber-50 text-amber-700 border-amber-200";
  if (status === "closed") return "bg-slate-100 text-slate-500 border-slate-200";
  if (status === "under_review") return "bg-sky-50 text-sky-700 border-sky-200";
  return "bg-slate-100 text-slate-600 border-slate-200";
}

function listingTypeLabel(id?: string | null): string | null {
  if (!id) return null;
  return MLB_LISTING_TYPES.find((t) => t.id === id)?.label ?? null;
}

function salePriceOf(p: VariationListingProduct): number | null {
  return p.amount ?? p.price ?? null;
}

function listPriceOf(p: VariationListingProduct): number | null {
  return p.regularAmount ?? p.originalPrice ?? null;
}

export function VariationsListingSkeleton() {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="h-9 border-b border-border bg-muted/70" />
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="animate-pulse border-t border-border px-3 py-3">
          <div className="flex items-center gap-3">
            <div className="size-10 rounded-md bg-muted" />
            <div className="flex-1 space-y-2">
              <div className="h-3.5 w-2/3 rounded bg-muted" />
              <div className="h-2.5 w-1/3 rounded bg-muted" />
            </div>
            <div className="h-4 w-16 rounded bg-muted" />
            <div className="h-4 w-12 rounded bg-muted" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function VariationsListing({
  products,
  bulkMode,
  selectedIds,
  onToggleSelect,
  accountNickname,
  onOpen,
  onEditStock,
  onEditListing,
  onDuplicate,
  onCloseListing,
  onListingStatusChange,
  statusPendingId,
  onFlexChange,
  flexPendingId,
  onSyncSku,
  syncingSkus,
}: {
  products: VariationListingProduct[];
  bulkMode: boolean;
  selectedIds: Set<string>;
  onToggleSelect: (id: string, checked: boolean) => void;
  accountNickname?: (accountId?: string) => string | null | undefined;
  onOpen: (id: string) => void;
  onEditStock: (p: VariationListingProduct) => void;
  onEditListing: (id: string) => void;
  onDuplicate: (p: VariationListingProduct) => void;
  onCloseListing: (p: VariationListingProduct) => void;
  onListingStatusChange: (p: VariationListingProduct, next: "active" | "paused") => void;
  statusPendingId?: string | null;
  onFlexChange: (p: VariationListingProduct, enabled: boolean) => void;
  flexPendingId?: string | null;
  onSyncSku: (sku: string) => void;
  syncingSkus: Set<string>;
}) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const parsed = useMemo(
    () => products.map((p) => ({ product: p, variations: parseVariations(p.variationsJson) })),
    [products],
  );

  const variationTotal = parsed.reduce((sum, row) => sum + row.variations.length, 0);
  const listingsWithVariations = parsed.filter((row) => row.variations.length > 0).length;
  const idsWithVariations = parsed.filter((row) => row.variations.length > 0).map((row) => row.product.id);
  const allExpanded =
    idsWithVariations.length > 0 && idsWithVariations.every((id) => expandedIds.has(id));
  const allCollapsed = idsWithVariations.every((id) => !expandedIds.has(id));

  const multiSkus = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of products) {
      const full = p.logisticType === "fulfillment" || !!p.isFull;
      if (!full && p.sku) counts.set(p.sku, (counts.get(p.sku) ?? 0) + 1);
    }
    return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([sku]) => sku));
  }, [products]);

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div data-testid="variations-listing">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{listingsWithVariations}</span>{" "}
          {listingsWithVariations === 1 ? "anúncio com variações" : "anúncios com variações"}
          {" · "}
          <span className="font-medium text-foreground">{variationTotal}</span>{" "}
          {variationTotal === 1 ? "variação nesta página" : "variações nesta página"}
        </p>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={idsWithVariations.length === 0 || allExpanded}
            onClick={() => setExpandedIds(new Set(idsWithVariations))}
            className="rounded-lg border border-border px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
          >
            Expandir
          </button>
          <button
            type="button"
            disabled={idsWithVariations.length === 0 || allCollapsed}
            onClick={() => setExpandedIds(new Set())}
            className="rounded-lg border border-border px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
          >
            Recolher
          </button>
        </div>
      </div>

      <div className="min-w-[52rem] overflow-hidden rounded-xl border border-border bg-card">
        <div
          className={cn(
            GRID,
            "sticky top-0 z-10 border-b border-border bg-muted/95 px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground backdrop-blur",
          )}
        >
          <span className="w-5" />
          <span>Anúncio</span>
          <span className="text-right">Preço</span>
          <span className="text-right">Estoque</span>
          <span className="text-right">Vendidos</span>
          <span className="text-right">Status</span>
        </div>

        {parsed.map(({ product: p, variations }, index) => {
          const expanded = variations.length > 0 && expandedIds.has(p.id);
          const outOfStock = variations.filter((v) => v.availableQuantity <= 0).length;
          const lowStock = variations.filter(
            (v) => v.availableQuantity > 0 && v.availableQuantity < 3,
          ).length;
          const prices = variations
            .map((v) => v.price)
            .filter((n): n is number => n != null);
          const priceSpread =
            prices.length > 1 && Math.max(...prices) - Math.min(...prices) >= 0.01
              ? { min: Math.min(...prices), max: Math.max(...prices) }
              : null;
          const isFull = p.logisticType === "fulfillment" || !!p.isFull;
          const showSync = !!(p.sku && !isFull && multiSkus.has(p.sku));

          return (
            <section
              key={p.id}
              className={cn(index > 0 && "border-t-2 border-border")}
              data-testid={`listing-group-${p.id}`}
            >
              <ParentRow
                p={p}
                variations={variations}
                expanded={expanded}
                outOfStock={outOfStock}
                lowStock={lowStock}
                priceSpread={priceSpread}
                bulkMode={bulkMode}
                selected={selectedIds.has(p.id)}
                accountName={accountNickname?.(p.accountId) ?? null}
                onToggleSelect={(checked) => onToggleSelect(p.id, checked)}
                onToggleExpand={() => toggleExpanded(p.id)}
                onOpen={() => onOpen(p.id)}
                onEditStock={() => onEditStock(p)}
                onEditListing={() => onEditListing(p.id)}
                onDuplicate={() => onDuplicate(p)}
                onCloseListing={() => onCloseListing(p)}
                onListingStatusChange={(next) => onListingStatusChange(p, next)}
                statusPending={statusPendingId === p.id}
                onFlexChange={(enabled) => onFlexChange(p, enabled)}
                flexPending={flexPendingId === p.id}
                showSync={showSync}
                syncing={!!(p.sku && syncingSkus.has(p.sku))}
                onSyncSku={() => {
                  if (p.sku) onSyncSku(p.sku);
                }}
              />
              {expanded
                ? variations.map((v) => (
                    <VariationRow
                      key={v.id}
                      variation={v}
                      bulkMode={bulkMode}
                      onOpen={() => onOpen(p.id)}
                    />
                  ))
                : null}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function ParentRow({
  p,
  variations,
  expanded,
  outOfStock,
  lowStock,
  priceSpread,
  bulkMode,
  selected,
  accountName,
  onToggleSelect,
  onToggleExpand,
  onOpen,
  onEditStock,
  onEditListing,
  onDuplicate,
  onCloseListing,
  onListingStatusChange,
  statusPending,
  onFlexChange,
  flexPending,
  showSync,
  syncing,
  onSyncSku,
}: {
  p: VariationListingProduct;
  variations: ProductVariationRow[];
  expanded: boolean;
  outOfStock: number;
  lowStock: number;
  priceSpread: { min: number; max: number } | null;
  bulkMode: boolean;
  selected: boolean;
  accountName?: string | null;
  onToggleSelect: (checked: boolean) => void;
  onToggleExpand: () => void;
  onOpen: () => void;
  onEditStock: () => void;
  onEditListing: () => void;
  onDuplicate: () => void;
  onCloseListing: () => void;
  onListingStatusChange: (next: "active" | "paused") => void;
  statusPending: boolean;
  onFlexChange: (enabled: boolean) => void;
  flexPending: boolean;
  showSync: boolean;
  syncing: boolean;
  onSyncSku: () => void;
}) {
  const sale = salePriceOf(p);
  const list = listPriceOf(p);
  const isPromo = list != null && sale != null && list > sale;
  const qty = p.availableQuantity ?? 0;
  const isFull = p.logisticType === "fulfillment" || !!p.isFull;
  const isFlex = offersFlex(p);
  const isCross = p.logisticType === "cross_docking" || (p.logisticType ?? "").includes("cross_docking");
  const canToggleStatus = p.status === "active" || p.status === "paused";
  const canToggleFlex = !!p.mlItemId && (p.status === "active" || (isFlex && p.status === "paused"));
  const canClose = p.status === "active" || p.status === "paused";
  const canEdit = p.status !== "closed";
  const canDuplicate = !isFull && !p.catalogListing;
  const selectable = p.status === "active" || p.status === "paused";
  const typeLabel = listingTypeLabel(p.listingType);

  return (
    <div className={cn(GRID, "bg-card px-3 py-2.5")}>
      <div className="flex items-center gap-1.5">
        {variations.length > 0 ? (
          <button
            type="button"
            onClick={onToggleExpand}
            className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-expanded={expanded}
            aria-label={expanded ? "Recolher variações" : "Expandir variações"}
          >
            {expanded ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
          </button>
        ) : (
          <span className="size-5" />
        )}
      </div>

      <div className="flex min-w-0 items-center gap-2.5">
        {bulkMode ? (
          <Checkbox
            checked={selected}
            disabled={!selectable}
            onCheckedChange={(checked) => onToggleSelect(checked === true)}
            aria-label={selected ? "Desmarcar anúncio" : "Selecionar anúncio"}
          />
        ) : null}
        <button type="button" onClick={onOpen} className="relative shrink-0" aria-label="Abrir anúncio">
          {p.thumbnail ? (
            <img
              src={p.thumbnail}
              alt=""
              className={cn(
                "size-11 rounded-md border border-border bg-muted object-cover",
                qty === 0 && "opacity-50 grayscale",
              )}
            />
          ) : (
            <span className="flex size-11 items-center justify-center rounded-md border border-border bg-muted">
              <Package className="size-4 text-muted-foreground/50" />
            </span>
          )}
          {variations.length > 0 ? (
            <span className="absolute -bottom-1 -right-1 rounded bg-foreground px-1 text-[9px] font-bold leading-4 text-background">
              +{variations.length}
            </span>
          ) : null}
        </button>
        <div className="min-w-0">
          <button
            type="button"
            onClick={onOpen}
            className="block max-w-full truncate text-left text-sm font-medium text-foreground hover:text-primary"
            title={p.title ?? ""}
          >
            {p.title ?? p.id}
          </button>
          <div className="mt-0.5 flex min-w-0 items-center gap-x-2 gap-y-0.5 overflow-hidden text-[11px] text-muted-foreground">
            {p.mlItemId ? (
              <span className="shrink-0 font-mono font-semibold text-foreground/80">{p.mlItemId}</span>
            ) : null}
            <span className="truncate font-mono">SKU {p.sku ?? "—"}</span>
            {accountName ? <span className="truncate">{accountName}</span> : null}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {variations.length > 0 ? (
              <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                {variations.length} {variations.length === 1 ? "variação" : "variações"}
              </span>
            ) : null}
            {outOfStock > 0 ? (
              <span className="rounded-md bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
                {outOfStock} sem estoque
              </span>
            ) : null}
            {lowStock > 0 ? (
              <span className="rounded-md bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">
                {lowStock} baixo
              </span>
            ) : null}
            {isFull ? <IconPill title="Full" label="Full"><Warehouse className="size-3" /></IconPill> : null}
            {isFlex ? <IconPill title="Flex" label="Flex"><Zap className="size-3" /></IconPill> : null}
            {isCross ? <IconPill title="Cross docking" label="Cross"><Truck className="size-3" /></IconPill> : null}
            {p.catalogListing ? (
              <IconPill title="Catálogo" label="Catálogo"><Library className="size-3" /></IconPill>
            ) : null}
            {p.videoId ? (
              <IconPill title="Clip de vídeo" label="Clipe"><Clapperboard className="size-3" /></IconPill>
            ) : null}
          </div>
        </div>
      </div>

      <div className="text-right">
        {isPromo && list != null ? (
          <p className="text-[10px] leading-none text-muted-foreground line-through">{formatCurrency(list)}</p>
        ) : null}
        <p className="text-sm font-semibold tabular-nums text-amber-600">{formatCurrency(sale)}</p>
        {priceSpread ? (
          <p className="text-[10px] leading-tight tabular-nums text-muted-foreground">
            {formatCurrency(priceSpread.min)} – {formatCurrency(priceSpread.max)}
          </p>
        ) : null}
        {typeLabel ? <p className="text-[10px] text-muted-foreground">{typeLabel}</p> : null}
        {isPromo ? <p className="text-[10px] font-medium text-red-600">Em promoção</p> : null}
      </div>

      <div className="text-right">
        {qty <= 0 ? (
          <p className="text-sm font-semibold text-red-600">Sem estoque</p>
        ) : (
          <p className={cn("text-sm font-bold tabular-nums", stockTextColor(qty))}>
            {qty} <span className="text-[10px] font-medium text-muted-foreground">un.</span>
          </p>
        )}
      </div>

      <p className="text-right text-sm tabular-nums text-muted-foreground">{p.soldQuantity ?? "—"}</p>

      <div className="flex items-center justify-end gap-1">
        {canToggleFlex ? (
          <div className="flex items-center gap-0.5 rounded-md border border-orange-200 bg-orange-50/70 p-0.5">
            <Zap className={cn("size-3", isFlex ? "text-orange-600" : "text-orange-300")} aria-hidden />
            <Switch
              checked={isFlex}
              disabled={flexPending}
              title={isFlex ? "Desativar Flex" : "Ativar Flex"}
              aria-label={isFlex ? "Desativar Flex" : "Ativar Flex"}
              onCheckedChange={onFlexChange}
            />
          </div>
        ) : null}
        {canToggleStatus ? (
          <Switch
            checked={p.status === "active"}
            disabled={statusPending}
            title={p.status === "active" ? "Pausar anúncio" : "Ativar anúncio"}
            aria-label={p.status === "active" ? "Pausar anúncio" : "Ativar anúncio"}
            onCheckedChange={(checked) => onListingStatusChange(checked ? "active" : "paused")}
          />
        ) : (
          <span className={cn("rounded-md border px-1.5 py-0.5 text-[10px] font-medium", statusBadgeClass(p.status))}>
            {statusLabel(p.status)}
          </span>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex size-7 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label="Ações do anúncio"
            >
              <MoreHorizontal className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48 bg-card">
            {p.permalink ? (
              <DropdownMenuItem
                onClick={() => window.open(p.permalink!, "_blank", "noopener,noreferrer")}
              >
                <ExternalLink />
                Ver no Mercado Livre
              </DropdownMenuItem>
            ) : null}
            {canEdit ? (
              <DropdownMenuItem onClick={onEditListing}>
                <FileEdit />
                Editar anúncio
              </DropdownMenuItem>
            ) : null}
            {!isFull ? (
              <DropdownMenuItem onClick={onEditStock}>
                <Pencil />
                Editar estoque
              </DropdownMenuItem>
            ) : null}
            {canDuplicate ? (
              <DropdownMenuItem onClick={onDuplicate}>
                <Copy />
                Replicar anúncio
              </DropdownMenuItem>
            ) : null}
            {showSync ? (
              <DropdownMenuItem disabled={syncing} onClick={onSyncSku}>
                <RefreshCw className={syncing ? "animate-spin" : ""} />
                Sincronizar SKU
              </DropdownMenuItem>
            ) : null}
            {canClose ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={onCloseListing} className="text-destructive focus:text-destructive">
                  <Trash2 />
                  Encerrar anúncio
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

function VariationRow({
  variation,
  bulkMode,
  onOpen,
}: {
  variation: ProductVariationRow;
  bulkMode: boolean;
  onOpen: () => void;
}) {
  const qty = variation.availableQuantity;
  const swatch = swatchFor(variation);
  const label = variationLabel(variation);
  const detail = variation.attributes.map((a) => `${a.name}: ${a.value}`).join(" · ");
  const empty = qty <= 0;

  return (
    <div
      className={cn(
        GRID,
        "border-t border-border/70 px-3 py-2",
        empty ? "bg-red-50/80" : qty < 3 ? "bg-amber-50/70" : "bg-muted/25",
      )}
      data-testid={`variation-row-${variation.id}`}
    >
      <span className="w-5" />
      <button type="button" onClick={onOpen} className="flex min-w-0 items-center gap-2.5 text-left">
        {bulkMode ? <span className="size-4 shrink-0" /> : null}
        <span className="flex size-11 shrink-0 items-center justify-center">
          {swatch ? (
            <span
              className={cn("size-4 rounded-full", swatch.bordered && "border border-border")}
              style={{ backgroundColor: swatch.hex }}
              aria-hidden
            />
          ) : (
            <span className="size-4 rounded-full border border-dashed border-border bg-background" aria-hidden />
          )}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium text-foreground" title={detail || label}>
            {label}
          </span>
          <span className="block truncate font-mono text-[11px] text-muted-foreground">
            SKU {variation.sku ?? "—"}
          </span>
        </span>
      </button>
      <p className="text-right text-sm font-medium tabular-nums text-amber-700">
        {formatCurrency(variation.price)}
      </p>
      <div className="text-right">
        {empty ? (
          <p className="text-sm font-semibold text-red-600">Sem estoque</p>
        ) : (
          <p className={cn("text-sm font-bold tabular-nums", stockTextColor(qty))}>
            {qty} <span className="text-[10px] font-medium text-muted-foreground">un.</span>
          </p>
        )}
      </div>
      <p className="text-right text-sm tabular-nums text-muted-foreground">{variation.soldQuantity}</p>
      <span />
    </div>
  );
}

function IconPill({
  title,
  label,
  children,
}: {
  title: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      className="inline-flex items-center gap-0.5 rounded-md border border-border bg-background px-1 py-0.5 text-[10px] text-muted-foreground"
    >
      {children}
      <span className="sr-only">{label}</span>
    </span>
  );
}
