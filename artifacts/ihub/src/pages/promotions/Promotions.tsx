import { useMemo, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import {
  useGetPromotionsSummary,
  useListPromotions,
  useListAccounts,
  useListProducts,
  useRemovePromotionItem,
  listPromotions,
  listPromotionInbox,
  listPromotionItems,
  listPriceDiscountCandidates,
  listLivePromotionOffers,
  getListPromotionInboxQueryKey,
  getListPromotionsQueryKey,
  getGetPromotionsSummaryQueryKey,
  getListProductsQueryKey,
} from "@workspace/api-client-react";
import type { Product, Promotion, PromotionInboxEntry, PromotionItem } from "@workspace/api-client-react";
import { Link } from "wouter";
import { cn, formatCurrency } from "@/lib/utils";
import { hasSellableStock } from "@/components/StockLines";
import {
  Tag,
  Search,
  RefreshCw,
  Package,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Clock,
  CheckSquare,
  Square,
  MinusSquare,
  Plus,
  Percent,
} from "lucide-react";
import { Button } from "@/components/ui/button";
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
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { PromotionTypeBadge, formatDeadline } from "./components/PromotionTypeBadge";
import { LogisticForms } from "./components/ListingLogistics";
import { ActivatePromotionDialog } from "./components/ActivatePromotionDialog";
import { CreatePriceDiscountDialog } from "./components/CreatePriceDiscountDialog";
import { BulkPriceDiscountDialog, type BulkDiscountListing } from "./components/BulkPriceDiscountDialog";
import { PromotionEarningsBlock, calcNetProfit } from "./components/PromotionEarningsBlock";
import {
  bulkActivateToastContent,
  buildBulkActivatePayloadItems,
  bulkActivateErrorMessage,
  activatePromotionItemsSequentially,
} from "./components/bulkActivateFeedback";

const ALL_CANDIDATES = "all-candidates";
const NET_PROFIT_THRESHOLD = 25;
const NET_PROFIT_FROM = 15;

type ProfitBand = "all" | "above" | "below" | "eligible" | "from15" | "activeBelow15";

type ActiveCampaignRef = {
  id: string;
  type: string;
  typeLabel?: string | null;
  name?: string | null;
  accountId: string;
  accountNickname?: string | null;
  deadlineDate?: string | null;
};

const PAGE_SIZES = [50, 100] as const;
type PageSize = (typeof PAGE_SIZES)[number];

const SELLER_CREATED_TYPES = new Set([
  "PRICE_DISCOUNT",
  "SELLER_CAMPAIGN",
  "SELLER_COUPON_CAMPAIGN",
]);

/** Desconto criado pelo vendedor nesta tela. Tira o anúncio da lista. */
const MANUAL_DISCOUNT_TYPE = "PRICE_DISCOUNT";

type MainTab = "candidates" | "created";

const MAIN_TABS: Array<{ value: MainTab; label: string }> = [
  { value: "candidates", label: "Candidatos" },
  { value: "created", label: "Criadas por você" },
];

function entrySelectionKey(entry: PromotionInboxEntry): string {
  return `${entry.promotionId}:${entry.itemId}`;
}

function isNonActivatedItem(entry: PromotionInboxEntry): boolean {
  return entry.itemStatus === "candidate";
}

function hasPositiveStock(entry: { availableQuantity?: number | null }): boolean {
  return (entry.availableQuantity ?? 0) > 0;
}

function entryNetProfitPercent(entry: PromotionInboxEntry): number | null {
  return (
    calcNetProfit({
      netProceeds: entry.netProceeds?.amount,
      promoPrice: entry.suggestedDiscountedPrice,
      taxPercent: entry.taxPercent,
      purchasePrice: entry.purchasePrice,
    })?.percent ?? null
  );
}

function compareProfitDesc(a: PromotionInboxEntry, b: PromotionInboxEntry): number {
  const left = entryNetProfitPercent(a);
  const right = entryNetProfitPercent(b);
  if (left == null && right == null) return 0;
  if (left == null) return 1;
  if (right == null) return -1;
  return right - left;
}

function matchesProfitBand(entry: PromotionInboxEntry, band: ProfitBand): boolean {
  if (band === "all") return true;
  if (band === "activeBelow15") return false;
  const percent = entryNetProfitPercent(entry);
  if (percent == null) return false;
  if (band === "below") return percent < NET_PROFIT_THRESHOLD;
  if (band === "from15") return percent >= NET_PROFIT_FROM;
  return percent > NET_PROFIT_THRESHOLD;
}

function profitBandPhrase(band: Exclude<ProfitBand, "all">): string {
  if (band === "eligible") {
    return `oferta e lucro líquido acima de ${NET_PROFIT_THRESHOLD}%`;
  }
  if (band === "from15") {
    return `lucro líquido a partir de ${NET_PROFIT_FROM}%`;
  }
  if (band === "activeBelow15") {
    return `promoção ativa e lucro líquido abaixo de ${NET_PROFIT_FROM}%`;
  }
  return band === "above"
    ? `lucro líquido acima de ${NET_PROFIT_THRESHOLD}%`
    : `lucro líquido abaixo de ${NET_PROFIT_THRESHOLD}%`;
}

const PARTICIPATING_ITEM_STATUSES = new Set(["started", "pending", "sync_requested", "active"]);

function activeDealPrice(item: PromotionItem): number | null {
  const original = item.originalPrice;
  const options = [item.price, item.suggestedDiscountedPrice].filter(
    (value): value is number => value != null && value > 0,
  );
  if (options.length === 0) return null;
  if (original != null && original > 0) {
    const discounted = options.filter((value) => value < original - 0.009);
    if (discounted.length > 0) return Math.min(...discounted);
  }
  return Math.min(...options);
}

function takeHomeRatio(item: PromotionItem): number | null {
  const deal = activeDealPrice(item);
  const net = item.netProceeds?.amount;
  if (deal == null || deal <= 0 || net == null || !Number.isFinite(net)) return null;
  return net / deal;
}

function activeItemNetPercent(item: PromotionItem): number | null {
  return (
    calcNetProfit({
      netProceeds: item.netProceeds?.amount,
      promoPrice: activeDealPrice(item),
      taxPercent: item.taxPercent,
      purchasePrice: item.purchasePrice,
    })?.percent ?? null
  );
}

function isActiveLowMargin(item: PromotionItem): boolean {
  if (item.status && !PARTICIPATING_ITEM_STATUSES.has(item.status)) return false;
  const net = item.netProceeds?.amount;
  const deal = activeDealPrice(item);
  if (net != null && net <= 0 && deal != null && deal > 0) return true;
  const ratio = takeHomeRatio(item);
  if (ratio != null && ratio < NET_PROFIT_FROM / 100) return true;
  if (item.purchasePrice == null) return false;
  const percent = activeItemNetPercent(item);
  return percent != null && percent < NET_PROFIT_FROM;
}

function isCampaignStillRunning(promo: Promotion): boolean {
  if (promo.status !== "started" && promo.status !== "pending") return false;
  // O desconto por porcentagem vale pela data de cada anúncio. A campanha-mãe
  // às vezes chega com finish_date vencido enquanto a oferta segue ativa no ML.
  if (promo.type === MANUAL_DISCOUNT_TYPE) return true;
  if (!promo.finishDate) return true;
  const end = new Date(promo.finishDate).getTime();
  return Number.isNaN(end) || end >= Date.now();
}

function lowMarginRowKey(entry: PromotionInboxEntry): string {
  const price = Math.round((entry.suggestedDiscountedPrice ?? 0) * 100);
  return `${entry.itemId}:${entry.promotionType}:${price}`;
}

function entryTakeHomePercent(entry: PromotionInboxEntry): number | null {
  const deal = entry.suggestedDiscountedPrice;
  const net = entry.netProceeds?.amount;
  if (deal == null || deal <= 0 || net == null || !Number.isFinite(net)) return null;
  return Math.round((net / deal) * 10000) / 100;
}

function entryAlertPercent(entry: PromotionInboxEntry): number | null {
  const profit = entry.purchasePrice != null ? entryNetProfitPercent(entry) : null;
  const takeHome = entryTakeHomePercent(entry);
  const values = [profit, takeHome].filter((value): value is number => value != null);
  if (values.length === 0) return null;
  return Math.min(...values);
}

function startedItemToInboxEntry(item: PromotionItem, campaign: ActiveCampaignRef): PromotionInboxEntry {
  return promotionItemToInboxEntry(
    { ...item, suggestedDiscountedPrice: activeDealPrice(item) },
    {
      promotionId: campaign.id,
      promotionType: campaign.type,
      promotionTypeLabel: campaign.typeLabel,
      promotionName: campaign.name,
      accountId: campaign.accountId,
      accountNickname: campaign.accountNickname,
      deadlineDate: campaign.deadlineDate,
    },
  );
}

function listingPrice(product: Product): number | null {
  const candidates = [product.regularAmount, product.originalPrice, product.amount, product.price];
  for (const value of candidates) {
    if (value != null && value > 0) return value;
  }
  return null;
}

function canRequestPriceDiscount(product: Product): boolean {
  const type = (product.listingType ?? "").toLowerCase();
  return type !== "free" && type !== "bronze";
}

function priceAbove(listPrice: number | null | undefined, salePrice: number | null | undefined): boolean {
  return listPrice != null && salePrice != null && listPrice > salePrice;
}

function hasActivePricePromotion(product: Product): boolean {
  return (
    priceAbove(product.regularAmount, product.amount) ||
    priceAbove(product.regularAmount, product.price) ||
    priceAbove(product.originalPrice, product.amount) ||
    priceAbove(product.originalPrice, product.price)
  );
}

function parseCampaignValue(value: string): {
  accountId: string;
  promotionId: string;
  promotionType: string;
} | null {
  if (value === ALL_CANDIDATES) return null;
  const [accountId, promotionId, promotionType] = value.split("::");
  if (!accountId || !promotionId || !promotionType) return null;
  return { accountId, promotionId, promotionType };
}

function promotionItemToInboxEntry(
  item: PromotionItem,
  campaign: {
    promotionId: string;
    promotionType: string;
    promotionTypeLabel?: string | null;
    promotionName?: string | null;
    accountId: string;
    accountNickname?: string | null;
    deadlineDate?: string | null;
  },
): PromotionInboxEntry {
  const discountPercent =
    item.originalPrice != null &&
    item.suggestedDiscountedPrice != null &&
    item.originalPrice > 0 &&
    item.suggestedDiscountedPrice < item.originalPrice
      ? Math.round(
          ((item.originalPrice - item.suggestedDiscountedPrice) / item.originalPrice) * 100,
        )
      : null;

  return {
    itemId: item.itemId,
    promotionId: campaign.promotionId,
    promotionType: campaign.promotionType,
    promotionTypeLabel: campaign.promotionTypeLabel,
    promotionName: campaign.promotionName,
    itemStatus: item.status,
    accountId: campaign.accountId,
    accountNickname: campaign.accountNickname,
    originalPrice: item.originalPrice,
    suggestedDiscountedPrice: item.suggestedDiscountedPrice,
    minDiscountedPrice: item.minDiscountedPrice,
    maxDiscountedPrice: item.maxDiscountedPrice,
    maxOriginalPrice: item.maxOriginalPrice,
    stockMin: item.stockMin,
    stockMax: item.stockMax,
    startDate: item.startDate,
    endDate: item.endDate,
    title: item.title,
    sku: item.sku,
    thumbnail: item.thumbnail,
    permalink: item.permalink,
    discountPercent,
    deadlineDate: campaign.deadlineDate,
    availableQuantity: item.availableQuantity,
    offerId: item.offerId,
    netProceeds: item.netProceeds,
    feeSubsidyAmount: item.feeSubsidyAmount,
    taxPercent: item.taxPercent,
    purchasePrice: item.purchasePrice,
    logisticType: item.logisticType,
    isFull: item.isFull,
    isFlex: item.isFlex,
  };
}

function KpiCard({ label, value, accent }: { label: string; value: number; accent?: string }) {
  return (
    <div className="bg-card border border-card-border rounded-xl px-4 py-3">
      <p className={cn("text-2xl font-bold tabular-nums", accent ?? "text-foreground")}>{value}</p>
      <p className="text-xs text-muted-foreground mt-0.5">{label}</p>
    </div>
  );
}

function UnofferedListingCard({
  product,
  selected = false,
  onToggle,
  onCreateDiscount,
  netPercent,
  mlPromotionActive,
}: {
  product: Product;
  selected?: boolean;
  onToggle?: () => void;
  onCreateDiscount: () => void;
  netPercent: number;
  mlPromotionActive: boolean;
}) {
  const price = listingPrice(product);

  return (
    <div className="flex items-center gap-2 bg-card border border-card-border rounded-xl px-3 py-2 hover:border-primary/40 transition-all">
      {onToggle && (
        <button
          type="button"
          onClick={onToggle}
          className="flex-shrink-0 text-muted-foreground hover:text-foreground p-1"
          aria-label={selected ? "Desmarcar" : "Selecionar"}
        >
          {selected ? <CheckSquare className="w-4 h-4 text-primary" /> : <Square className="w-4 h-4" />}
        </button>
      )}
      {product.thumbnail ? (
        <img src={product.thumbnail} alt="" className="size-14 rounded-lg object-cover bg-muted flex-shrink-0" />
      ) : (
        <div className="size-14 rounded-lg bg-muted flex items-center justify-center flex-shrink-0">
          <Package className="w-6 h-6 text-muted-foreground/40" />
        </div>
      )}

      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-foreground truncate">{product.title ?? product.mlItemId}</p>
        <p className="text-[11px] font-mono text-muted-foreground truncate">
          {product.sku ? `SKU ${product.sku} · ` : ""}
          {product.mlItemId}
        </p>
        <div className="flex flex-wrap items-center gap-1.5 mt-1">
          <span className="inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-md border bg-muted text-muted-foreground border-border">
            Candidato a desconto
          </span>
          <span className="inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-md border bg-muted text-muted-foreground border-border">
            {mlPromotionActive ? "Promoção Mercado Livre" : "Candidato Mercado Livre"}
          </span>
          <span className="inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-md border bg-emerald-50 text-emerald-700 border-emerald-200">
            Líquido {netPercent.toLocaleString("pt-BR")}%
          </span>
          <LogisticForms
            logisticType={product.logisticType}
            isFull={product.isFull}
            isFlex={product.isFlex}
          />
          {price != null && <span className="text-xs font-semibold text-foreground">{formatCurrency(price)}</span>}
          {product.account?.mlNickname && (
            <span className="text-xs text-muted-foreground ml-auto truncate">{product.account.mlNickname}</span>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-1 flex-shrink-0">
        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onCreateDiscount}>
          Criar desconto
        </Button>
        {product.permalink && (
          <a
            href={product.permalink}
            target="_blank"
            rel="noopener noreferrer"
            className="text-muted-foreground hover:text-primary p-0.5 self-center"
            title="Abrir no ML"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        )}
      </div>
    </div>
  );
}

function CandidateCard({
  entry,
  selected,
  onToggle,
  onActivate,
  showCampaignName,
}: {
  entry: PromotionInboxEntry;
  selected: boolean;
  onToggle: () => void;
  onActivate: () => void;
  showCampaignName: boolean;
}) {
  const deadline = formatDeadline(entry.deadlineDate);
  const isUrgent = deadline === "Vence hoje" || deadline === "Vence amanhã";

  return (
    <div className="flex items-center gap-2 bg-card border border-card-border rounded-xl px-3 py-2 hover:border-primary/40 transition-all">
      <button
        type="button"
        onClick={onToggle}
        className="flex-shrink-0 text-muted-foreground hover:text-foreground p-1"
        aria-label={selected ? "Desmarcar" : "Selecionar"}
      >
        {selected ? <CheckSquare className="w-4 h-4 text-primary" /> : <Square className="w-4 h-4" />}
      </button>

      {entry.thumbnail ? (
        <img src={entry.thumbnail} alt="" className="size-14 rounded-lg object-cover bg-muted flex-shrink-0" />
      ) : (
        <div className="size-14 rounded-lg bg-muted flex items-center justify-center flex-shrink-0">
          <Package className="w-6 h-6 text-muted-foreground/40" />
        </div>
      )}

      <div className="flex-1 min-w-0">
        {showCampaignName && (
          <p className="text-sm font-semibold text-foreground truncate">
            {entry.promotionName ?? entry.promotionTypeLabel ?? entry.promotionType}
          </p>
        )}
        <p className={cn("text-sm font-medium text-foreground truncate", showCampaignName && "mt-0.5")}>
          {entry.title ?? entry.itemId}
        </p>
        <p className="text-[11px] font-mono text-muted-foreground truncate">
          {entry.sku ? `SKU ${entry.sku} · ` : ""}
          {entry.itemId}
        </p>
        <div className="flex flex-wrap items-center gap-1.5 mt-1">
          {showCampaignName && (
            <PromotionTypeBadge type={entry.promotionType} label={entry.promotionTypeLabel ?? undefined} />
          )}
          <LogisticForms
            logisticType={entry.logisticType}
            isFull={entry.isFull}
            isFlex={entry.isFlex}
          />
          {deadline && (
            <span
              className={cn(
                "inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded-md border",
                isUrgent
                  ? "bg-red-50 text-red-700 border-red-200"
                  : "bg-amber-50 text-amber-700 border-amber-200",
              )}
            >
              <Clock className="w-3 h-3" />
              {deadline}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 mt-1 text-xs">
          {entry.originalPrice != null && (
            <span className="text-muted-foreground line-through">{formatCurrency(entry.originalPrice)}</span>
          )}
          {entry.suggestedDiscountedPrice != null && (
            <span className="font-semibold text-red-600">{formatCurrency(entry.suggestedDiscountedPrice)}</span>
          )}
          {entry.discountPercent != null && (
            <span className="text-red-600 font-medium">-{entry.discountPercent}%</span>
          )}
          {(entry.stockMin != null || entry.stockMax != null) && (
            <span className="text-muted-foreground">
              Estoque permitido: {entry.stockMin ?? 1}
              {entry.stockMax != null ? `–${entry.stockMax}` : ""} un.
            </span>
          )}
          {entry.accountNickname && (
            <span className="text-muted-foreground ml-auto truncate">{entry.accountNickname}</span>
          )}
        </div>
        <PromotionEarningsBlock
          className="mt-1.5"
          netProceedsAmount={entry.netProceeds?.amount}
          feeSubsidyAmount={entry.feeSubsidyAmount}
          taxPercent={entry.taxPercent}
          purchasePrice={entry.purchasePrice}
          promoPrice={entry.suggestedDiscountedPrice}
        />
      </div>

      <div className="flex flex-col gap-1 flex-shrink-0">
        <Button size="sm" variant="default" className="h-7 text-xs" onClick={onActivate}>
          Ativar
        </Button>
        <Link
          href={`/promotions/${encodeURIComponent(entry.promotionId)}?account_id=${entry.accountId}&promotion_type=${entry.promotionType}`}
          className="text-[10px] text-primary hover:underline text-center"
        >
          Ver campanha
        </Link>
        {entry.permalink && (
          <a
            href={entry.permalink}
            target="_blank"
            rel="noopener noreferrer"
            className="text-muted-foreground hover:text-primary p-0.5 self-center"
            title="Abrir no ML"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        )}
      </div>
    </div>
  );
}

function ActiveLowMarginCard({
  entry,
  onLeave,
}: {
  entry: PromotionInboxEntry;
  onLeave: () => void;
}) {
  const percent = entryAlertPercent(entry);
  const deadline = formatDeadline(entry.deadlineDate);
  const isUrgent = deadline === "Vence hoje" || deadline === "Vence amanhã";

  return (
    <div className="flex items-center gap-2 bg-card border border-card-border rounded-xl px-3 py-2 hover:border-primary/40 transition-all">
      {entry.thumbnail ? (
        <img src={entry.thumbnail} alt="" className="size-14 rounded-lg object-cover bg-muted flex-shrink-0" />
      ) : (
        <div className="size-14 rounded-lg bg-muted flex items-center justify-center flex-shrink-0">
          <Package className="w-6 h-6 text-muted-foreground/40" />
        </div>
      )}

      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-foreground truncate">
          {entry.promotionName ?? entry.promotionTypeLabel ?? entry.promotionType}
        </p>
        <p className="text-sm font-medium text-foreground truncate mt-0.5">{entry.title ?? entry.itemId}</p>
        <p className="text-[11px] font-mono text-muted-foreground truncate">
          {entry.sku ? `SKU ${entry.sku} · ` : ""}
          {entry.itemId}
        </p>
        <div className="flex flex-wrap items-center gap-1.5 mt-1">
          <PromotionTypeBadge type={entry.promotionType} label={entry.promotionTypeLabel ?? undefined} />
          <span className="inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-md border bg-emerald-50 text-emerald-700 border-emerald-200">
            Ativa
          </span>
          {percent != null && (
            <span className="inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-md border bg-red-50 text-red-700 border-red-200">
              Líquido {percent.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%
            </span>
          )}
          <LogisticForms logisticType={entry.logisticType} isFull={entry.isFull} isFlex={entry.isFlex} />
          {deadline && (
            <span
              className={cn(
                "inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded-md border",
                isUrgent
                  ? "bg-red-50 text-red-700 border-red-200"
                  : "bg-amber-50 text-amber-700 border-amber-200",
              )}
            >
              <Clock className="w-3 h-3" />
              {deadline}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 mt-1 text-xs">
          {entry.originalPrice != null && (
            <span className="text-muted-foreground line-through">{formatCurrency(entry.originalPrice)}</span>
          )}
          {entry.suggestedDiscountedPrice != null && (
            <span className="font-semibold text-red-600">{formatCurrency(entry.suggestedDiscountedPrice)}</span>
          )}
          {entry.discountPercent != null && (
            <span className="text-red-600 font-medium">-{entry.discountPercent}%</span>
          )}
          {entry.accountNickname && (
            <span className="text-muted-foreground ml-auto truncate">{entry.accountNickname}</span>
          )}
        </div>
        <PromotionEarningsBlock
          className="mt-1.5"
          netProceedsAmount={entry.netProceeds?.amount}
          feeSubsidyAmount={entry.feeSubsidyAmount}
          taxPercent={entry.taxPercent}
          purchasePrice={entry.purchasePrice}
          promoPrice={entry.suggestedDiscountedPrice}
          requirePurchasePrice
        />
      </div>

      <div className="flex flex-col gap-1 flex-shrink-0">
        <Button size="sm" variant="outline" className="h-7 text-xs text-red-700" onClick={onLeave}>
          Sair da promoção
        </Button>
        <Link
          href={`/promotions/${encodeURIComponent(entry.promotionId)}?account_id=${entry.accountId}&promotion_type=${entry.promotionType}&item_status=started`}
          className="text-[10px] text-primary hover:underline text-center"
        >
          Ver campanha
        </Link>
        {entry.permalink && (
          <a
            href={entry.permalink}
            target="_blank"
            rel="noopener noreferrer"
            className="text-muted-foreground hover:text-primary p-0.5 self-center"
            title="Abrir no ML"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        )}
      </div>
    </div>
  );
}

function CreatedPromotionCard({ promo }: { promo: Promotion }) {
  const deadline = formatDeadline(promo.deadlineDate ?? promo.finishDate);
  return (
    <div className="flex items-center gap-3 bg-card border border-card-border rounded-xl px-3 py-3">
      <div className="size-10 rounded-lg bg-rose-50 border border-rose-100 flex items-center justify-center flex-shrink-0">
        <Percent className="w-5 h-5 text-rose-600" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <PromotionTypeBadge type={promo.type} label={promo.typeLabel ?? undefined} />
          <p className="text-sm font-medium text-foreground truncate">
            {promo.name?.trim() || promo.typeLabel || "Promoção própria"}
          </p>
        </div>
        <div className="flex items-center gap-2 mt-1 text-[11px] text-muted-foreground flex-wrap">
          {promo.accountNickname && <span>{promo.accountNickname}</span>}
          {promo.startDate && promo.finishDate && (
            <span>
              {new Date(promo.startDate).toLocaleDateString("pt-BR")} –{" "}
              {new Date(promo.finishDate).toLocaleDateString("pt-BR")}
            </span>
          )}
          {deadline && (
            <span className="inline-flex items-center gap-0.5">
              <Clock className="w-3 h-3" />
              {deadline}
            </span>
          )}
          {promo.candidateCount != null && promo.candidateCount > 0 && (
            <span>{promo.candidateCount} candidato(s)</span>
          )}
        </div>
      </div>
      <Link
        href={`/promotions/${encodeURIComponent(promo.id)}?account_id=${promo.accountId}&promotion_type=${promo.type}`}
      >
        <Button variant="outline" size="sm" className="h-8 text-xs flex-shrink-0">
          Ver
        </Button>
      </Link>
    </div>
  );
}

export default function Promotions() {
  const [mainTab, setMainTab] = useState<MainTab>("candidates");
  const [accountId, setAccountId] = useState<string>("all");
  const [selectedCampaign, setSelectedCampaign] = useState(ALL_CANDIDATES);
  const [search, setSearch] = useState("");
  const [profitBand, setProfitBand] = useState<ProfitBand>("eligible");
  const [pageSize, setPageSize] = useState<PageSize>(50);
  const [page, setPage] = useState(1);
  const [unofferedPage, setUnofferedPage] = useState(1);
  const [mlActivePage, setMlActivePage] = useState(1);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [activateTarget, setActivateTarget] = useState<PromotionInboxEntry | null>(null);
  const [createDiscountOpen, setCreateDiscountOpen] = useState(false);
  const [presetProduct, setPresetProduct] = useState<Product | null>(null);
  const [manualDiscountCreatedIds, setManualDiscountCreatedIds] = useState<Set<string>>(() => new Set());
  const [discountSelected, setDiscountSelected] = useState<Set<string>>(() => new Set());
  const [bulkDiscountOpen, setBulkDiscountOpen] = useState(false);
  const [bulkPending, setBulkPending] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);
  const [removeTarget, setRemoveTarget] = useState<PromotionInboxEntry | null>(null);
  const [removePending, setRemovePending] = useState(false);

  const queryClient = useQueryClient();
  const { toast } = useToast();
  const removePromotion = useRemovePromotionItem();

  const { data: accountsData } = useListAccounts();
  const accounts = accountsData?.data ?? [];

  const accountFilter = accountId === "all" ? undefined : accountId;
  const campaignFilter = parseCampaignValue(selectedCampaign);
  const skuQuery = search.trim();

  const { data: summary, isLoading: summaryLoading } = useGetPromotionsSummary({
    account_id: accountFilter,
    refresh: refreshing,
  });

  const campaignsDropdownParams = {
    account_id: accountFilter,
    status: "active" as const,
    page: 1,
    limit: 100,
    refresh: refreshing,
  };

  const { data: campaignsDropdownData, isLoading: campaignsDropdownLoading } = useListPromotions(
    campaignsDropdownParams,
    {
      query: {
        queryKey: getListPromotionsQueryKey(campaignsDropdownParams),
      },
    },
  );

  const campaignOptions = useMemo(() => {
    const campaigns = campaignsDropdownData?.data ?? [];
    return [
      {
        value: ALL_CANDIDATES,
        label: "Todos os anúncios candidatos",
        hint: summary?.candidateItems ? `${summary.candidateItems} itens` : undefined,
      },
      ...campaigns.map((p) => ({
        value: `${p.accountId}::${p.id}::${p.type}`,
        label: p.name ?? p.typeLabel ?? p.id,
        hint: p.accountNickname ?? undefined,
      })),
    ];
  }, [campaignsDropdownData?.data, summary?.candidateItems]);

  const createdPromotions = useMemo(() => {
    const campaigns = campaignsDropdownData?.data ?? [];
    const q = search.trim().toLowerCase();
    return campaigns.filter((p) => {
      if (!SELLER_CREATED_TYPES.has(p.type)) return false;
      if (!q) return true;
      return (
        (p.name ?? "").toLowerCase().includes(q) ||
        (p.typeLabel ?? "").toLowerCase().includes(q) ||
        (p.id ?? "").toLowerCase().includes(q) ||
        (p.accountNickname ?? "").toLowerCase().includes(q)
      );
    });
  }, [campaignsDropdownData?.data, search]);

  const selectedCampaignMeta = useMemo(() => {
    if (!campaignFilter) return null;
    const promo = campaignsDropdownData?.data?.find(
      (p) =>
        p.accountId === campaignFilter.accountId &&
        p.id === campaignFilter.promotionId &&
        p.type === campaignFilter.promotionType,
    );
    return {
      ...campaignFilter,
      promotionName: promo?.name,
      promotionTypeLabel: promo?.typeLabel,
      accountNickname: promo?.accountNickname,
      deadlineDate: promo?.deadlineDate,
    };
  }, [campaignFilter, campaignsDropdownData?.data]);

  const showUnoffered = mainTab === "candidates" && !campaignFilter && profitBand === "eligible";
  const showActiveLowMargin = mainTab === "candidates" && profitBand === "activeBelow15";

  const catalogParams = {
    account_id: accountFilter,
    listing_filter: "active" as const,
    picker: true,
    page: 1,
    limit: 5000,
  };

  const { data: catalogData, isLoading: catalogLoading } = useListProducts(catalogParams, {
    query: {
      queryKey: getListProductsQueryKey(catalogParams),
      enabled: mainTab === "candidates",
    },
  });

  const inboxEnabled = !campaignFilter && mainTab === "candidates";

  const { data: inboxAll, isLoading: inboxLoading, isError: inboxError } = useQuery({
    queryKey: ["promotions", "inbox-all", accountFilter ?? "all", skuQuery, refreshing],
    enabled: inboxEnabled,
    queryFn: async () => {
      const data: PromotionInboxEntry[] = [];
      let offeredItemIds: string[] | null = null;
      let pageNum = 1;
      let totalPages = 1;
      do {
        const res = await listPromotionInbox({
          account_id: accountFilter,
          search: skuQuery || undefined,
          page: pageNum,
          limit: 100,
          refresh: refreshing && pageNum === 1,
        });
        data.push(...(res.data ?? []));
        if (res.offeredItemIds) offeredItemIds = res.offeredItemIds;
        totalPages = res.pagination?.totalPages ?? 1;
        pageNum += 1;
      } while (pageNum <= totalPages && pageNum <= 40);
      return { data, offeredItemIds };
    },
  });

  const { data: campaignItems, isLoading: itemsLoading, isError: itemsError } = useQuery({
    queryKey: [
      "promotions",
      "campaign-items-all",
      campaignFilter?.accountId ?? "",
      campaignFilter?.promotionId ?? "",
      campaignFilter?.promotionType ?? "",
      skuQuery,
      refreshing,
    ],
    enabled: !!campaignFilter && mainTab === "candidates",
    queryFn: async () => {
      if (!campaignFilter) return [] as PromotionItem[];
      const data: PromotionItem[] = [];
      let pageNum = 1;
      let totalPages = 1;
      do {
        const res = await listPromotionItems(campaignFilter.promotionId, {
          account_id: campaignFilter.accountId,
          promotion_type: campaignFilter.promotionType,
          status: "candidate",
          search: skuQuery || undefined,
          page: pageNum,
          limit: 200,
          refresh: refreshing && pageNum === 1,
        });
        data.push(...(res.data ?? []));
        totalPages = res.pagination?.totalPages ?? 1;
        pageNum += 1;
      } while (pageNum <= totalPages && pageNum <= 20);
      return data;
    },
  });

  const candidateEntries: PromotionInboxEntry[] = useMemo(() => {
    const entries =
      campaignFilter && selectedCampaignMeta
        ? (campaignItems ?? []).map((item) =>
            promotionItemToInboxEntry(item, selectedCampaignMeta),
          )
        : (inboxAll?.data ?? []);
    return entries.filter((e) => isNonActivatedItem(e) && hasPositiveStock(e));
  }, [campaignFilter, selectedCampaignMeta, campaignItems, inboxAll?.data]);

  const visibleEntries = useMemo(
    () => candidateEntries.filter((entry) => matchesProfitBand(entry, profitBand)),
    [candidateEntries, profitBand],
  );

  const needsParticipatingLookup = showUnoffered && !inboxLoading && inboxAll != null;
  const runningPromoParams = {
    account_id: accountFilter,
    status: "started" as const,
    page: 1,
    limit: 100,
    refresh: refreshing,
  };
  const { data: runningPromosData, isLoading: runningPromosLoading } = useListPromotions(
    runningPromoParams,
    {
      query: {
        queryKey: getListPromotionsQueryKey(runningPromoParams),
        enabled: needsParticipatingLookup,
      },
    },
  );
  const pendingDiscountParams = {
    account_id: accountFilter,
    promotion_type: MANUAL_DISCOUNT_TYPE,
    status: "pending" as const,
    page: 1,
    limit: 100,
    refresh: refreshing,
  };
  const { data: pendingDiscountData, isLoading: pendingDiscountLoading } = useListPromotions(
    pendingDiscountParams,
    {
      query: {
        queryKey: getListPromotionsQueryKey(pendingDiscountParams),
        enabled: needsParticipatingLookup,
      },
    },
  );
  const participatingCampaigns = needsParticipatingLookup ? (runningPromosData?.data ?? []) : [];
  const runningCampaignsQuery = useQuery({
    queryKey: ["promotions", "running-campaigns", accountFilter ?? "all", refreshing],
    enabled: showActiveLowMargin && !campaignFilter,
    queryFn: async () => {
      const rows: Promotion[] = [];
      const seen = new Set<string>();
      for (const status of ["started", "pending"] as const) {
        let pageNum = 1;
        let totalPages = 1;
        do {
          const res = await listPromotions({
            account_id: accountFilter,
            status,
            page: pageNum,
            limit: 100,
            refresh: refreshing && pageNum === 1 && status === "started",
          });
          for (const promo of res.data ?? []) {
            if (!isCampaignStillRunning(promo)) continue;
            const key = `${promo.accountId}:${promo.id}:${promo.type}`;
            if (seen.has(key)) continue;
            seen.add(key);
            rows.push(promo);
          }
          totalPages = res.pagination?.totalPages ?? 1;
          pageNum += 1;
        } while (pageNum <= totalPages && pageNum <= 20);
      }
      return rows;
    },
  });
  const activeLowMarginCampaigns = useMemo(() => {
    if (!showActiveLowMargin) return [] as ActiveCampaignRef[];
    if (campaignFilter) {
      if (!selectedCampaignMeta) return [] as ActiveCampaignRef[];
      return [
        {
          id: selectedCampaignMeta.promotionId,
          type: selectedCampaignMeta.promotionType,
          typeLabel: selectedCampaignMeta.promotionTypeLabel,
          name: selectedCampaignMeta.promotionName,
          accountId: selectedCampaignMeta.accountId,
          accountNickname: selectedCampaignMeta.accountNickname,
          deadlineDate: selectedCampaignMeta.deadlineDate,
        },
      ];
    }
    return (runningCampaignsQuery.data ?? []).map((promo) => ({
      id: promo.id,
      type: promo.type,
      typeLabel: promo.typeLabel,
      name: promo.name,
      accountId: promo.accountId,
      accountNickname: promo.accountNickname,
      deadlineDate: promo.deadlineDate,
    }));
  }, [showActiveLowMargin, campaignFilter, selectedCampaignMeta, runningCampaignsQuery.data]);
  const activeLowMarginItemQueries = useQueries({
    queries: activeLowMarginCampaigns.map((promo) => ({
      queryKey: [
        "promotion-active-low-margin",
        promo.accountId,
        promo.id,
        promo.type,
        skuQuery,
        refreshing,
      ],
      queryFn: async () => {
        const data: PromotionItem[] = [];
        const seen = new Set<string>();
        for (const status of ["started", "pending"] as const) {
          let pageNum = 1;
          let totalPages = 1;
          do {
            let res;
            try {
              res = await listPromotionItems(promo.id, {
                account_id: promo.accountId,
                promotion_type: promo.type,
                status,
                search: skuQuery || undefined,
                page: pageNum,
                limit: 200,
                refresh: refreshing && pageNum === 1 && status === "started",
              });
            } catch {
              break;
            }
            for (const item of res.data ?? []) {
              if (seen.has(item.itemId)) continue;
              seen.add(item.itemId);
              data.push(item);
            }
            totalPages = res.pagination?.totalPages ?? 1;
            pageNum += 1;
          } while (pageNum <= totalPages && pageNum <= 30);
        }
        return data;
      },
      enabled: showActiveLowMargin && !!promo.id && !!promo.accountId && !!promo.type,
    })),
  });
  const liveOffersQuery = useQuery({
    queryKey: ["promotions", "live-offers", accountFilter ?? "all", skuQuery, refreshing],
    enabled:
      showActiveLowMargin &&
      (!campaignFilter || campaignFilter.promotionType === MANUAL_DISCOUNT_TYPE),
    queryFn: () =>
      listLivePromotionOffers({
        account_id: accountFilter,
        search: skuQuery || undefined,
        refresh: refreshing || undefined,
      }),
  });
  const activeLowMarginLoading =
    showActiveLowMargin &&
    ((!campaignFilter && runningCampaignsQuery.isLoading) ||
      (!!campaignFilter && campaignsDropdownLoading && !selectedCampaignMeta) ||
      activeLowMarginItemQueries.some((query) => query.isLoading) ||
      liveOffersQuery.isLoading);
  const activeLowMarginError =
    showActiveLowMargin &&
    !activeLowMarginLoading &&
    ((!campaignFilter && runningCampaignsQuery.isError && activeLowMarginCampaigns.length === 0) ||
      (activeLowMarginItemQueries.length > 0 &&
        activeLowMarginItemQueries.every((query) => query.isError)));
  const activeLowMarginEntries = useMemo(() => {
    if (!showActiveLowMargin) return [] as PromotionInboxEntry[];
    const q = skuQuery.toLowerCase();
    const rows: PromotionInboxEntry[] = [];
    const seen = new Set<string>();
    const push = (entry: PromotionInboxEntry) => {
      const key = lowMarginRowKey(entry);
      if (seen.has(key)) return;
      seen.add(key);
      rows.push(entry);
    };
    const matchesQuery = (title: string | null | undefined, sku: string | null | undefined, itemId: string) => {
      if (!q) return true;
      return `${title ?? ""} ${sku ?? ""} ${itemId}`.toLowerCase().includes(q);
    };

    for (const offer of liveOffersQuery.data?.data ?? []) {
      if (campaignFilter) {
        const sameCampaign =
          offer.promotionId === campaignFilter.promotionId &&
          offer.promotionType === campaignFilter.promotionType;
        const percentageDiscount =
          campaignFilter.promotionType === MANUAL_DISCOUNT_TYPE &&
          offer.promotionType === MANUAL_DISCOUNT_TYPE;
        if (!sameCampaign && !percentageDiscount) continue;
      }
      if (!isActiveLowMargin(offer.item)) continue;
      if (!matchesQuery(offer.item.title, offer.item.sku, offer.item.itemId)) continue;
      push(
        startedItemToInboxEntry(offer.item, {
          id: offer.promotionId,
          type: offer.promotionType,
          typeLabel: offer.promotionTypeLabel,
          name: offer.promotionName,
          accountId: offer.accountId,
          accountNickname: offer.accountNickname,
          deadlineDate: offer.deadlineDate,
        }),
      );
    }

    activeLowMarginCampaigns.forEach((promo, index) => {
      for (const item of activeLowMarginItemQueries[index]?.data ?? []) {
        if (!isActiveLowMargin(item)) continue;
        if (!matchesQuery(item.title, item.sku, item.itemId)) continue;
        push(startedItemToInboxEntry(item, promo));
      }
    });
    rows.sort((a, b) => (entryAlertPercent(a) ?? 0) - (entryAlertPercent(b) ?? 0));
    return rows;
  }, [
    showActiveLowMargin,
    skuQuery,
    activeLowMarginCampaigns,
    activeLowMarginItemQueries,
    liveOffersQuery.data,
    campaignFilter,
  ]);
  const activeLowMarginPageCount =
    activeLowMarginEntries.length === 0 ? 0 : Math.ceil(activeLowMarginEntries.length / pageSize);
  const activeLowMarginPageSafe =
    activeLowMarginPageCount === 0 ? 1 : Math.min(page, activeLowMarginPageCount);
  const activeLowMarginSlice = activeLowMarginEntries.slice(
    (activeLowMarginPageSafe - 1) * pageSize,
    activeLowMarginPageSafe * pageSize,
  );
  const mlCampaigns = useMemo(
    () => participatingCampaigns.filter((promo) => !SELLER_CREATED_TYPES.has(promo.type)),
    [participatingCampaigns],
  );
  const manualCampaigns = useMemo(() => {
    const started = participatingCampaigns.filter((promo) => promo.type === MANUAL_DISCOUNT_TYPE);
    const pending = (pendingDiscountData?.data ?? []).filter((promo) => promo.type === MANUAL_DISCOUNT_TYPE);
    const seen = new Set(started.map((promo) => `${promo.accountId}:${promo.id}`));
    return [...started, ...pending.filter((promo) => !seen.has(`${promo.accountId}:${promo.id}`))];
  }, [participatingCampaigns, pendingDiscountData?.data]);
  const otherSellerCampaigns = useMemo(
    () =>
      participatingCampaigns.filter(
        (promo) => SELLER_CREATED_TYPES.has(promo.type) && promo.type !== MANUAL_DISCOUNT_TYPE,
      ),
    [participatingCampaigns],
  );
  const mlItemQueries = useQueries({
    queries: mlCampaigns.map((promo) => ({
      queryKey: ["promotion-active-items", promo.accountId, promo.id, promo.type, "started", refreshing],
      queryFn: () =>
        listPromotionItems(promo.id, {
          account_id: promo.accountId,
          promotion_type: promo.type,
          status: "started",
          page: 1,
          limit: 200,
        }),
      enabled: !!promo.id && !!promo.accountId && !!promo.type,
    })),
  });
  const manualItemQueries = useQueries({
    queries: [...manualCampaigns, ...otherSellerCampaigns].map((promo) => {
      const itemStatus =
        promo.status === "pending" || promo.status === "sync_requested" ? promo.status : "started";
      return {
        queryKey: ["promotion-active-items", promo.accountId, promo.id, promo.type, itemStatus, refreshing],
        queryFn: () =>
          listPromotionItems(promo.id, {
            account_id: promo.accountId,
            promotion_type: promo.type,
            status: itemStatus,
            page: 1,
            limit: 200,
          }),
        enabled: !!promo.id && !!promo.accountId && !!promo.type,
      };
    }),
  });
  const sellerCandidateCampaigns = useMemo(
    () => [...manualCampaigns, ...otherSellerCampaigns],
    [manualCampaigns, otherSellerCampaigns],
  );
  const sellerCandidateQueries = useQueries({
    queries: sellerCandidateCampaigns.map((promo) => ({
      queryKey: ["promotion-seller-candidates", promo.accountId, promo.id, promo.type, refreshing],
      queryFn: () =>
        listPromotionItems(promo.id, {
          account_id: promo.accountId,
          promotion_type: promo.type,
          status: "candidate",
          page: 1,
          limit: 200,
        }),
      enabled: !!promo.id && !!promo.accountId && !!promo.type,
    })),
  });
  const sellerCandidatesLoading =
    needsParticipatingLookup && sellerCandidateQueries.some((query) => query.isLoading);
  const mlCandidateQueries = useQueries({
    queries: mlCampaigns.map((promo) => ({
      queryKey: ["promotion-ml-candidates", promo.accountId, promo.id, promo.type, refreshing],
      queryFn: () =>
        listPromotionItems(promo.id, {
          account_id: promo.accountId,
          promotion_type: promo.type,
          status: "candidate",
          page: 1,
          limit: 200,
        }),
      enabled: !!promo.id && !!promo.accountId && !!promo.type,
    })),
  });
  const participatingLoading =
    needsParticipatingLookup &&
    (runningPromosLoading ||
      pendingDiscountLoading ||
      mlItemQueries.some((query) => query.isLoading) ||
      mlCandidateQueries.some((query) => query.isLoading) ||
      manualItemQueries.some((query) => query.isLoading));

  const offeredIdsFallback = useQuery({
    queryKey: ["promotions", "offered-item-ids", accountFilter ?? "all", refreshing],
    enabled: showUnoffered && !inboxLoading && inboxAll != null && inboxAll.offeredItemIds == null,
    queryFn: async () => {
      const ids = new Set<string>();
      let pageNum = 1;
      let totalPages = 1;
      do {
        const res = await listPromotionInbox({
          account_id: accountFilter,
          page: pageNum,
          limit: 100,
          refresh: refreshing,
        });
        if (res.offeredItemIds) return res.offeredItemIds;
        for (const entry of res.data ?? []) ids.add(entry.itemId);
        totalPages = res.pagination?.totalPages ?? 1;
        pageNum += 1;
      } while (pageNum <= totalPages && pageNum <= 20);
      return [...ids];
    },
  });

  const offeredItemIds = useMemo(() => {
    if (inboxAll?.offeredItemIds) return new Set(inboxAll.offeredItemIds);
    return new Set(offeredIdsFallback.data ?? []);
  }, [inboxAll?.offeredItemIds, offeredIdsFallback.data]);
  const offeredIdsReady = inboxAll?.offeredItemIds != null || offeredIdsFallback.isSuccess;
  const offeredIdsLoading =
    inboxLoading || (inboxAll?.offeredItemIds == null && offeredIdsFallback.isFetching);
  const { manualDiscountIds, mlStartedIds } = useMemo(() => {
    const manual = new Set<string>(manualDiscountCreatedIds);
    const sellerOwned = new Set<string>();
    const started = new Set<string>();
    const eligible: Array<{ promo: Promotion; item: PromotionItem; percent: number }> = [];
    const eligibleIds = new Set<string>();
    const q = skuQuery.toLowerCase();
    const sellerCampaigns = [...manualCampaigns, ...otherSellerCampaigns];
    sellerCampaigns.forEach((promo, index) => {
      const target = promo.type === MANUAL_DISCOUNT_TYPE ? manual : sellerOwned;
      for (const item of manualItemQueries[index]?.data?.data ?? []) target.add(item.itemId);
    });
    mlCampaigns.forEach((promo, index) => {
      for (const item of mlItemQueries[index]?.data?.data ?? []) {
        started.add(item.itemId);
        if (manual.has(item.itemId) || eligibleIds.has(item.itemId)) continue;
        const promoPrice = item.price ?? item.suggestedDiscountedPrice;
        const percent = calcNetProfit({
          netProceeds: item.netProceeds?.amount,
          promoPrice,
          taxPercent: item.taxPercent,
          purchasePrice: item.purchasePrice,
        })?.percent;
        if (percent == null || percent <= NET_PROFIT_THRESHOLD) continue;
        if (q) {
          const haystack = `${item.title ?? ""} ${item.sku ?? ""} ${item.itemId}`.toLowerCase();
          if (!haystack.includes(q)) continue;
        }
        eligibleIds.add(item.itemId);
        eligible.push({ promo, item, percent });
      }
    });
    for (const itemId of sellerOwned) started.add(itemId);
    return { manualDiscountIds: manual, mlStartedIds: started, mlActiveEligible: eligible };
  }, [
    manualDiscountCreatedIds,
    manualCampaigns,
    otherSellerCampaigns,
    manualItemQueries,
    mlCampaigns,
    mlItemQueries,
    skuQuery,
  ]);

  const productByMlId = useMemo(() => {
    const map = new Map<string, Product>();
    for (const product of catalogData?.data ?? []) {
      if (product.mlItemId) map.set(product.mlItemId, product);
    }
    return map;
  }, [catalogData?.data]);

  const unofferedProducts = useMemo(() => {
    if (!showUnoffered || !offeredIdsReady || participatingLoading) return [];
    const q = skuQuery.toLowerCase();
    return (catalogData?.data ?? []).filter((product) => {
      if (!product.mlItemId) return false;
      if (!hasSellableStock(product)) return false;
      if (offeredItemIds.has(product.mlItemId)) return false;
      if (manualDiscountIds.has(product.mlItemId) || mlStartedIds.has(product.mlItemId)) return false;
      if (hasActivePricePromotion(product)) return false;
      if (!q) return true;
      return (
        (product.title ?? "").toLowerCase().includes(q) ||
        (product.sku ?? "").toLowerCase().includes(q) ||
        product.mlItemId.toLowerCase().includes(q)
      );
    });
  }, [showUnoffered, offeredIdsReady, participatingLoading, catalogData?.data, offeredItemIds, manualDiscountIds, mlStartedIds, skuQuery]);

  const priceDiscountProbes = useMemo(
    () =>
      showUnoffered
        ? (catalogData?.data ?? []).flatMap((product) =>
            product.mlItemId &&
            product.accountId &&
            hasSellableStock(product) &&
            canRequestPriceDiscount(product) &&
            !manualDiscountIds.has(product.mlItemId)
              ? [{ accountId: product.accountId, itemId: product.mlItemId }]
              : [],
          )
        : [],
    [showUnoffered, catalogData?.data, manualDiscountIds],
  );

  const {
    data: priceDiscountCandidateIds,
    isLoading: priceDiscountCandidatesLoading,
    isError: priceDiscountCandidatesError,
  } = useQuery({
    queryKey: ["price-discount-candidates", priceDiscountProbes],
    enabled: showUnoffered && !catalogLoading && priceDiscountProbes.length > 0,
    queryFn: async () => {
      const ids = new Set<string>();
      for (let i = 0; i < priceDiscountProbes.length; i += 100) {
        const batch = priceDiscountProbes.slice(i, i + 100);
        const res = await listPriceDiscountCandidates({ items: batch });
        for (const itemId of res.itemIds ?? []) ids.add(itemId);
      }
      return ids;
    },
  });

  const mlPromotionProfit = useMemo(() => {
    const byId = new Map<string, { percent: number | null; active: boolean }>();
    const consider = (itemId: string, active: boolean, percent: number | null) => {
      const prev = byId.get(itemId);
      if (!prev) {
        byId.set(itemId, { percent, active });
        return;
      }
      if (active && !prev.active) {
        byId.set(itemId, { percent, active: true });
        return;
      }
      if (!active && prev.active) return;
      if (percent != null && (prev.percent == null || percent > prev.percent)) {
        byId.set(itemId, { percent, active: prev.active });
      }
    };
    for (const entry of inboxAll?.data ?? []) {
      if (SELLER_CREATED_TYPES.has(entry.promotionType)) continue;
      if (!isNonActivatedItem(entry)) continue;
      consider(entry.itemId, false, entryNetProfitPercent(entry));
    }
    mlCampaigns.forEach((_, index) => {
      for (const item of mlCandidateQueries[index]?.data?.data ?? []) {
        consider(
          item.itemId,
          false,
          calcNetProfit({
            netProceeds: item.netProceeds?.amount,
            promoPrice: item.suggestedDiscountedPrice ?? item.price,
            taxPercent: item.taxPercent,
            purchasePrice: item.purchasePrice,
          })?.percent ?? null,
        );
      }
    });
    mlCampaigns.forEach((_, index) => {
      for (const item of mlItemQueries[index]?.data?.data ?? []) {
        consider(
          item.itemId,
          true,
          calcNetProfit({
            netProceeds: item.netProceeds?.amount,
            promoPrice: item.price ?? item.suggestedDiscountedPrice,
            taxPercent: item.taxPercent,
            purchasePrice: item.purchasePrice,
          })?.percent ?? null,
        );
      }
    });
    return byId;
  }, [inboxAll?.data, mlCampaigns, mlCandidateQueries, mlItemQueries]);

  const candidateUnofferedProducts = useMemo(() => {
    const ids = new Set<string>();
    if (priceDiscountCandidateIds) {
      for (const itemId of priceDiscountCandidateIds) ids.add(itemId);
    }
    manualCampaigns.forEach((_, index) => {
      for (const item of sellerCandidateQueries[index]?.data?.data ?? []) ids.add(item.itemId);
    });
    if (ids.size === 0) return [];
    const q = skuQuery.toLowerCase();
    return (catalogData?.data ?? []).filter((product) => {
      if (!product.mlItemId || !ids.has(product.mlItemId)) return false;
      if (!hasSellableStock(product)) return false;
      if (manualDiscountIds.has(product.mlItemId)) return false;
      if (!canRequestPriceDiscount(product)) return false;
      const offer = mlPromotionProfit.get(product.mlItemId);
      if (!offer || offer.percent == null || offer.percent <= NET_PROFIT_THRESHOLD) return false;
      if (!q) return true;
      return (
        (product.title ?? "").toLowerCase().includes(q) ||
        (product.sku ?? "").toLowerCase().includes(q) ||
        product.mlItemId.toLowerCase().includes(q)
      );
    });
  }, [
    priceDiscountCandidateIds,
    manualCampaigns,
    sellerCandidateQueries,
    catalogData?.data,
    manualDiscountIds,
    skuQuery,
    mlPromotionProfit,
  ]);

  const unofferedTotalPages =
    candidateUnofferedProducts.length === 0
      ? 0
      : Math.ceil(candidateUnofferedProducts.length / pageSize);
  const unofferedPageSafe = unofferedTotalPages === 0 ? 1 : Math.min(unofferedPage, unofferedTotalPages);
  const unofferedSlice = candidateUnofferedProducts.slice(
    (unofferedPageSafe - 1) * pageSize,
    unofferedPageSafe * pageSize,
  );
  const catalogTruncated = (catalogData?.pagination?.total ?? 0) > (catalogData?.data?.length ?? 0);

  const discountTargets = useMemo(() => {
    if (!showUnoffered) return [] as BulkDiscountListing[];
    const byId = new Map<string, BulkDiscountListing>();
    for (const product of candidateUnofferedProducts) {
      if (!product.mlItemId || !product.accountId || byId.has(product.mlItemId)) continue;
      const price = listingPrice(product);
      if (price == null) continue;
      byId.set(product.mlItemId, {
        itemId: product.mlItemId,
        accountId: product.accountId,
        title: product.title ?? null,
        sku: product.sku ?? null,
        thumbnail: product.thumbnail ?? null,
        originalPrice: price,
      });
    }
    return [...byId.values()];
  }, [showUnoffered, candidateUnofferedProducts]);

  const discountTargetIds = useMemo(
    () => new Set(discountTargets.map((listing) => listing.itemId)),
    [discountTargets],
  );
  const selectedDiscountListings = useMemo(
    () => discountTargets.filter((listing) => discountSelected.has(listing.itemId)),
    [discountTargets, discountSelected],
  );
  const allDiscountsSelected =
    discountTargets.length > 0 && selectedDiscountListings.length === discountTargets.length;

  function toggleDiscount(itemId: string) {
    setDiscountSelected((current) => {
      const next = new Set(current);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  }

  const isLoading = campaignFilter ? itemsLoading : inboxLoading;
  const listError = campaignFilter ? itemsError : inboxError;

  async function invalidateAfterBulkActivate() {
    setRefreshing(true);
    await queryClient.invalidateQueries({ queryKey: getListPromotionInboxQueryKey() });
    await queryClient.invalidateQueries({ queryKey: ["promotions", "inbox-all"] });
    await queryClient.invalidateQueries({ queryKey: ["promotions", "campaign-items-all"] });
    await queryClient.invalidateQueries({ queryKey: getListPromotionsQueryKey() });
    await queryClient.invalidateQueries({
      predicate: (q) =>
        typeof q.queryKey[0] === "string" &&
        (q.queryKey[0] as string).includes("/api/promotions/") &&
        (q.queryKey[0] as string).endsWith("/items"),
    });
    await queryClient.invalidateQueries({ queryKey: getGetPromotionsSummaryQueryKey() });
    setTimeout(() => setRefreshing(false), 500);
  }

  function handleRefresh() {
    setRefreshing(true);
    queryClient.invalidateQueries({ queryKey: getGetPromotionsSummaryQueryKey() });
    queryClient.invalidateQueries({ queryKey: getListPromotionInboxQueryKey() });
    queryClient.invalidateQueries({ queryKey: ["promotions", "inbox-all"] });
    queryClient.invalidateQueries({ queryKey: ["promotions", "campaign-items-all"] });
    queryClient.invalidateQueries({ queryKey: getListPromotionsQueryKey() });
    queryClient.invalidateQueries({
      predicate: (q) =>
        typeof q.queryKey[0] === "string" &&
        (q.queryKey[0] as string).includes("/api/promotions/") &&
        (q.queryKey[0] as string).endsWith("/items"),
    });
    setTimeout(() => setRefreshing(false), 500);
  }

  function toggleSelect(itemId: string, promotionId: string) {
    const key = `${promotionId}:${itemId}`;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const matchingEntries = useMemo(
    () =>
      [...visibleEntries.filter((entry) => !manualDiscountIds.has(entry.itemId))].sort(compareProfitDesc),
    [visibleEntries, manualDiscountIds],
  );
  const pageCount = matchingEntries.length === 0 ? 0 : Math.ceil(matchingEntries.length / pageSize);
  const pageSafe = pageCount === 0 ? 1 : Math.min(page, pageCount);
  const listedEntries = matchingEntries.slice((pageSafe - 1) * pageSize, pageSafe * pageSize);

  const currentPageKeys = useMemo(
    () => listedEntries.map(entrySelectionKey),
    [listedEntries],
  );

  const allPageSelected =
    currentPageKeys.length > 0 && currentPageKeys.every((key) => selected.has(key));
  const somePageSelected = currentPageKeys.some((key) => selected.has(key));

  function toggleSelectAll() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allPageSelected) {
        for (const key of currentPageKeys) next.delete(key);
      } else {
        for (const key of currentPageKeys) next.add(key);
      }
      return next;
    });
  }

  async function handleBulkActivate() {
    const entries = listedEntries.filter((e) => selected.has(entrySelectionKey(e)));
    if (entries.length === 0 || bulkPending) return;

    const byPromo = new Map<string, PromotionInboxEntry[]>();
    for (const e of entries) {
      const key = `${e.promotionId}:${e.accountId}:${e.promotionType}`;
      const list = byPromo.get(key) ?? [];
      list.push(e);
      byPromo.set(key, list);
    }

    setBulkPending(true);
    setBulkProgress({ done: 0, total: entries.length });

    try {
      const allResults: Awaited<ReturnType<typeof activatePromotionItemsSequentially>> = [];
      let processed = 0;

      for (const [, group] of byPromo) {
        const first = group[0];
        const payloadItems = buildBulkActivatePayloadItems(group, first.promotionType);
        const results = await activatePromotionItemsSequentially({
          promotionId: first.promotionId,
          accountId: first.accountId,
          promotionType: first.promotionType,
          items: payloadItems,
          onProgress: (done) => {
            setBulkProgress({ done: processed + done, total: entries.length });
          },
        });
        allResults.push(...results);
        processed += group.length;
        setBulkProgress({ done: processed, total: entries.length });
      }

      toast(bulkActivateToastContent(allResults));
      if (allResults.some((r) => r.ok)) {
        setSelected(new Set());
        await invalidateAfterBulkActivate();
      }
    } catch (err) {
      toast({
        title: "Erro na ativação em massa",
        description: bulkActivateErrorMessage(err),
        variant: "destructive",
      });
    } finally {
      setBulkPending(false);
      setBulkProgress(null);
    }
  }

  const showCampaignNameInCards = !campaignFilter;
  const isCreatedTab = mainTab === "created";

  return (
    <div className="h-full overflow-y-auto bg-background">
      <div className="p-4 md:p-6 space-y-4 max-w-4xl mx-auto">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Tag className="w-5 h-5 text-red-600" />
            <h1 className="text-lg font-bold text-foreground">Promoções</h1>
          </div>
          <div className="flex items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" className="h-8">
                  <Plus className="w-4 h-4 mr-1.5" />
                  Criar promoção
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem
                  onClick={() => {
                    setMainTab("created");
                    setCreateDiscountOpen(true);
                  }}
                >
                  <Percent className="w-4 h-4 mr-2 text-rose-600" />
                  Desconto por porcentagem
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button variant="outline" size="sm" onClick={handleRefresh} disabled={refreshing}>
              <RefreshCw className={cn("w-4 h-4 mr-1.5", refreshing && "animate-spin")} />
              Atualizar
            </Button>
          </div>
        </div>

        {!summaryLoading && summary && (
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
            <KpiCard label="Campanhas ativas" value={summary.activeCampaigns} accent="text-emerald-600" />
            <KpiCard label="Candidatos" value={summary.candidateItems} accent="text-red-600" />
            <KpiCard label="Vence hoje" value={summary.expiringToday} accent="text-amber-600" />
          </div>
        )}

        <div className="flex flex-wrap gap-1.5">
          {MAIN_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              onClick={() => {
                setMainTab(tab.value);
                setPage(1);
                setSelected(new Set());
                setSearch("");
              }}
              className={cn(
                "h-8 px-3 rounded-full text-xs font-medium border transition-colors",
                mainTab === tab.value
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-background text-muted-foreground border-border hover:text-foreground hover:border-foreground/30",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2 items-center">
          <Select
            value={accountId}
            onValueChange={(v) => {
              setAccountId(v);
              setSelectedCampaign(ALL_CANDIDATES);
              setPage(1);
              setUnofferedPage(1);
              setMlActivePage(1);
              setDiscountSelected(new Set());
              setSelected(new Set());
            }}
          >
            <SelectTrigger className="w-[160px] h-8 text-xs">
              <SelectValue placeholder="Conta" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todas as contas</SelectItem>
              {accounts.map((a) => (
                <SelectItem key={a.id} value={a.id!}>
                  {a.mlNickname ?? a.id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {!isCreatedTab && (
            <Select
              value={selectedCampaign}
              onValueChange={(v) => {
                setSelectedCampaign(v);
                setPage(1);
                setUnofferedPage(1);
              setMlActivePage(1);
              setDiscountSelected(new Set());
                setSelected(new Set());
              }}
              disabled={campaignsDropdownLoading}
            >
              <SelectTrigger className="w-[220px] h-8 text-xs">
                <SelectValue placeholder="Todos os tipos" />
              </SelectTrigger>
              <SelectContent>
                {campaignOptions.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    <span className="truncate">{o.label}</span>
                    {o.hint && <span className="text-muted-foreground ml-1">· {o.hint}</span>}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {!isCreatedTab && (
            <Select
              value={profitBand}
              onValueChange={(v) => {
                setProfitBand(v as ProfitBand);
                setPage(1);
                setUnofferedPage(1);
              setMlActivePage(1);
              setDiscountSelected(new Set());
                setSelected(new Set());
              }}
            >
              <SelectTrigger className="w-[290px] h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="eligible">Candidatos ao desconto seu</SelectItem>
                <SelectItem value="all">Lucro líquido: todos</SelectItem>
                <SelectItem value="from15">A partir de {NET_PROFIT_FROM}%</SelectItem>
                <SelectItem value="above">Acima de {NET_PROFIT_THRESHOLD}%</SelectItem>
                <SelectItem value="below">Abaixo de {NET_PROFIT_THRESHOLD}%</SelectItem>
                <SelectItem value="activeBelow15">Ativas com líquido abaixo de {NET_PROFIT_FROM}%</SelectItem>
              </SelectContent>
            </Select>
          )}

          {!isCreatedTab && (
            <Select
              value={String(pageSize)}
              onValueChange={(v) => {
                setPageSize(Number(v) as PageSize);
                setPage(1);
                setUnofferedPage(1);
                setDiscountSelected(new Set());
                setSelected(new Set());
              }}
            >
              <SelectTrigger className="w-[140px] h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAGE_SIZES.map((size) => (
                  <SelectItem key={size} value={String(size)}>
                    {size} por página
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          <div className="relative flex-1 min-w-[180px]">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
                setUnofferedPage(1);
              setMlActivePage(1);
              setDiscountSelected(new Set());
                setSelected(new Set());
              }}
              placeholder={
                isCreatedTab
                  ? "Buscar promoção criada..."
                  : "Buscar por SKU, MLB ou título..."
              }
              className="pl-8 h-8 text-xs"
            />
          </div>
        </div>

        {isCreatedTab ? (
          <>
            {campaignsDropdownLoading ? (
              <div className="flex justify-center py-12">
                <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
              </div>
            ) : createdPromotions.length === 0 ? (
              <div className="text-center py-12 space-y-3">
                <p className="text-sm text-muted-foreground">
                  {search.trim()
                    ? `Nenhuma promoção própria para "${search.trim()}".`
                    : "Você ainda não criou promoções personalizadas."}
                </p>
                <Button size="sm" onClick={() => setCreateDiscountOpen(true)}>
                  <Percent className="w-4 h-4 mr-1.5" />
                  Criar desconto por porcentagem
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  {createdPromotions.length} promoção(ões) criada(s) por você
                </p>
                {createdPromotions.map((promo) => (
                  <CreatedPromotionCard key={`${promo.accountId}-${promo.id}-${promo.type}`} promo={promo} />
                ))}
              </div>
            )}
          </>
        ) : (
          <>
        {showActiveLowMargin && (
          <div className="space-y-2">
            {activeLowMarginLoading ? (
              <div className="flex flex-col items-center gap-2 py-12">
                <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
                <p className="text-xs text-muted-foreground">Buscando promoções ativas…</p>
              </div>
            ) : activeLowMarginError ? (
              <div className="text-center py-12 text-sm text-muted-foreground">
                Não foi possível carregar os anúncios com promoção ativa.
              </div>
            ) : activeLowMarginEntries.length === 0 ? (
              <div className="text-center py-12 text-sm text-muted-foreground">
                {skuQuery
                  ? `Nenhum anúncio com promoção ativa e lucro líquido abaixo de ${NET_PROFIT_FROM}% para "${skuQuery}".`
                  : campaignFilter
                    ? `Nenhum anúncio ativo nesta campanha com lucro líquido abaixo de ${NET_PROFIT_FROM}%.`
                    : `Nenhum anúncio com promoção ativa e lucro líquido abaixo de ${NET_PROFIT_FROM}%.`}
              </div>
            ) : (
              <>
                <p className="text-xs text-muted-foreground">
                  {activeLowMarginEntries.length} anúncio(s) com {profitBandPhrase("activeBelow15")}
                  {skuQuery ? ` para "${skuQuery}"` : ""}
                  {campaignFilter && selectedCampaignMeta
                    ? ` em ${selectedCampaignMeta.promotionName ?? selectedCampaignMeta.promotionTypeLabel}`
                    : ""}
                </p>
                {activeLowMarginSlice.map((entry) => {
                  const product = productByMlId.get(entry.itemId);
                  const withLogistics: PromotionInboxEntry =
                    entry.logisticType || entry.isFull || entry.isFlex
                      ? entry
                      : {
                          ...entry,
                          logisticType: product?.logisticType,
                          isFull: product?.isFull,
                          isFlex: product?.isFlex,
                        };
                  return (
                    <ActiveLowMarginCard
                      key={`${entry.promotionId}-${entry.itemId}`}
                      entry={withLogistics}
                      onLeave={() => setRemoveTarget(withLogistics)}
                    />
                  );
                })}
                {activeLowMarginPageCount > 1 && (
                  <div className="flex items-center justify-center gap-2 pt-2">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7"
                      disabled={activeLowMarginPageSafe <= 1}
                      onClick={() => setPage(activeLowMarginPageSafe - 1)}
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </Button>
                    <span className="text-xs text-muted-foreground">
                      {(activeLowMarginPageSafe - 1) * pageSize + 1}–
                      {Math.min(activeLowMarginPageSafe * pageSize, activeLowMarginEntries.length)} de{" "}
                      {activeLowMarginEntries.length}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7"
                      disabled={activeLowMarginPageSafe >= activeLowMarginPageCount}
                      onClick={() => setPage(activeLowMarginPageSafe + 1)}
                    >
                      <ChevronRight className="w-4 h-4" />
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {!showUnoffered && !showActiveLowMargin && listedEntries.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 bg-muted/40 border border-border rounded-lg px-3 py-2">
            <button
              type="button"
              onClick={toggleSelectAll}
              className="flex items-center gap-1.5 text-xs font-medium text-foreground hover:text-primary"
            >
              {allPageSelected ? (
                <CheckSquare className="w-4 h-4 text-primary" />
              ) : somePageSelected ? (
                <MinusSquare className="w-4 h-4 text-primary" />
              ) : (
                <Square className="w-4 h-4 text-muted-foreground" />
              )}
              {allPageSelected ? "Desmarcar todos" : "Selecionar todos"}
              {` (${listedEntries.length})`}
            </button>

            {selected.size > 0 && (
              <>
                <span className="text-xs text-muted-foreground hidden sm:inline">·</span>
                <span className="text-xs text-foreground">{selected.size} selecionado(s)</span>
                <Button
                  size="sm"
                  className="h-7 text-xs ml-auto"
                  onClick={handleBulkActivate}
                  disabled={bulkPending}
                >
                  {bulkPending ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
                      {bulkProgress
                        ? `Ativando ${bulkProgress.done}/${bulkProgress.total}…`
                        : "Ativando…"}
                    </>
                  ) : (
                    "Ativar com preço sugerido"
                  )}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs"
                  onClick={() => setSelected(new Set())}
                >
                  Limpar
                </Button>
              </>
            )}
          </div>
        )}

        {!showUnoffered && !showActiveLowMargin && (isLoading ? (
          <div className="flex justify-center py-12">
            <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
          </div>
        ) : listError ? (
          <div className="text-center py-12 text-sm text-muted-foreground">
            Não foi possível carregar as ofertas de promoção.
          </div>
        ) : candidateEntries.length === 0 ? (
          <div className="text-center py-12 text-sm text-muted-foreground">
            {!campaignFilter
              ? skuQuery
                ? `Nenhum anúncio com oferta de promoção para "${skuQuery}".`
                : "Nenhum anúncio com oferta de promoção no momento."
              : skuQuery
                ? `Nenhum anúncio candidato para "${skuQuery}" nesta campanha.`
                : "Nenhum anúncio candidato nesta campanha."}
          </div>
        ) : matchingEntries.length === 0 ? (
          <div className="text-center py-12 text-sm text-muted-foreground">
            <p>
              {candidateEntries.every((entry) => entryNetProfitPercent(entry) == null)
                ? "Nenhum anúncio tem % Lucro Líquido calculado."
                : `Nenhum anúncio com ${profitBandPhrase(profitBand as Exclude<ProfitBand, "all">)}.`}
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {profitBand !== "all" ? (
              <p className="text-xs text-muted-foreground">
                {matchingEntries.length} anúncio(s) com {profitBandPhrase(profitBand)}
                {skuQuery ? ` para "${skuQuery}"` : ""}
                {campaignFilter && selectedCampaignMeta
                  ? ` em ${selectedCampaignMeta.promotionName ?? selectedCampaignMeta.promotionTypeLabel}`
                  : ""}
              </p>
            ) : (
              <>
                {skuQuery && (
                  <p className="text-xs text-muted-foreground">
                    {matchingEntries.length} resultado(s)
                    {campaignFilter ? " nesta campanha" : ""} para &quot;{skuQuery}&quot;
                  </p>
                )}
                {!campaignFilter && (
                  <p className="text-xs text-muted-foreground">
                    {matchingEntries.length} anúncio(s) não ativado(s) em todas as campanhas
                  </p>
                )}
                {!skuQuery && campaignFilter && selectedCampaignMeta && (
                  <p className="text-xs text-muted-foreground">
                    {matchingEntries.length} anúncio(s) candidato(s) em{" "}
                    {selectedCampaignMeta.promotionName ?? selectedCampaignMeta.promotionTypeLabel}
                  </p>
                )}
              </>
            )}
            {listedEntries.map((entry) => {
              const product = productByMlId.get(entry.itemId);
              const withLogistics: PromotionInboxEntry =
                entry.logisticType || entry.isFull || entry.isFlex
                  ? entry
                  : {
                      ...entry,
                      logisticType: product?.logisticType,
                      isFull: product?.isFull,
                      isFlex: product?.isFlex,
                    };
              return (
                <CandidateCard
                  key={`${entry.promotionId}-${entry.itemId}`}
                  entry={withLogistics}
                  selected={selected.has(entrySelectionKey(entry))}
                  onToggle={() => toggleSelect(entry.itemId, entry.promotionId)}
                  onActivate={() => setActivateTarget(entry)}
                  showCampaignName={showCampaignNameInCards}
                />
              );
            })}
          </div>
        ))}

        {!showUnoffered && !showActiveLowMargin && pageCount > 1 && (
          <div className="flex items-center justify-center gap-2 pt-2">
            <Button
              variant="outline"
              size="sm"
              className="h-7"
              disabled={pageSafe <= 1}
              onClick={() => setPage(pageSafe - 1)}
            >
              <ChevronLeft className="w-4 h-4" />
            </Button>
            <span className="text-xs text-muted-foreground">
              {(pageSafe - 1) * pageSize + 1}–{Math.min(pageSafe * pageSize, matchingEntries.length)} de{" "}
              {matchingEntries.length}
            </span>
            <Button
              variant="outline"
              size="sm"
              className="h-7"
              disabled={pageSafe >= pageCount}
              onClick={() => setPage(pageSafe + 1)}
            >
              <ChevronRight className="w-4 h-4" />
            </Button>
          </div>
        )}

        {showUnoffered && (
          <div className="space-y-2 pt-2">
            {discountTargets.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 bg-muted/40 border border-border rounded-lg px-3 py-2">
                <button
                  type="button"
                  onClick={() => {
                    setDiscountSelected((current) => {
                      if (allDiscountsSelected) return new Set();
                      return new Set(discountTargets.map((listing) => listing.itemId));
                    });
                  }}
                  className="flex items-center gap-1.5 text-xs font-medium text-foreground hover:text-primary"
                >
                  {allDiscountsSelected ? (
                    <CheckSquare className="w-4 h-4 text-primary" />
                  ) : selectedDiscountListings.length > 0 ? (
                    <MinusSquare className="w-4 h-4 text-primary" />
                  ) : (
                    <Square className="w-4 h-4 text-muted-foreground" />
                  )}
                  {allDiscountsSelected ? "Desmarcar todos" : `Selecionar todos (${discountTargets.length})`}
                </button>
                <span className="text-xs text-foreground">
                  {selectedDiscountListings.length > 0
                    ? `${selectedDiscountListings.length} selecionado(s)`
                    : "Marque os anúncios"}
                </span>
                <Button
                  size="sm"
                  className="h-7 text-xs ml-auto"
                  disabled={selectedDiscountListings.length === 0}
                  onClick={() => setBulkDiscountOpen(true)}
                >
                  Vigência e desconto
                </Button>
                {selectedDiscountListings.length > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs"
                    onClick={() => setDiscountSelected(new Set())}
                  >
                    Limpar
                  </Button>
                )}
              </div>
            )}
            {catalogLoading ||
            inboxLoading ||
            sellerCandidatesLoading ||
            participatingLoading ||
            (priceDiscountProbes.length > 0 && priceDiscountCandidatesLoading) ? (
              <div className="flex flex-col items-center gap-2 py-6">
                <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
                <p className="text-xs text-muted-foreground">Verificando candidatos ao desconto seu…</p>
              </div>
            ) : candidateUnofferedProducts.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {priceDiscountCandidatesError
                  ? "Não foi possível confirmar os candidatos ao desconto criado por você."
                  : inboxError
                    ? "Não foi possível confirmar as promoções do Mercado Livre."
                    : skuQuery
                      ? `Nenhum anúncio com os quatro critérios para "${skuQuery}".`
                      : "Nenhum anúncio reúne candidato ao desconto seu, promoção do Mercado Livre e lucro líquido acima de 25%."}
              </p>
            ) : (
              <>
            {candidateUnofferedProducts.length > 0 && (
              <>
                <p className="text-xs text-muted-foreground">
                  {candidateUnofferedProducts.length} anúncio(s) com desconto seu disponível, promoção do Mercado Livre e lucro acima de {NET_PROFIT_THRESHOLD}%
                  {skuQuery ? ` para "${skuQuery}"` : ""}
                </p>
                {unofferedSlice.map((product) => {
                  const offer = product.mlItemId ? mlPromotionProfit.get(product.mlItemId) : undefined;
                  if (!product.mlItemId || offer?.percent == null) return null;
                  return (
                  <UnofferedListingCard
                    key={product.id}
                    product={product}
                    netPercent={offer.percent}
                    mlPromotionActive={offer.active}
                    selected={discountSelected.has(product.mlItemId)}
                    onToggle={
                      discountTargetIds.has(product.mlItemId)
                        ? () => toggleDiscount(product.mlItemId!)
                        : undefined
                    }
                    onCreateDiscount={() => {
                      setPresetProduct(product);
                      setCreateDiscountOpen(true);
                    }}
                  />
                  );
                })}
                {catalogTruncated && (
                  <p className="text-xs text-muted-foreground">
                    A lista considera os primeiros 5.000 anúncios ativos.
                  </p>
                )}
                {unofferedTotalPages > 1 && (
                  <div className="flex items-center justify-center gap-2 pt-1">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7"
                      disabled={unofferedPageSafe <= 1}
                      onClick={() => setUnofferedPage(unofferedPageSafe - 1)}
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </Button>
                    <span className="text-xs text-muted-foreground">
                      {(unofferedPageSafe - 1) * pageSize + 1}–
                      {Math.min(unofferedPageSafe * pageSize, candidateUnofferedProducts.length)} de{" "}
                      {candidateUnofferedProducts.length}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7"
                      disabled={unofferedPageSafe >= unofferedTotalPages}
                      onClick={() => setUnofferedPage(unofferedPageSafe + 1)}
                    >
                      <ChevronRight className="w-4 h-4" />
                    </Button>
                  </div>
                )}
              </>
            )}
              </>
            )}
          </div>
        )}
          </>
        )}
      </div>

      <AlertDialog open={!!removeTarget} onOpenChange={(open) => !open && !removePending && setRemoveTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sair da promoção?</AlertDialogTitle>
            <AlertDialogDescription>
              {removeTarget?.title ?? removeTarget?.itemId} deixa de participar de{" "}
              {removeTarget?.promotionName ?? removeTarget?.promotionTypeLabel ?? "esta campanha"}. O
              desconto ativado deixa de valer no Mercado Livre.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removePending}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={removePending}
              onClick={(event) => {
                event.preventDefault();
                const entry = removeTarget;
                if (!entry) return;
                setRemovePending(true);
                void removePromotion
                  .mutateAsync({
                    promotionId: entry.promotionId,
                    itemId: entry.itemId,
                    params: {
                      account_id: entry.accountId,
                      promotion_type: entry.promotionType,
                      ...(entry.offerId ? { offer_id: entry.offerId } : {}),
                    },
                  })
                  .then(async () => {
                    toast({ title: "Anúncio saiu da promoção" });
                    setRemoveTarget(null);
                    await queryClient.invalidateQueries({ queryKey: ["promotion-active-low-margin"] });
                    await queryClient.invalidateQueries({ queryKey: ["promotions", "live-offers"] });
                  })
                  .catch((err: unknown) => {
                    toast({
                      title: "Não foi possível sair da promoção",
                      description: bulkActivateErrorMessage(err),
                      variant: "destructive",
                    });
                  })
                  .finally(() => setRemovePending(false));
              }}
            >
              {removePending ? "Saindo…" : "Sair da promoção"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {activateTarget && (
        <ActivatePromotionDialog
          open={!!activateTarget}
          onOpenChange={(open) => !open && setActivateTarget(null)}
          promotionId={activateTarget.promotionId}
          promotionType={activateTarget.promotionType}
          accountId={activateTarget.accountId}
          item={activateTarget}
        />
      )}

      <BulkPriceDiscountDialog
        open={bulkDiscountOpen}
        onOpenChange={setBulkDiscountOpen}
        listings={selectedDiscountListings}
        onCreated={(itemIds) => {
          setManualDiscountCreatedIds((current) => {
            const next = new Set(current);
            for (const itemId of itemIds) next.add(itemId);
            return next;
          });
          setDiscountSelected((current) => {
            const next = new Set(current);
            for (const itemId of itemIds) next.delete(itemId);
            return next;
          });
        }}
      />

      <CreatePriceDiscountDialog
        open={createDiscountOpen}
        onOpenChange={(open) => {
          setCreateDiscountOpen(open);
          if (!open) setPresetProduct(null);
        }}
        defaultAccountId={accountId}
        presetProduct={presetProduct}
        onCreated={(itemId) => {
          setManualDiscountCreatedIds((current) => {
            const next = new Set(current);
            next.add(itemId);
            return next;
          });
        }}
      />
    </div>
  );
}
