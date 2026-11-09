import { useState, useEffect, useRef, useLayoutEffect, useMemo, type ReactNode } from "react";
import {
  useListProducts,
  useListAccounts,
  useUpdateProductStock,
  useUpdateProductListingStatus,
  useBulkUpdateProductListingStatus,
  useUpdateProductFlex,
  useBulkUpdateProductFlex,
  useDeleteProduct,
  useDuplicateProduct,
  useSyncSkuStock,
  getListProductsQueryKey,
  getListNotificationsQueryKey,
  useListNotifications,
  ListProductsListingFilter,
  NotificationType,
} from "@workspace/api-client-react";
import { cn, formatCurrency } from "@/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import {
  Search,
  Package,
  RefreshCw,
  Warehouse,
  Truck,
  Zap,
  Tag,
  Library,
  AlertTriangle,
  AlertCircle,
  Pencil,
  Plus,
  FileEdit,
  Trash2,
  Copy,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  Clapperboard,
  X,
  Loader2,
  Printer,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Link, useLocation, useSearchParams, useSearch } from "wouter";
import { useToast } from "@/hooks/use-toast";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  ROWS_OPTIONS,
  type RowsOption,
  type ProductsListView,
  writeStoredProductsListUi,
  getInitialProductsListState,
  serializeProductsListFilters,
  areProductListQueriesEquivalent,
} from "@/lib/products-list-persistence";
import { parseVariations } from "./components/VariationsListing";
import { CloseListingDialog } from "./components/CloseListingDialog";
import { DuplicateListingDialog } from "./components/DuplicateListingDialog";
import {
  bulkListingStatusErrorMessage,
  bulkListingStatusToastContent,
} from "./components/bulkListingStatusFeedback";
import {
  bulkFlexErrorMessage,
  bulkFlexToastContent,
} from "./components/bulkFlexFeedback";

interface Product {
  id: string;
  title?: string | null;
  sku?: string | null;
  availableQuantity?: number | null;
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
  /** Clip de vídeo no anúncio (GET /items → video_id), só preenchido na listagem. */
  videoId?: string | null;
  soldQuantity?: number | null;
  listingType?: string | null;
  variationsJson?: unknown;
  /** Mercado Livre User Products: agrupa os anúncios que são variações entre si. */
  familyId?: string | null;
  familyName?: string | null;
}

interface StockUpdateDialog {
  productId: string;
  sku: string | null;
  title: string;
  mlItemId?: string | null;
}

const PICKER_LIST_LIMIT = 5000;

type ProductWithVariations = Product & { variationsJson?: unknown };

function listingMatchesPickerFilter(p: ProductWithVariations, searchRaw: string): boolean {
  const tokens = searchRaw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return true;
  const varText =
    p.variationsJson != null ? JSON.stringify(p.variationsJson).toLowerCase() : "";
  const fields = [
    (p.title ?? "").toLowerCase(),
    (p.sku ?? "").toLowerCase(),
    (p.mlItemId ?? "").toLowerCase(),
    varText,
  ];
  return tokens.every((tok) => fields.some((f) => f.includes(tok)));
}

function isSelectableForBulk(p: Pick<Product, "status">): boolean {
  return p.status === "active" || p.status === "paused";
}

function stockTextColor(qty: number | null | undefined): string {
  if (qty == null || qty === 0) return "text-muted-foreground/60";
  if (qty < 3) return "text-red-600";
  if (qty <= 7) return "text-amber-600";
  return "text-emerald-600";
}

function listingSalePrice(p: Product): number | null {
  return p.amount ?? p.price ?? null;
}

function familyGroupKey(p: Product): string | null {
  const id = p.familyId != null && String(p.familyId).trim() ? String(p.familyId).trim() : "";
  const name = (p.familyName ?? "").trim();
  if (!id && !name) return null;
  return `${p.accountId ?? ""}::${id || name.toLowerCase()}`;
}

/** Código da família no Mercado Livre (ex.: #8291148670376399), o identificador do produto com todas as variações. */
function parentFamilyCode(products: Product[]): string | null {
  let best = "";
  for (const p of products) {
    const id = p.familyId != null ? String(p.familyId).trim() : "";
    if (id.length > best.length) best = id;
  }
  if (!best) return null;
  if (best.startsWith("#")) return best;
  if (/^\d+$/.test(best)) return `#${best}`;
  return best;
}

type ListingGroup =
  | { kind: "single"; product: Product }
  | { kind: "family"; key: string; name: string; products: Product[] };

function groupListings(products: Product[]): ListingGroup[] {
  const buckets = new Map<string, Product[]>();
  const order: string[] = [];
  for (const p of products) {
    const key = familyGroupKey(p) ?? `single:${p.id}`;
    if (!buckets.has(key)) order.push(key);
    const list = buckets.get(key) ?? [];
    list.push(p);
    buckets.set(key, list);
  }
  return order.flatMap((key): ListingGroup[] => {
    const items = buckets.get(key) ?? [];
    if (key.startsWith("single:") || items.length < 2) {
      return items.map((product) => ({ kind: "single" as const, product }));
    }
    const name = items.map((p) => p.familyName?.trim()).find((n) => !!n) || items[0]?.title || "Anúncio";
    return [{ kind: "family" as const, key, name, products: items }];
  });
}

function productOffersFlex(p: Pick<Product, "isFlex" | "logisticType">): boolean {
  if (p.isFlex) return true;
  const logistic = p.logisticType ?? "";
  return logistic === "self_service" || logistic.includes("self_service");
}

function ProductCard({
  p,
  onEdit,
  onEditListing,
  onDuplicate,
  onCloseListing,
  onListingStatusChange,
  statusMutationPending,
  onFlexChange,
  flexMutationPending,
  accountNickname,
  bulkMode,
  selected,
  onToggleSelect,
  selectable,
}: {
  p: Product;
  onEdit: () => void;
  onEditListing: () => void;
  onDuplicate: () => void;
  onCloseListing: () => void;
  onListingStatusChange: (next: "active" | "paused") => void;
  statusMutationPending: boolean;
  onFlexChange: (enabled: boolean) => void;
  flexMutationPending: boolean;
  accountNickname?: string | null;
  bulkMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (checked: boolean) => void;
  selectable?: boolean;
}) {
  /** Prefer live /prices; fallback to DB fields from sync (GET /items — same idea as ProductDetail). */
  const salePrice = p.amount ?? p.price;
  const listPrice = p.regularAmount ?? p.originalPrice;
  const isPromo =
    listPrice != null &&
    salePrice != null &&
    listPrice > salePrice;

  const isFull = p.logisticType === "fulfillment" || !!p.isFull;
  const isFlex = productOffersFlex(p);
  const isCross = p.logisticType === "cross_docking";

  const qty = p.availableQuantity ?? 0;
  const stockColor = stockTextColor(p.availableQuantity);

  const statusBadgeCls =
    p.status === "active"
      ? "bg-emerald-50 text-emerald-700 border-emerald-200"
      : p.status === "paused"
        ? "bg-amber-50 text-amber-700 border-amber-200"
        : p.status === "closed"
          ? "bg-slate-100 text-slate-500 border-slate-200"
          : p.status === "under_review"
            ? "bg-sky-50 text-sky-700 border-sky-200"
            : "bg-slate-100 text-slate-600 border-slate-200";

  const statusLabel =
    p.status === "active"
      ? "Ativo"
      : p.status === "paused"
        ? "Pausado"
        : p.status === "closed"
          ? "Encerrado"
          : p.status === "under_review"
            ? "Em revisão"
            : (p.status ?? "—");

  const canToggleListingStatus = p.status === "active" || p.status === "paused";
  const canToggleFlex =
    !!p.mlItemId && (p.status === "active" || (isFlex && p.status === "paused"));
  const canCloseListing = p.status === "active" || p.status === "paused";
  const canEditListing = p.status !== "closed";
  const canDuplicate = !isFull && !p.catalogListing;

  const [, navigate] = useLocation();
  const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
  const [variationsOpen, setVariationsOpen] = useState(false);
  const variations = parseVariations(p.variationsJson);
  const outOfStockVariations = variations.filter((v) => v.availableQuantity <= 0).length;

  const openProduct = () => {
    if (window.getSelection()?.toString()) return;
    navigate(`/products/${p.id}`);
  };

  const thumbCls =
    "size-[4.5rem] rounded-lg flex-shrink-0 bg-muted object-cover";

  return (
    <div
      className={cn(
        "bg-card border border-card-border rounded-xl hover:border-primary/40 hover:shadow-sm transition-all overflow-hidden",
        variationsOpen && "border-primary/30",
      )}
    >
    <div className="flex items-center gap-2 px-3 py-2">
      {variations.length > 0 ? (
        <button
          type="button"
          data-testid={`expand-variations-${p.id}`}
          aria-expanded={variationsOpen}
          aria-controls={`variations-panel-${p.id}`}
          aria-label={variationsOpen ? "Ocultar variações" : `Ver ${variations.length} variações`}
          title={variationsOpen ? "Ocultar variações" : "Ver variações"}
          onClick={() => setVariationsOpen((open) => !open)}
          className={cn(
            "relative flex h-9 shrink-0 items-center gap-1 rounded-lg border px-2 transition-colors",
            variationsOpen
              ? "border-primary/40 bg-primary/10 text-primary"
              : "border-border bg-muted/40 text-muted-foreground hover:border-primary/40 hover:bg-accent hover:text-foreground",
          )}
        >
          {variationsOpen ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
          <span className="text-[11px] font-semibold leading-none">Variações ({variations.length})</span>
          {outOfStockVariations > 0 ? (
            <span className="absolute -right-1 -top-1 size-2 rounded-full bg-red-500" title="Há variação sem estoque" />
          ) : null}
        </button>
      ) : null}
      {bulkMode ? (
        <div
          className="flex shrink-0 items-center"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <Checkbox
            checked={!!selected}
            disabled={!selectable}
            onCheckedChange={(checked) => onToggleSelect?.(checked === true)}
            aria-label={selected ? "Desmarcar anúncio" : "Selecionar anúncio"}
          />
        </div>
      ) : null}
      <div
        role="link"
        tabIndex={0}
        aria-label={p.title ?? `Abrir produto ${p.id}`}
        onPointerDown={(e) => {
          pointerDownRef.current = { x: e.clientX, y: e.clientY };
        }}
        onClick={(e) => {
          const start = pointerDownRef.current;
          pointerDownRef.current = null;
          if (start) {
            const dx = Math.abs(e.clientX - start.x);
            const dy = Math.abs(e.clientY - start.y);
            // Drag to select text — don't navigate
            if (dx > 5 || dy > 5) return;
          }
          openProduct();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openProduct();
          }
        }}
        className="flex flex-1 min-w-0 items-center gap-2 cursor-pointer select-text"
      >
        {p.thumbnail ? (
          <img
            src={p.thumbnail}
            alt=""
            className={`${thumbCls} ${qty === 0 ? "grayscale opacity-50" : ""}`}
          />
        ) : (
          <div className={`${thumbCls} flex items-center justify-center`}>
            <Package className="w-6 h-6 text-muted-foreground/40" />
          </div>
        )}

        <div className="flex-1 min-w-0">
          <p className="text-foreground text-sm truncate font-medium" title={p.title ?? ""}>
            {p.title ?? p.id}
          </p>
          {p.mlItemId ? (
            <p
              className="text-[11px] font-mono font-semibold text-foreground truncate mt-0.5 tabular-nums"
              title={`ID do anúncio no Mercado Livre: ${p.mlItemId}`}
            >
              {p.mlItemId}
            </p>
          ) : null}
          <div className="flex items-center gap-2 mt-0.5 min-w-0 overflow-hidden">
            <span className="text-[10px] text-muted-foreground font-mono truncate shrink min-w-0">
              <span className="font-sans font-semibold not-italic">SKU:</span> {p.sku ?? "—"}
            </span>
            {accountNickname && (
              <span className="text-[10px] text-muted-foreground truncate shrink-0 max-w-[140px]" title={accountNickname}>
                {accountNickname}
              </span>
            )}
          </div>
          <div className="sm:hidden flex items-center justify-between gap-2 mt-1">
            <span className={`text-sm font-bold tabular-nums ${stockColor}`}>
              {qty} <span className="text-[10px] text-muted-foreground font-medium">un.</span>
            </span>
            <span className="flex flex-col items-end gap-0 min-w-0">
              {isPromo && listPrice != null ? (
                <span className="text-muted-foreground text-[10px] line-through leading-none">
                  {formatCurrency(listPrice)}
                </span>
              ) : null}
              <span className="text-amber-600 text-sm font-semibold truncate">
                {formatCurrency(salePrice)}
              </span>
            </span>
          </div>

          <div className="flex items-center gap-0.5 mt-1 min-w-0 flex-nowrap overflow-x-auto overflow-y-hidden [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
            {isPromo && (
              <span
                className="inline-flex items-center justify-center size-5 rounded-md text-red-600 bg-red-50 border border-red-200 shrink-0"
                title="Promoção"
                aria-label="Promoção"
              >
                <Tag className="w-3 h-3" aria-hidden />
              </span>
            )}
            {isFull && (
              <span
                className="inline-flex items-center justify-center size-5 rounded-md bg-sky-50 text-sky-700 border border-sky-200 shrink-0"
                title="Full (Fulfillment)"
                aria-label="Full, envio Fulfillment"
              >
                <Warehouse className="w-3 h-3" aria-hidden />
              </span>
            )}
            {isFlex && (
              <span
                className="inline-flex items-center justify-center size-5 rounded-md bg-orange-50 text-orange-700 border border-orange-200 shrink-0"
                title="Flex"
                aria-label="Flex"
              >
                <Zap className="w-3 h-3" aria-hidden />
              </span>
            )}
            {isCross && (
              <span
                className="inline-flex items-center justify-center size-5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 shrink-0"
                title="Cross docking"
                aria-label="Cross docking"
              >
                <Truck className="w-3 h-3" aria-hidden />
              </span>
            )}
            {p.catalogListing && (
              <span
                className="inline-flex items-center justify-center size-5 rounded-md bg-violet-50 text-violet-700 border border-violet-200 shrink-0"
                title="Catálogo"
                aria-label="Anúncio de catálogo"
              >
                <Library className="w-3 h-3" aria-hidden />
              </span>
            )}
            {p.videoId && (
              <span
                className="inline-flex items-center justify-center size-5 rounded-md bg-rose-50 text-rose-700 border border-rose-200 shrink-0"
                title="Anúncio com clip de vídeo"
                aria-label="Anúncio com clip de vídeo"
              >
                <Clapperboard className="w-3 h-3" aria-hidden />
              </span>
            )}
          </div>
        </div>

        <div className="hidden sm:flex flex-col items-end gap-1.5 flex-shrink-0 min-w-[120px]">
          <div className="flex items-center gap-1 justify-end">
            <span className={`text-lg font-bold leading-none tabular-nums ${stockColor}`}>{qty}</span>
            <span className="text-[10px] text-muted-foreground font-medium">un.</span>
            {qty > 0 && qty < 3 && <AlertTriangle className="w-3 h-3 text-red-500 shrink-0" />}
            {qty >= 3 && qty <= 7 && <AlertCircle className="w-3 h-3 text-amber-500 shrink-0" />}
          </div>
          <p className="text-amber-600 text-sm font-semibold">{formatCurrency(salePrice)}</p>
          {isPromo && listPrice != null ? (
            <p className="text-muted-foreground text-[10px] line-through">{formatCurrency(listPrice)}</p>
          ) : null}
        </div>
      </div>

      <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
        <div className="flex items-center gap-1">
          {p.permalink && (
            <button
              type="button"
              className="w-8 h-8 flex items-center justify-center rounded-lg text-muted-foreground hover:text-primary hover:bg-accent border border-border hover:border-primary/40 transition-colors"
              title="Ver no Mercado Livre"
              onClick={() => window.open(p.permalink!, "_blank", "noopener,noreferrer")}
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          )}
          {canDuplicate && (
            <button
              type="button"
              onClick={onDuplicate}
              className="w-8 h-8 flex items-center justify-center rounded-lg text-muted-foreground hover:text-primary hover:bg-accent border border-border hover:border-primary/40 transition-colors"
              title="Replicar anúncio"
            >
              <Copy className="w-3.5 h-3.5" />
            </button>
          )}
          {canEditListing && (
            <button
              type="button"
              onClick={onEditListing}
              className="w-8 h-8 flex items-center justify-center rounded-lg text-muted-foreground hover:text-primary hover:bg-accent border border-border hover:border-primary/40 transition-colors"
              title="Editar anúncio"
            >
              <FileEdit className="w-3.5 h-3.5" />
            </button>
          )}
          {!isFull && (
            <button
              type="button"
              onClick={onEdit}
              className="w-8 h-8 flex items-center justify-center rounded-lg text-muted-foreground hover:text-primary hover:bg-accent border border-border hover:border-primary/40 transition-colors"
              title="Editar estoque"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
          )}
          {canCloseListing && (
            <button
              type="button"
              onClick={onCloseListing}
              className="w-8 h-8 flex items-center justify-center rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10 border border-border hover:border-destructive/40 transition-colors"
              title="Encerrar anúncio"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <div className="flex items-center gap-1">
          {canToggleFlex ? (
            <div
              className="flex shrink-0 items-center justify-center gap-0.5 rounded-lg border border-orange-200 bg-orange-50/60 p-1"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <Zap
                className={`w-3 h-3 ${isFlex ? "text-orange-600" : "text-orange-300"}`}
                aria-hidden
              />
              <Switch
                checked={isFlex}
                disabled={flexMutationPending}
                title={isFlex ? "Desativar Flex" : "Ativar Flex"}
                aria-label={isFlex ? "Desativar Flex" : "Ativar Flex"}
                onCheckedChange={(checked) => {
                  onFlexChange(checked);
                }}
              />
            </div>
          ) : null}
          {canToggleListingStatus ? (
            <div
              className="flex shrink-0 items-center justify-center rounded-lg border border-border bg-muted/30 p-1"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <Switch
                checked={p.status === "active"}
                disabled={statusMutationPending}
                title={p.status === "active" ? "Pausar anúncio" : "Ativar anúncio"}
                aria-label={p.status === "active" ? "Pausar anúncio" : "Ativar anúncio"}
                onCheckedChange={(checked) => {
                  onListingStatusChange(checked ? "active" : "paused");
                }}
              />
            </div>
          ) : (
            <span className={`text-[10px] font-medium px-2 py-1 rounded-lg border ${statusBadgeCls}`}>{statusLabel}</span>
          )}
        </div>
      </div>
    </div>
    {variationsOpen && variations.length > 0 ? (
      <div className="border-t border-border bg-muted/25 px-3 py-2" id={`variations-panel-${p.id}`} data-testid={`variations-panel-${p.id}`}>
        <div className="hidden sm:grid sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_6.5rem_5.75rem_4.5rem] gap-x-3 px-2 pb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          <span>Variação</span>
          <span>SKU</span>
          <span className="text-right">Preço</span>
          <span className="text-right">Estoque</span>
          <span className="text-right">Vendidos</span>
        </div>
        <div className="space-y-1">
          {variations.map((v) => {
            const label = v.attributes.map((a) => a.value).filter(Boolean).join(" | ") || v.sku || "Variação";
            const detail = v.attributes.map((a) => `${a.name}: ${a.value}`).join(" · ");
            const empty = v.availableQuantity <= 0;
            return (
              <div
                key={v.id}
                data-testid={`card-variation-${v.id}`}
                className={cn(
                  "grid grid-cols-1 gap-1 rounded-lg border-l-2 border-primary/20 px-2 py-2 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_6.5rem_5.75rem_4.5rem] sm:items-center sm:gap-x-3",
                  empty ? "bg-red-50" : v.availableQuantity < 3 ? "bg-amber-50/80" : "bg-background",
                )}
              >
                <div className="flex min-w-0 items-center gap-2">
                  {v.pictureUrl ? (
                    <img src={v.pictureUrl} alt="" loading="lazy" className="size-10 shrink-0 rounded-md bg-muted object-cover" />
                  ) : (
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted">
                      <Package className="size-4 text-muted-foreground/50" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-foreground" title={detail || label}>{label}</p>
                    <p className="truncate text-[10px] text-muted-foreground" title={detail}>
                      {detail || `Variação ${v.id}`}
                    </p>
                  </div>
                </div>
                <p className="truncate font-mono text-[11px] text-muted-foreground">
                  <span className="font-sans font-semibold sm:hidden">SKU </span>
                  {v.sku ?? "—"}
                </p>
                <p className="text-sm font-semibold tabular-nums text-amber-600 sm:text-right">
                  <span className="mr-1 text-[10px] font-medium text-muted-foreground sm:hidden">Preço</span>
                  {formatCurrency(v.price)}
                </p>
                <p className={cn("text-sm font-bold tabular-nums sm:text-right", empty ? "text-red-600" : stockTextColor(v.availableQuantity))}>
                  <span className="mr-1 text-[10px] font-medium text-muted-foreground sm:hidden">Estoque</span>
                  {empty ? "Sem estoque" : <>{v.availableQuantity} <span className="text-[10px] font-medium text-muted-foreground">un.</span></>}
                </p>
                <p className="text-sm tabular-nums text-muted-foreground sm:text-right">
                  <span className="mr-1 text-[10px] font-medium text-muted-foreground sm:hidden">Vendidos</span>
                  {v.soldQuantity}
                </p>
              </div>
            );
          })}
        </div>
      </div>
    ) : null}
    </div>
  );
}

function FamilyGroup({
  name,
  products,
  children,
}: {
  name: string;
  products: Product[];
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const qty = products.reduce((sum, p) => sum + (p.availableQuantity ?? 0), 0);
  const outOfStock = products.filter((p) => (p.availableQuantity ?? 0) <= 0).length;
  const prices = products
    .map((p) => listingSalePrice(p))
    .filter((n): n is number => n != null);
  const minPrice = prices.length ? Math.min(...prices) : null;
  const maxPrice = prices.length ? Math.max(...prices) : null;
  const thumb = products.find((p) => p.thumbnail)?.thumbnail ?? null;
  const familyCode = parentFamilyCode(products);

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border bg-card",
        open ? "border-primary/40" : "border-card-border",
      )}
      data-testid="family-group"
    >
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          data-testid="family-toggle"
          aria-expanded={open}
          aria-label={open ? "Ocultar variações" : `Ver ${products.length} variações`}
          onClick={() => setOpen((value) => !value)}
          className={cn(
            "flex h-9 shrink-0 items-center gap-1 rounded-lg border px-2 transition-colors",
            open
              ? "border-primary/40 bg-primary/10 text-primary"
              : "border-border bg-muted/40 text-foreground hover:border-primary/40 hover:bg-accent",
          )}
        >
          {open ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
          <span className="text-xs font-bold tabular-nums">{products.length}</span>
        </button>
        {thumb ? (
          <img src={thumb} alt="" className="size-[4.5rem] shrink-0 rounded-lg bg-muted object-cover" />
        ) : (
          <div className="flex size-[4.5rem] shrink-0 items-center justify-center rounded-lg bg-muted">
            <Package className="size-6 text-muted-foreground/40" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground" title={name}>
            {name}
          </p>
          {familyCode ? (
            <p
              className="mt-0.5 truncate font-mono text-[11px] font-semibold tabular-nums text-foreground"
              title={`Código da família no Mercado Livre: ${familyCode}`}
              data-testid="family-code"
            >
              {familyCode}
            </p>
          ) : null}
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {products.length} variações
          </p>
          {outOfStock > 0 ? (
            <span className="mt-1 inline-flex rounded-md bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
              {outOfStock} sem estoque
            </span>
          ) : null}
        </div>
        <div className="hidden max-w-[11rem] shrink-0 flex-col items-end gap-1 text-right sm:flex">
          <p className={cn("text-lg font-bold leading-none tabular-nums", stockTextColor(qty))}>
            {qty} <span className="text-[10px] font-medium text-muted-foreground">un.</span>
          </p>
          <p className="text-sm font-semibold tabular-nums text-amber-600">
            {minPrice == null
              ? "—"
              : maxPrice != null && maxPrice - minPrice >= 0.01
                ? `${formatCurrency(minPrice)} – ${formatCurrency(maxPrice)}`
                : formatCurrency(minPrice)}
          </p>
        </div>
      </div>
      {open ? (
        <div className="space-y-2 border-t border-border bg-muted/30 px-2 py-2" data-testid="family-variations">
          {children}
        </div>
      ) : null}
    </div>
  );
}

function SkeletonCard() {
  return (
    <div className="min-h-[4.5rem] bg-card border border-card-border rounded-xl animate-pulse flex items-center gap-2 px-3 py-2">
      <div className="size-[4.5rem] rounded-lg bg-muted flex-shrink-0" />
      <div className="flex-1 space-y-2 py-0.5 min-w-0">
        <div className="h-3.5 bg-muted rounded w-2/3" />
        <div className="h-2.5 bg-muted rounded w-2/5" />
        <div className="h-2.5 bg-muted rounded w-1/3" />
      </div>
      <div className="hidden sm:flex flex-col items-end gap-1.5 flex-shrink-0 w-[120px]">
        <div className="h-4 w-12 bg-muted rounded ml-auto" />
        <div className="h-3.5 w-16 bg-muted rounded ml-auto" />
      </div>
      <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
        <div className="h-8 w-[4.25rem] bg-muted rounded-lg" />
        <div className="h-7 w-11 bg-muted rounded-lg" />
      </div>
    </div>
  );
}

export default function Products() {
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [listBootstrap] = useState(() => getInitialProductsListState());
  const listScrollElRef = useRef<HTMLDivElement>(null);
  const listFiltersRef = useRef({
    page: 1,
    limit: 10 as RowsOption,
    search: "",
    listingFilter: "all",
    accountId: "all",
    view: "cards" as ProductsListView,
  });
  const pendingScrollRestoreRef = useRef<number | null>(
    listBootstrap.pendingScrollRestore,
  );
  const scrollTopSnapshotRef = useRef(0);

  const [, setSearchParams] = useSearchParams();
  const currentSearchStr = useSearch();

  const [search, setSearch] = useState(() => listBootstrap.search);
  const [listingFilter, setListingFilter] = useState(() => listBootstrap.listingFilter);
  const [accountId, setAccountId] = useState(() => listBootstrap.accountId);
  const [page, setPage] = useState(() => listBootstrap.page);
  const [limit, setLimit] = useState<RowsOption>(() => listBootstrap.limit);
  const [view, setView] = useState<ProductsListView>(() => listBootstrap.view);
  const [stockDialog, setStockDialog] = useState<StockUpdateDialog | null>(
    null
  );
  const [newQuantity, setNewQuantity] = useState("");
  const [listingPickerOpen, setListingPickerOpen] = useState(false);
  const [closeDialog, setCloseDialog] = useState<{
    productId: string;
    title: string;
    mlItemId?: string | null;
  } | null>(null);
  const [duplicateDialog, setDuplicateDialog] = useState<{
    productId: string;
    accountId: string;
    title: string;
    mlItemId?: string | null;
  } | null>(null);
  const [duplicateTargetAccountId, setDuplicateTargetAccountId] = useState("");
  const [bulkModeEnabled, setBulkModeEnabled] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkConfirm, setBulkConfirm] = useState<
    "pause" | "activate" | "flex-on" | "flex-off" | null
  >(null);

  const params = {
    page,
    limit,
    ...(search.trim() ? { search: search.trim() } : {}),
    ...(listingFilter !== "all"
      ? {
          listing_filter:
            listingFilter as (typeof ListProductsListingFilter)[keyof typeof ListProductsListingFilter],
        }
      : {}),
    ...(accountId !== "all" ? { account_id: accountId } : {}),
  };

  const pickerListParams = useMemo(
    () => ({
      page: 1,
      limit: PICKER_LIST_LIMIT,
      picker: true,
      ...(listingFilter !== "all"
        ? {
            listing_filter:
              listingFilter as (typeof ListProductsListingFilter)[keyof typeof ListProductsListingFilter],
          }
        : {}),
      ...(accountId !== "all" ? { account_id: accountId } : {}),
    }),
    [listingFilter, accountId],
  );

  const allListingsForPicker = useListProducts(pickerListParams, {
    query: {
      queryKey: getListProductsQueryKey(pickerListParams),
      enabled: listingPickerOpen || bulkModeEnabled,
      staleTime: 60_000,
    },
  });

  const selectableFiltered = useMemo(() => {
    const items = (allListingsForPicker.data?.data ?? []) as ProductWithVariations[];
    return items.filter((p) => listingMatchesPickerFilter(p, search) && isSelectableForBulk(p));
  }, [allListingsForPicker.data, search]);

  const selectableIds = useMemo(() => selectableFiltered.map((p) => p.id), [selectableFiltered]);

  const selectedProducts = useMemo(() => {
    const byId = new Map(selectableFiltered.map((p) => [p.id, p]));
    return [...selectedIds].map((id) => byId.get(id)).filter(Boolean) as Product[];
  }, [selectedIds, selectableFiltered]);

  const pauseCount = selectedProducts.filter((p) => p.status === "active").length;
  const activateCount = selectedProducts.filter((p) => p.status === "paused").length;
  const enableFlexCount = selectedProducts.filter(
    (p) => !!p.mlItemId && p.status === "active" && !productOffersFlex(p),
  ).length;
  const disableFlexCount = selectedProducts.filter(
    (p) =>
      !!p.mlItemId &&
      (p.status === "active" || p.status === "paused") &&
      productOffersFlex(p),
  ).length;

  const selectedSelectableCount = selectableIds.filter((id) => selectedIds.has(id)).length;
  const allSelectableSelected =
    selectableIds.length > 0 && selectedSelectableCount === selectableIds.length;
  const someSelectableSelected = selectedSelectableCount > 0 && !allSelectableSelected;

  useEffect(() => {
    setSelectedIds(new Set());
  }, [search, listingFilter, accountId]);

  useEffect(() => {
    if (!bulkModeEnabled) {
      setSelectedIds(new Set());
    }
  }, [bulkModeEnabled]);

  const handleMasterCheckbox = (checked: boolean) => {
    if (checked) {
      setSelectedIds(new Set(selectableIds));
    } else {
      setSelectedIds(new Set());
    }
  };

  const toggleSelect = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const filteredPickerListings = useMemo(() => {
    const items = (allListingsForPicker.data?.data ?? []) as ProductWithVariations[];
    return items.filter((p) => listingMatchesPickerFilter(p, search));
  }, [allListingsForPicker.data, search]);

  const { data, isLoading, isFetching } = useListProducts(params, {
    query: { queryKey: getListProductsQueryKey(params), refetchInterval: 30000 },
  });

  useEffect(() => {
    const want = serializeProductsListFilters({
      page,
      limit,
      search,
      listingFilter,
      accountId,
      view,
    });
    if (areProductListQueriesEquivalent(want, currentSearchStr)) return;
    if (want) {
      const sp = new URLSearchParams(want);
      setSearchParams(Object.fromEntries(sp), { replace: true });
    } else {
      setSearchParams({}, { replace: true });
    }
  }, [page, limit, search, listingFilter, accountId, view, currentSearchStr, setSearchParams]);

  const { data: notifData } = useListNotifications(
    { is_read: false, limit: 99 },
    { query: { queryKey: getListNotificationsQueryKey({ is_read: false, limit: 99 }), refetchInterval: 30000 } },
  );

  const stockNotifCount = notifData?.data?.filter(
    (n) => n.type === NotificationType.stock_update || n.type === NotificationType.low_stock,
  ).length ?? 0;

  const prevStockNotifCountRef = useRef<number | null>(null);

  useEffect(() => {
    if (prevStockNotifCountRef.current === null) {
      prevStockNotifCountRef.current = stockNotifCount;
      return;
    }
    if (stockNotifCount > prevStockNotifCountRef.current) {
      toast({
        title: "Estoque atualizado pelo Mercado Livre",
        description: "Um ou mais produtos tiveram o estoque atualizado.",
      });
      queryClient.invalidateQueries({ queryKey: getListProductsQueryKey(params) });
    }
    prevStockNotifCountRef.current = stockNotifCount;
  }, [stockNotifCount]);

  const products: Product[] =
    (data as { data?: Product[] } | null)?.data ?? [];
  const pagination = (
    data as {
      pagination?: { total: number; totalPages: number };
    } | null
  )?.pagination;

  useEffect(() => {
    const el = listScrollElRef.current;
    if (!el) return;
    scrollTopSnapshotRef.current = el.scrollTop;
    const onScroll = () => {
      scrollTopSnapshotRef.current = el.scrollTop;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    listFiltersRef.current = { page, limit, search, listingFilter, accountId, view };
  }, [page, limit, search, listingFilter, accountId, view]);

  useEffect(() => {
    return () => {
      const { page: p, limit: l, search: q, listingFilter: lf, accountId: acc, view: v } =
        listFiltersRef.current;
      writeStoredProductsListUi({
        page: p,
        limit: l,
        search: q,
        listingFilter: lf,
        accountId: acc,
        view: v,
        scrollTop: scrollTopSnapshotRef.current,
      });
    };
  }, []);

  useLayoutEffect(() => {
    if (isLoading || isFetching) return;
    if (pendingScrollRestoreRef.current === null) return;
    const y = pendingScrollRestoreRef.current;
    pendingScrollRestoreRef.current = null;
    const el = listScrollElRef.current;
    if (!el) return;
    el.scrollTop = y;
    requestAnimationFrame(() => {
      el.scrollTop = y;
      requestAnimationFrame(() => {
        el.scrollTop = y;
      });
    });
  }, [isLoading, isFetching, products]);

  const { data: accountsData } = useListAccounts();
  const accounts = (
    accountsData as {
      data?: { id: string; mlNickname?: string | null }[];
    } | null
  )?.data ?? [];

  const accountNicknameMap = Object.fromEntries(
    accounts.map((a) => [a.id, a.mlNickname ?? null])
  );

  const [syncingSkus, setSyncingSkus] = useState<Set<string>>(new Set());

  const { mutate: syncSku } = useSyncSkuStock({
    mutation: {
      onMutate: (vars) => {
        const sku = vars.data.sku;
        setSyncingSkus((prev) => new Set([...prev, sku]));
        toast({
          title: "Sincronizando estoque…",
          description: `Aguarde enquanto o estoque do SKU ${sku} é sincronizado entre os anúncios.`,
        });
      },
      onSuccess: (data) => {
        setSyncingSkus((prev) => {
          const next = new Set(prev);
          next.delete(data.sku);
          return next;
        });
        queryClient.invalidateQueries({ queryKey: getListProductsQueryKey({}) });
        toast({
          title: "Estoque sincronizado",
          description: `SKU ${data.sku}: ${data.synced} anúncio(s) atualizado(s) para ${data.newStock} un.`,
        });
      },
      onError: (err, vars) => {
        const sku = vars.data.sku;
        setSyncingSkus((prev) => {
          const next = new Set(prev);
          next.delete(sku);
          return next;
        });
        const msg =
          (err as { payload?: { error?: { message?: string } } })?.payload?.error?.message ??
          "Não foi possível sincronizar o estoque.";
        toast({
          variant: "destructive",
          title: "Erro ao sincronizar",
          description: msg,
        });
      },
    },
  });

  const { mutate: updateSingleStock, isPending: updatingSingle } =
    useUpdateProductStock({
      mutation: {
        onSuccess: () => {
          queryClient.invalidateQueries({
            queryKey: getListProductsQueryKey({}),
          });
          setStockDialog(null);
          setNewQuantity("");
          toast({
            title: "Estoque atualizado",
            description: "Estoque do SKU atualizado em todos os anúncios.",
          });
        },
        onError: (err) => {
          const msg =
            (
              err as {
                payload?: { error?: { message?: string } };
              }
            )?.payload?.error?.message ?? "Não foi possível atualizar o estoque.";
          toast({
            variant: "destructive",
            title: "Erro ao atualizar",
            description: msg,
          });
        },
      },
    });

  const {
    mutate: updateListingStatus,
    isPending: updatingListingStatus,
    variables: listingStatusVariables,
  } = useUpdateProductListingStatus({
    mutation: {
      onSuccess: (_, vars) => {
        queryClient.invalidateQueries({ queryKey: getListProductsQueryKey({}) });
        const next = vars.data.status;
        toast({
          title: next === "active" ? "Anúncio ativado" : "Anúncio pausado",
          description:
            next === "active"
              ? "O anúncio voltou ao ar no Mercado Livre."
              : "O anúncio foi pausado no Mercado Livre.",
        });
      },
      onError: (err) => {
        const msg =
          (err as { payload?: { error?: { message?: string } } })?.payload?.error?.message ??
          "Não foi possível alterar o status do anúncio.";
        toast({
          variant: "destructive",
          title: "Erro ao alterar status",
          description: msg,
        });
      },
    },
  });

  const { mutate: bulkUpdateListingStatus, isPending: bulkUpdatingListingStatus } =
    useBulkUpdateProductListingStatus({
      mutation: {
        onSuccess: (data, vars) => {
          queryClient.invalidateQueries({ queryKey: getListProductsQueryKey({}) });
          const action = vars.data.status === "paused" ? "pause" : "activate";
          toast(bulkListingStatusToastContent(action, data.results));
          const okIds = new Set(
            (data.results ?? []).filter((r) => r.ok && !r.skipped).map((r) => r.productId),
          );
          setSelectedIds((prev) => {
            const next = new Set(prev);
            for (const id of okIds) next.delete(id);
            return next;
          });
          setBulkConfirm(null);
        },
        onError: (err) => {
          toast({
            variant: "destructive",
            title: "Erro na ação em massa",
            description: bulkListingStatusErrorMessage(err),
          });
          setBulkConfirm(null);
        },
      },
    });

  const runBulkStatusUpdate = (action: "pause" | "activate") => {
    const ids =
      action === "pause"
        ? selectedProducts.filter((p) => p.status === "active").map((p) => p.id)
        : selectedProducts.filter((p) => p.status === "paused").map((p) => p.id);
    if (ids.length === 0) return;
    bulkUpdateListingStatus({
      data: {
        status: action === "pause" ? "paused" : "active",
        product_ids: ids,
      },
    });
  };

  const { mutate: updateProductFlex, isPending: updatingFlex, variables: flexVariables } =
    useUpdateProductFlex({
      mutation: {
        onSuccess: (data, vars) => {
          queryClient.invalidateQueries({ queryKey: getListProductsQueryKey({}) });
          const enabledNow = data.isFlex ?? vars.data.enabled;
          toast({
            title: enabledNow ? "Flex ativado" : "Flex desativado",
            description: enabledNow
              ? "O anúncio passou a oferecer Mercado Envios Flex."
              : "O anúncio deixou de oferecer Mercado Envios Flex.",
          });
        },
        onError: (err) => {
          const msg =
            (err as { payload?: { error?: { message?: string } } })?.payload?.error?.message ??
            "Não foi possível alterar o Flex do anúncio.";
          toast({
            variant: "destructive",
            title: "Erro ao alterar Flex",
            description: msg,
          });
        },
      },
    });

  const { mutate: bulkUpdateFlex, isPending: bulkUpdatingFlex } = useBulkUpdateProductFlex({
    mutation: {
      onSuccess: (data, vars) => {
        queryClient.invalidateQueries({ queryKey: getListProductsQueryKey({}) });
        toast(bulkFlexToastContent(vars.data.enabled, data.results));
        const okIds = new Set(
          (data.results ?? []).filter((r) => r.ok && !r.skipped).map((r) => r.productId),
        );
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const id of okIds) next.delete(id);
          return next;
        });
        setBulkConfirm(null);
      },
      onError: (err) => {
        toast({
          variant: "destructive",
          title: "Erro na ação em massa",
          description: bulkFlexErrorMessage(err),
        });
        setBulkConfirm(null);
      },
    },
  });

  const runBulkFlexUpdate = (enabled: boolean) => {
    const ids = enabled
      ? selectedProducts
          .filter((p) => !!p.mlItemId && p.status === "active" && !productOffersFlex(p))
          .map((p) => p.id)
      : selectedProducts
          .filter(
            (p) =>
              !!p.mlItemId &&
              (p.status === "active" || p.status === "paused") &&
              productOffersFlex(p),
          )
          .map((p) => p.id);
    if (ids.length === 0) return;
    bulkUpdateFlex({
      data: {
        enabled,
        product_ids: ids,
      },
    });
  };

  const { mutate: duplicateListing, isPending: duplicatingListing } = useDuplicateProduct({
    mutation: {
      onSuccess: (data) => {
        queryClient.invalidateQueries({ queryKey: getListProductsQueryKey({}) });
        setDuplicateDialog(null);
        toast({
          title: "Anúncio replicado",
          description: `Novo anúncio ${data.product.mlItemId ?? ""} criado com sucesso.`,
        });
      },
      onError: (err) => {
        const msg =
          (err as { payload?: { error?: { message?: string } } })?.payload?.error?.message ??
          "Não foi possível replicar o anúncio.";
        toast({
          variant: "destructive",
          title: "Erro ao replicar",
          description: msg,
        });
      },
    },
  });

  const { mutate: closeListing, isPending: closingListing } = useDeleteProduct({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getListProductsQueryKey({}) });
        setCloseDialog(null);
        toast({
          title: "Anúncio encerrado",
          description: "O anúncio foi encerrado no Mercado Livre.",
        });
      },
      onError: (err) => {
        const msg =
          (err as { payload?: { error?: { message?: string } } })?.payload?.error?.message ??
          "Não foi possível encerrar o anúncio.";
        toast({
          variant: "destructive",
          title: "Erro ao encerrar",
          description: msg,
        });
      },
    },
  });

  const handleStockUpdate = () => {
    if (!stockDialog || !newQuantity) return;
    const qty = Number(newQuantity);
    updateSingleStock({
      id: stockDialog.productId,
      data: { quantity: qty },
    });
  };

  const openStockDialog = (p: Product) => {
    setStockDialog({
      productId: p.id,
      sku: p.sku ?? null,
      title: p.title ?? p.id,
      mlItemId: p.mlItemId ?? null,
    });
    setNewQuantity("");
  };

  const totalPages = pagination?.totalPages ?? 1;
  const total = pagination?.total ?? 0;

  const filteredTotalForBulk = allListingsForPicker.data?.pagination?.total ?? total;
  const filteredOverLimit = bulkModeEnabled && filteredTotalForBulk > PICKER_LIST_LIMIT;

  const selectCls =
    "bg-input border border-border text-xs rounded-lg px-2.5 h-7 text-foreground focus:outline-none focus:ring-1 focus:ring-primary";

  return (
    <div className="h-full flex flex-col overflow-hidden bg-background">
      <div className="sticky top-0 z-10 bg-background border-b border-border flex-shrink-0 px-4 py-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-base font-bold text-foreground">Produtos</h1>
            <p className="text-muted-foreground text-xs">
              {total} anúncio{total === 1 ? "" : "s"} encontrado{total === 1 ? "" : "s"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href={
                accountId !== "all"
                  ? `/reports/listings?account=${encodeURIComponent(accountId)}`
                  : "/reports/listings"
              }
            >
              <Button type="button" size="sm" variant="outline" className="h-7 text-xs gap-1">
                <Printer className="w-3.5 h-3.5" />
                Relatório A4
              </Button>
            </Link>
            <Link href="/products/new">
              <Button size="sm" className="h-7 text-xs gap-1">
                <Plus className="w-3.5 h-3.5" />
                Criar anúncio
              </Button>
            </Link>
            {ROWS_OPTIONS.map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => {
                  setLimit(n);
                  setPage(1);
                }}
                className={`px-2 py-1 rounded-lg text-[10px] font-semibold transition-colors ${
                  limit === n ? "bg-primary text-primary-foreground" : "border border-border text-muted-foreground hover:bg-accent"
                }`}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div
            className="relative flex-1 min-w-[160px] max-w-xs"
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setListingPickerOpen(false);
              }
            }}
          >
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none z-[1]" />
            <input
              type="text"
              placeholder="MLB, SKU ou título — várias palavras em qualquer ordem"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              onFocus={() => setListingPickerOpen(true)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setListingPickerOpen(false);
              }}
              className={`w-full bg-input border border-border text-xs rounded-lg pl-8 py-1.5 text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary ${search ? "pr-9" : "pr-3"}`}
              aria-label="Buscar por MLB, SKU ou descrição"
              aria-expanded={listingPickerOpen}
              aria-haspopup="listbox"
              role="combobox"
              autoComplete="off"
            />
            {search ? (
              <button
                type="button"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent z-[1]"
                onClick={() => {
                  setSearch("");
                  setPage(1);
                  setListingPickerOpen(false);
                }}
                aria-label="Limpar busca"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : null}
            {listingPickerOpen ? (
              <div
                className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-y-auto rounded-md border border-border bg-popover py-1 text-popover-foreground shadow-md"
                role="listbox"
                aria-label="Anúncios disponíveis"
              >
                {allListingsForPicker.isLoading && (
                  <div className="flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                    Carregando anúncios…
                  </div>
                )}
                {allListingsForPicker.isError && (
                  <div className="space-y-1 px-3 py-2">
                    <p className="text-sm text-destructive">Não foi possível carregar a lista de anúncios.</p>
                    {allListingsForPicker.error instanceof Error && allListingsForPicker.error.message ? (
                      <p className="text-xs text-muted-foreground break-words">{allListingsForPicker.error.message}</p>
                    ) : null}
                  </div>
                )}
                {!allListingsForPicker.isLoading &&
                  !allListingsForPicker.isError &&
                  filteredPickerListings.length === 0 && (
                    <p className="px-3 py-2 text-sm text-muted-foreground">Nenhum anúncio encontrado.</p>
                  )}
                {!allListingsForPicker.isLoading &&
                  !allListingsForPicker.isError &&
                  filteredPickerListings.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      role="option"
                      className="flex w-full gap-2 px-3 py-2 text-left text-sm hover:bg-accent"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        if (!p.mlItemId) return;
                        setSearch(p.mlItemId);
                        setPage(1);
                        setListingPickerOpen(false);
                      }}
                    >
                      {p.thumbnail ? (
                        <img
                          src={p.thumbnail}
                          alt=""
                          className="size-9 shrink-0 rounded-md border border-border bg-muted object-cover"
                        />
                      ) : (
                        <div className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-muted">
                          <Package className="h-4 w-4 text-muted-foreground/50" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono text-[10px] text-muted-foreground">{p.mlItemId}</p>
                        <p className="line-clamp-2 text-sm font-medium leading-tight text-foreground">
                          {p.title ?? "—"}
                        </p>
                        {p.sku ? (
                          <p className="mt-0.5 line-clamp-1 text-[10px] text-muted-foreground font-mono">SKU {p.sku}</p>
                        ) : null}
                      </div>
                    </button>
                  ))}
                {!allListingsForPicker.isLoading &&
                  !allListingsForPicker.isError &&
                  (allListingsForPicker.data?.pagination?.total ?? 0) > PICKER_LIST_LIMIT && (
                    <p className="px-3 py-2 text-[10px] text-muted-foreground border-t border-border leading-snug">
                      Lista limitada a {PICKER_LIST_LIMIT} anúncios neste escopo. Digite para refinar ou ajuste os
                      filtros.
                    </p>
                  )}
              </div>
            ) : null}
          </div>

          <select
            value={listingFilter}
            onChange={(e) => {
              setListingFilter(e.target.value);
              setPage(1);
            }}
            className={`${selectCls} min-w-[11rem]`}
            aria-label="Filtro por status ou tipo de anúncio"
          >
            <option value="all">Todos os anúncios</option>
            <optgroup label="Status">
              <option value="active">Ativo</option>
              <option value="paused">Pausado</option>
              <option value="closed">Encerrado</option>
              <option value="under_review">Em revisão</option>
            </optgroup>
            <optgroup label="Tipo">
              <option value="flex">Flex</option>
              <option value="full">Full</option>
              <option value="cross">Cross-docking</option>
              <option value="promo">Promo</option>
              <option value="catalog">Catálogo</option>
            </optgroup>
            <optgroup label="Estrutura">
              <option value="with_variations">Só com variações</option>
            </optgroup>
          </select>

          {accounts.length > 0 && (
            <select
              value={accountId}
              onChange={(e) => {
                setAccountId(e.target.value);
                setPage(1);
              }}
              className={selectCls}
            >
              <option value="all">Todas as contas</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.mlNickname ?? a.id.slice(0, 8)}
                </option>
              ))}
            </select>
          )}
          <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-2.5 h-7">
            <Switch
              id="bulk-mode"
              checked={bulkModeEnabled}
              onCheckedChange={setBulkModeEnabled}
              aria-label="Ação em massa"
            />
            <label htmlFor="bulk-mode" className="text-xs text-foreground whitespace-nowrap cursor-pointer">
              Ação em massa
            </label>
          </div>
        </div>
        {bulkModeEnabled ? (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-3 py-2">
            <div className="flex items-center gap-2">
              <Checkbox
                checked={allSelectableSelected ? true : someSelectableSelected ? "indeterminate" : false}
                disabled={selectableIds.length === 0 || allListingsForPicker.isLoading}
                onCheckedChange={(checked) => handleMasterCheckbox(checked === true)}
                aria-label="Selecionar todos do filtro"
              />
              <span className="text-xs text-foreground">
                Selecionar todos do filtro ({selectableIds.length})
              </span>
            </div>
            <span className="text-xs text-muted-foreground">
              {selectedIds.size} selecionado{selectedIds.size === 1 ? "" : "s"}
            </span>
            <div className="flex flex-wrap items-center gap-2 ml-auto">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                disabled={pauseCount === 0 || bulkUpdatingListingStatus || bulkUpdatingFlex}
                onClick={() => setBulkConfirm("pause")}
              >
                Pausar em massa ({pauseCount})
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-7 text-xs"
                disabled={activateCount === 0 || bulkUpdatingListingStatus || bulkUpdatingFlex}
                onClick={() => setBulkConfirm("activate")}
              >
                Ativar em massa ({activateCount})
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs border-orange-200 text-orange-700 hover:bg-orange-50"
                disabled={enableFlexCount === 0 || bulkUpdatingListingStatus || bulkUpdatingFlex}
                onClick={() => setBulkConfirm("flex-on")}
              >
                Ativar Flex ({enableFlexCount})
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs border-orange-200 text-orange-700 hover:bg-orange-50"
                disabled={disableFlexCount === 0 || bulkUpdatingListingStatus || bulkUpdatingFlex}
                onClick={() => setBulkConfirm("flex-off")}
              >
                Desativar Flex ({disableFlexCount})
              </Button>
            </div>
            {allListingsForPicker.isLoading ? (
              <span className="flex items-center gap-1 text-[10px] text-muted-foreground w-full">
                <Loader2 className="h-3 w-3 animate-spin" />
                Carregando anúncios do filtro…
              </span>
            ) : null}
            {filteredOverLimit ? (
              <p className="text-[10px] text-amber-600 w-full leading-snug">
                O filtro retorna mais de {PICKER_LIST_LIMIT} anúncios. A seleção em massa considera no
                máximo {PICKER_LIST_LIMIT}. Refine os filtros para incluir todos.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      <div ref={listScrollElRef} className="flex-1 overflow-y-auto px-4 py-3">
        {isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 8 }).map((_, i) => (
              <SkeletonCard key={i} />
            ))}
          </div>
        ) : products.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-24">
            <Package className="w-10 h-10 text-muted-foreground/30 mb-3" />
            <p className="text-muted-foreground text-sm">Nenhum produto encontrado</p>
            <p className="text-muted-foreground/80 text-xs mt-1 text-center max-w-xs">
              Tente ajustar os filtros ou a busca
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {(() => {
              const skuCountMap = new Map<string, number>();
              for (const p of products) {
                if (!p.isFull && p.sku) {
                  skuCountMap.set(p.sku, (skuCountMap.get(p.sku) ?? 0) + 1);
                }
              }
              const multiSkus = new Set(
                [...skuCountMap.entries()].filter(([, c]) => c > 1).map(([s]) => s),
              );
              const shownSyncSkus = new Set<string>();

              const renderCard = (p: Product) => {
                const showSync = !!(p.sku && !p.isFull && multiSkus.has(p.sku) && !shownSyncSkus.has(p.sku));
                if (showSync) shownSyncSkus.add(p.sku!);
                return (
                  <div key={p.id}>
                    {showSync && (
                      <div className="flex items-center gap-2 mb-1 px-1">
                        <span className="text-[10px] font-mono text-muted-foreground/60 truncate">
                          SKU {p.sku}
                        </span>
                        <button
                          type="button"
                          disabled={syncingSkus.has(p.sku!)}
                          onClick={() => syncSku({ data: { sku: p.sku! } })}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium border border-border text-muted-foreground hover:text-primary hover:border-primary/40 hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                          title={`Sincronizar estoque de todos os anúncios com SKU ${p.sku}`}
                        >
                          <RefreshCw className={`w-2.5 h-2.5 ${syncingSkus.has(p.sku!) ? "animate-spin" : ""}`} />
                          Sincronizar Estoque
                        </button>
                      </div>
                    )}
                    <ProductCard
                      p={p}
                      bulkMode={bulkModeEnabled}
                      selected={selectedIds.has(p.id)}
                      selectable={isSelectableForBulk(p)}
                      onToggleSelect={(checked) => toggleSelect(p.id, checked)}
                      onEdit={() => openStockDialog(p)}
                      onEditListing={() => navigate(`/products/${p.id}/edit`)}
                      onDuplicate={() => {
                        setDuplicateTargetAccountId(p.accountId ?? accounts[0]?.id ?? "");
                        setDuplicateDialog({
                          productId: p.id,
                          accountId: p.accountId ?? "",
                          title: p.title ?? p.id,
                          mlItemId: p.mlItemId,
                        });
                      }}
                      onCloseListing={() =>
                        setCloseDialog({
                          productId: p.id,
                          title: p.title ?? p.id,
                          mlItemId: p.mlItemId,
                        })
                      }
                      onListingStatusChange={(next) => {
                        if (p.status === next) return;
                        updateListingStatus({ id: p.id, data: { status: next } });
                      }}
                      statusMutationPending={
                        updatingListingStatus && listingStatusVariables?.id === p.id
                      }
                      onFlexChange={(enabled) => {
                        if (productOffersFlex(p) === enabled) return;
                        updateProductFlex({ id: p.id, data: { enabled } });
                      }}
                      flexMutationPending={updatingFlex && flexVariables?.id === p.id}
                      accountNickname={p.accountId ? accountNicknameMap[p.accountId] : null}
                    />
                  </div>
                );
              };

              return groupListings(products).map((group) => {
                if (group.kind === "single") return renderCard(group.product);
                return (
                  <FamilyGroup key={group.key} name={group.name} products={group.products}>
                    {group.products.map((p) => renderCard(p))}
                  </FamilyGroup>
                );
              });
            })()}
          </div>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-between mt-4 py-2">
            <p className="text-muted-foreground text-xs">
              Página {page} de {totalPages} · {total} registros
            </p>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
                className="w-7 h-7 rounded-lg border border-border text-muted-foreground hover:bg-accent disabled:opacity-30 flex items-center justify-center transition-colors"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <div className="flex items-center gap-1">
                {(() => {
                  const btnCls = (n: number) =>
                    `w-7 h-7 rounded-lg text-[10px] font-semibold transition-colors ${page === n ? "bg-primary text-primary-foreground" : "border border-border text-muted-foreground hover:bg-accent"}`;
                  const ellipsis = (key: string) => (
                    <span key={key} className="text-muted-foreground text-xs px-0.5">…</span>
                  );
                  const btn = (n: number) => (
                    <button key={n} onClick={() => setPage(n)} className={btnCls(n)}>{n}</button>
                  );
                  if (totalPages <= 7) {
                    return Array.from({ length: totalPages }, (_, i) => btn(i + 1));
                  }
                  const delta = 1;
                  const left = Math.max(2, page - delta);
                  const right = Math.min(totalPages - 1, page + delta);
                  const pages: React.ReactNode[] = [btn(1)];
                  if (left > 2) pages.push(ellipsis("l"));
                  for (let n = left; n <= right; n++) pages.push(btn(n));
                  if (right < totalPages - 1) pages.push(ellipsis("r"));
                  pages.push(btn(totalPages));
                  return pages;
                })()}
              </div>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="w-7 h-7 rounded-lg border border-border text-muted-foreground hover:bg-accent disabled:opacity-30 flex items-center justify-center transition-colors"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      <Dialog
        open={!!stockDialog}
        onOpenChange={(o) => {
          if (!o) {
            setStockDialog(null);
            setNewQuantity("");
          }
        }}
      >
        <DialogContent
          className={cn(
            "flex w-[min(100%,24rem)] max-w-sm flex-col gap-0 overflow-hidden p-0 shadow-lg",
            "sm:rounded-lg",
          )}
        >
          <div className="flex max-h-[min(90vh,420px)] flex-col overflow-y-auto px-6 pb-4 pt-6 pr-12">
            <DialogHeader className="shrink-0 space-y-3 text-left">
              <DialogTitle className="text-base">Editar Estoque</DialogTitle>
              <DialogDescription>
                Atualiza este SKU em todos os anúncios das suas contas. O estoque do centro Full não muda.
              </DialogDescription>
            </DialogHeader>
            <div className="mt-4 space-y-4">
              <div className="rounded-lg border border-border bg-muted/20 p-3">
                <p className="text-foreground text-xs leading-snug">{stockDialog?.title}</p>
                {stockDialog?.sku && (
                  <p className="text-muted-foreground mt-1.5 font-mono text-[10px]">
                    SKU: {stockDialog.sku}
                  </p>
                )}
                {stockDialog?.mlItemId && (
                  <p
                    className="text-foreground mt-1 font-mono text-[10px] font-medium"
                    title="ID do anúncio no Mercado Livre"
                  >
                    {stockDialog.mlItemId}
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="stock-qty-edit" className="text-sm">
                  Nova quantidade
                </Label>
                <Input
                  id="stock-qty-edit"
                  type="number"
                  min={0}
                  value={newQuantity}
                  onChange={(e) => setNewQuantity(e.target.value)}
                  placeholder="0"
                  className="w-full"
                />
              </div>
            </div>
          </div>
          <DialogFooter className="gap-2 border-t border-border bg-background px-6 py-4 sm:flex-row sm:justify-end">
            <Button
              variant="outline"
              className="w-full sm:w-auto"
              onClick={() => {
                setStockDialog(null);
                setNewQuantity("");
              }}
            >
              Cancelar
            </Button>
            <Button
              className="w-full sm:w-auto"
              onClick={handleStockUpdate}
              disabled={!newQuantity || updatingSingle}
            >
              {updatingSingle ? (
                <RefreshCw className="mr-1 h-4 w-4 animate-spin" />
              ) : null}
              Atualizar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DuplicateListingDialog
        open={!!duplicateDialog}
        onOpenChange={(o) => {
          if (!o) setDuplicateDialog(null);
        }}
        title={duplicateDialog?.title ?? ""}
        mlItemId={duplicateDialog?.mlItemId}
        sourceAccountId={duplicateDialog?.accountId}
        accounts={accounts}
        targetAccountId={duplicateTargetAccountId}
        onTargetAccountChange={setDuplicateTargetAccountId}
        isPending={duplicatingListing}
        onConfirm={() => {
          if (!duplicateDialog || !duplicateTargetAccountId) return;
          duplicateListing({
            id: duplicateDialog.productId,
            data: { targetAccountId: duplicateTargetAccountId },
          });
        }}
      />

      <AlertDialog
        open={bulkConfirm !== null}
        onOpenChange={(o) => {
          if (!o) setBulkConfirm(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {bulkConfirm === "pause"
                ? "Pausar anúncios em massa"
                : bulkConfirm === "activate"
                  ? "Ativar anúncios em massa"
                  : bulkConfirm === "flex-on"
                    ? "Ativar Flex em massa"
                    : "Desativar Flex em massa"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {bulkConfirm === "pause"
                ? `Confirma pausar ${pauseCount} anúncio(s) selecionado(s) no Mercado Livre? Anúncios pausados deixam de aparecer para compradores.`
                : bulkConfirm === "activate"
                  ? `Confirma ativar ${activateCount} anúncio(s) selecionado(s) no Mercado Livre? Eles voltarão a ficar visíveis para compradores.`
                  : bulkConfirm === "flex-on"
                    ? `Confirma ativar Mercado Envios Flex em ${enableFlexCount} anúncio(s) selecionado(s)? A conta precisa já ter Flex ativo no Mercado Livre.`
                    : `Confirma desativar Mercado Envios Flex em ${disableFlexCount} anúncio(s) selecionado(s)?`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkUpdatingListingStatus || bulkUpdatingFlex}>
              Cancelar
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={bulkUpdatingListingStatus || bulkUpdatingFlex}
              onClick={(e) => {
                e.preventDefault();
                if (bulkConfirm === "pause" || bulkConfirm === "activate") {
                  runBulkStatusUpdate(bulkConfirm);
                } else if (bulkConfirm === "flex-on") {
                  runBulkFlexUpdate(true);
                } else if (bulkConfirm === "flex-off") {
                  runBulkFlexUpdate(false);
                }
              }}
            >
              {bulkUpdatingListingStatus || bulkUpdatingFlex ? (
                <>
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                  Processando…
                </>
              ) : bulkConfirm === "pause" ? (
                "Pausar"
              ) : bulkConfirm === "activate" ? (
                "Ativar"
              ) : bulkConfirm === "flex-on" ? (
                "Ativar Flex"
              ) : (
                "Desativar Flex"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <CloseListingDialog
        open={!!closeDialog}
        onOpenChange={(o) => {
          if (!o) setCloseDialog(null);
        }}
        title={closeDialog?.title ?? ""}
        mlItemId={closeDialog?.mlItemId}
        isPending={closingListing}
        onConfirm={() => {
          if (closeDialog) closeListing({ id: closeDialog.productId });
        }}
      />

    </div>
  );
}
