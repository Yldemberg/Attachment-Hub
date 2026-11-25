import { useEffect, useMemo, useRef, useState } from "react";
import { createPriceDiscount, previewPriceDiscountProfit } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetPromotionsSummaryQueryKey,
  getListPromotionInboxQueryKey,
  getListPromotionsQueryKey,
} from "@workspace/api-client-react";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn, formatCurrency } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { CheckSquare, Loader2, MinusSquare, Package, Square } from "lucide-react";
import {
  calcDiscountPercent,
  calcFinalFromDiscount,
  formatPriceInput,
} from "./promotionActivationConfig";
import { calcNetProfit } from "./PromotionEarningsBlock";

const MIN_DISCOUNT_PERCENT = 5;
const MAX_DISCOUNT_PERCENT = 80;
const MAX_DURATION_DAYS = 14;
const DEFAULT_PERCENT = "10";
const PAGE_SIZE = 20;
const PREVIEW_BATCH = 100;
const PREVIEW_DEBOUNCE_MS = 400;

export type BulkDiscountListing = {
  itemId: string;
  accountId: string;
  title: string | null;
  sku: string | null;
  thumbnail: string | null;
  originalPrice: number;
};

type Draft = {
  percent: string;
  finalPrice: string;
  lastEdited: "percent" | "price";
};

type Mode = "each" | "sku";

function todayIsoDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function daysInclusive(start: string, finish: string): number {
  const [ys, ms, ds] = start.split("-").map(Number);
  const [yf, mf, df] = finish.split("-").map(Number);
  const a = new Date(ys, ms - 1, ds).getTime();
  const b = new Date(yf, mf - 1, df).getTime();
  return Math.floor((b - a) / (24 * 60 * 60 * 1000)) + 1;
}

function parseDecimal(raw: string): number {
  return parseFloat(raw.replace(",", "."));
}

function skuKey(listing: BulkDiscountListing): string {
  const sku = listing.sku?.trim();
  return sku ? `sku:${sku.toLowerCase()}` : `mlb:${listing.itemId}`;
}

function skuLabel(listing: BulkDiscountListing): string {
  return listing.sku?.trim() || listing.itemId;
}

function defaultDraft(original: number): Draft {
  const percent = DEFAULT_PERCENT;
  return {
    percent,
    finalPrice: formatPriceInput(calcFinalFromDiscount(original, parseDecimal(percent))),
    lastEdited: "percent",
  };
}

function dealFor(original: number, draft: Draft): { deal: number; percent: number } | { error: string } {
  if (draft.lastEdited === "price") {
    const deal = parseDecimal(draft.finalPrice);
    if (Number.isNaN(deal) || deal <= 0) return { error: "Preço final inválido" };
    if (deal >= original) return { error: "O preço final precisa ser menor que o original" };
    const percent = calcDiscountPercent(original, deal);
    if (percent < MIN_DISCOUNT_PERCENT || percent > MAX_DISCOUNT_PERCENT) {
      return { error: `Fica em ${percent}%, fora de ${MIN_DISCOUNT_PERCENT}%–${MAX_DISCOUNT_PERCENT}%` };
    }
    return { deal: Math.round(deal * 100) / 100, percent };
  }

  const percent = parseDecimal(draft.percent);
  if (Number.isNaN(percent)) return { error: "Desconto inválido" };
  if (percent < MIN_DISCOUNT_PERCENT || percent > MAX_DISCOUNT_PERCENT) {
    return { error: `Use entre ${MIN_DISCOUNT_PERCENT}% e ${MAX_DISCOUNT_PERCENT}%` };
  }
  const deal = calcFinalFromDiscount(original, percent);
  if (deal <= 0 || deal >= original) return { error: "Preço final inválido" };
  return { deal, percent };
}

function errorMessage(err: unknown): string {
  const raw =
    err && typeof err === "object" && "message" in err
      ? String((err as { message: string }).message)
      : "Não foi possível criar o desconto.";
  return raw.replace(/^HTTP \d+\s*[^:]*:\s*/i, "");
}

function isRateLimitMessage(message: string): boolean {
  return /limite de requisições|rate limited|429/i.test(message);
}

function isSiblingInProcess(message: string): boolean {
  return /oferta desta família|OFFER_SIBLING_CREATION_IN_PROCESS|sibling offer/i.test(message);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type CachedPreview = {
  netProceeds: number | null;
  taxPercent: number | null;
  purchasePrice: number | null;
};

type ProfitView = {
  percentText: string;
  amountText: string;
  tone: "text-emerald-600" | "text-red-600";
  missingPurchase: boolean;
};

type PreviewTarget = {
  accountId: string;
  itemId: string;
  price: number;
};

function previewKey(itemId: string, price: number): string {
  return `${itemId}:${price.toFixed(2)}`;
}

function formatProfitPercent(value: number): string {
  return value.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function profitViewForDeals(
  deals: Array<{ itemId: string; price: number }>,
  cache: Map<string, CachedPreview>,
): ProfitView | "loading" | "unavailable" {
  const rows = deals.map((deal) => {
    const cached = cache.get(previewKey(deal.itemId, deal.price));
    return cached ? { deal, cached } : null;
  });
  if (rows.some((row) => row == null)) return "loading";

  const ready = rows.flatMap((row) => {
    if (!row) return [];
    const profit = calcNetProfit({
      netProceeds: row.cached.netProceeds,
      promoPrice: row.deal.price,
      taxPercent: row.cached.taxPercent,
      purchasePrice: row.cached.purchasePrice,
    });
    if (!profit) return [];
    return [{ profit, missingPurchase: row.cached.purchasePrice == null }];
  });
  if (ready.length === 0) return "unavailable";

  const percents = ready.map((row) => row.profit.percent);
  const amounts = ready.map((row) => row.profit.amount);
  const minPercent = Math.min(...percents);
  const maxPercent = Math.max(...percents);
  const minAmount = Math.min(...amounts);
  const maxAmount = Math.max(...amounts);
  const samePercent = minPercent === maxPercent;
  const sameAmount = minAmount === maxAmount;

  return {
    percentText: samePercent
      ? `% Lucro Líquido: ${formatProfitPercent(minPercent)}%`
      : `% Lucro Líquido de ${formatProfitPercent(minPercent)}% a ${formatProfitPercent(maxPercent)}%`,
    amountText: sameAmount
      ? `$ Lucro Líquido: ${formatCurrency(minAmount)}`
      : `$ Lucro Líquido de ${formatCurrency(minAmount)} a ${formatCurrency(maxAmount)}`,
    tone: minAmount < 0 || minPercent < 0 ? "text-red-600" : "text-emerald-600",
    missingPurchase: ready.some((row) => row.missingPurchase),
  };
}

function resolveCardProfit(
  cardKey: string,
  deals: Array<{ itemId: string; price: number }>,
  cache: Map<string, CachedPreview>,
  last: Map<string, ProfitView>,
  cacheGeneration: number,
): ProfitView | "loading" | "unavailable" | null {
  void cacheGeneration;
  if (deals.length === 0) {
    last.delete(cardKey);
    return null;
  }
  const next = profitViewForDeals(deals, cache);
  if (next === "loading") return last.get(cardKey) ?? "loading";
  if (next === "unavailable") {
    last.delete(cardKey);
    return "unavailable";
  }
  last.set(cardKey, next);
  return next;
}

async function fetchProfitPreview(items: PreviewTarget[]): Promise<Map<string, CachedPreview>> {
  const next = new Map<string, CachedPreview>();
  for (let i = 0; i < items.length; i += PREVIEW_BATCH) {
    const batch = items.slice(i, i + PREVIEW_BATCH);
    const res = await previewPriceDiscountProfit({ items: batch });
    const returned = new Map<string, CachedPreview>();
    for (const row of res.items ?? []) {
      const price = Math.round(row.price * 100) / 100;
      returned.set(previewKey(row.itemId, price), {
        netProceeds: row.netProceeds ?? null,
        taxPercent: row.taxPercent ?? null,
        purchasePrice: row.purchasePrice ?? null,
      });
    }
    for (const item of batch) {
      const key = previewKey(item.itemId, item.price);
      next.set(
        key,
        returned.get(key) ?? { netProceeds: null, taxPercent: null, purchasePrice: null },
      );
    }
  }
  return next;
}

export function BulkPriceDiscountDialog({
  open,
  onOpenChange,
  listings,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  listings: BulkDiscountListing[];
  onCreated: (itemIds: string[]) => void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [snapshot, setSnapshot] = useState<BulkDiscountListing[]>([]);
  const [includedIds, setIncludedIds] = useState<Set<string>>(() => new Set());
  const [mode, setMode] = useState<Mode>("sku");
  const [startDate, setStartDate] = useState(todayIsoDate());
  const [finishDate, setFinishDate] = useState(addDaysIso(todayIsoDate(), 6));
  const [eachDrafts, setEachDrafts] = useState<Record<string, Draft>>({});
  const [skuDrafts, setSkuDrafts] = useState<Record<string, Draft>>({});
  const [page, setPage] = useState(1);
  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failures, setFailures] = useState<Array<{ itemId: string; label: string; message: string }>>([]);
  const [sharedPercent, setSharedPercent] = useState(DEFAULT_PERCENT);
  const [sharedPrice, setSharedPrice] = useState("");
  const cancelRef = useRef(false);
  const listingsRef = useRef(listings);
  listingsRef.current = listings;
  const profitCacheRef = useRef(new Map<string, CachedPreview>());
  const lastProfitRef = useRef(new Map<string, ProfitView>());
  const [previewVersion, setPreviewVersion] = useState(0);

  useEffect(() => {
    if (!open) return;
    const current = listingsRef.current;
    const start = todayIsoDate();
    setSnapshot(current);
    setIncludedIds(new Set(current.map((listing) => listing.itemId)));
    setMode("sku");
    setStartDate(start);
    setFinishDate(addDaysIso(start, 6));
    setPage(1);
    setPending(false);
    setProgress(null);
    setFailures([]);
    setSharedPercent(DEFAULT_PERCENT);
    setSharedPrice("");
    cancelRef.current = false;
    profitCacheRef.current.clear();
    lastProfitRef.current.clear();
    setPreviewVersion(0);
    const each: Record<string, Draft> = {};
    const bySku: Record<string, Draft> = {};
    for (const listing of current) {
      each[listing.itemId] = defaultDraft(listing.originalPrice);
      const key = skuKey(listing);
      if (!bySku[key]) bySku[key] = defaultDraft(listing.originalPrice);
    }
    setEachDrafts(each);
    setSkuDrafts(bySku);
  }, [open]);

  const groups = useMemo(() => {
    const map = new Map<string, BulkDiscountListing[]>();
    for (const listing of snapshot) {
      const key = skuKey(listing);
      const list = map.get(key) ?? [];
      list.push(listing);
      map.set(key, list);
    }
    return [...map.entries()].map(([key, items]) => ({
      key,
      items,
      label: skuLabel(items[0]),
      hasSku: !!items[0].sku?.trim(),
    }));
  }, [snapshot]);

  const chosenCount = snapshot.filter((listing) => includedIds.has(listing.itemId)).length;
  const allChosen = snapshot.length > 0 && chosenCount === snapshot.length;

  function toggleIncluded(itemId: string) {
    setIncludedIds((current) => {
      const next = new Set(current);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  }

  function toggleMany(itemIds: string[]) {
    setIncludedIds((current) => {
      const next = new Set(current);
      const allOn = itemIds.length > 0 && itemIds.every((itemId) => next.has(itemId));
      for (const itemId of itemIds) {
        if (allOn) next.delete(itemId);
        else next.add(itemId);
      }
      return next;
    });
  }

  const rows = mode === "sku" ? groups : snapshot;
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const pageSafe = Math.min(page, totalPages);
  const pageRows = rows.slice((pageSafe - 1) * PAGE_SIZE, pageSafe * PAGE_SIZE);
  const span = startDate && finishDate ? daysInclusive(startDate, finishDate) : 0;
  const durationOk = span >= 1 && span <= MAX_DURATION_DAYS;
  const maxFinish = addDaysIso(startDate || todayIsoDate(), MAX_DURATION_DAYS - 1);

  const previewTargets = useMemo(() => {
    const source = mode === "sku" ? groups : snapshot;
    const total = Math.max(1, Math.ceil(source.length / PAGE_SIZE));
    const safe = Math.min(page, total);
    const visible = source.slice((safe - 1) * PAGE_SIZE, safe * PAGE_SIZE);
    const targets: PreviewTarget[] = [];
    const seen = new Set<string>();

    const pushListing = (listing: BulkDiscountListing, draft: Draft) => {
      if (!includedIds.has(listing.itemId)) return;
      const result = dealFor(listing.originalPrice, draft);
      if ("error" in result) return;
      const key = previewKey(listing.itemId, result.deal);
      if (seen.has(key)) return;
      seen.add(key);
      targets.push({ accountId: listing.accountId, itemId: listing.itemId, price: result.deal });
    };

    if (mode === "sku") {
      for (const group of visible as typeof groups) {
        const minOriginal = Math.min(...group.items.map((item) => item.originalPrice));
        const draft = skuDrafts[group.key] ?? defaultDraft(minOriginal);
        for (const item of group.items) pushListing(item, draft);
      }
    } else {
      for (const listing of visible as BulkDiscountListing[]) {
        pushListing(listing, eachDrafts[listing.itemId] ?? defaultDraft(listing.originalPrice));
      }
    }
    return targets;
  }, [mode, page, groups, snapshot, skuDrafts, eachDrafts, includedIds]);

  const previewSignature = previewTargets
    .map((target) => `${target.accountId}:${previewKey(target.itemId, target.price)}`)
    .join("|");
  const previewTargetsRef = useRef(previewTargets);
  previewTargetsRef.current = previewTargets;

  useEffect(() => {
    if (!open) return;
    const needed = previewTargetsRef.current.filter(
      (target) => !profitCacheRef.current.has(previewKey(target.itemId, target.price)),
    );
    if (needed.length === 0) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const fetched = await fetchProfitPreview(needed);
          if (cancelled) return;
          for (const [key, value] of fetched) profitCacheRef.current.set(key, value);
        } catch {
          if (cancelled) return;
          for (const target of needed) {
            profitCacheRef.current.set(previewKey(target.itemId, target.price), {
              netProceeds: null,
              taxPercent: null,
              purchasePrice: null,
            });
          }
        }
        if (!cancelled) setPreviewVersion((version) => version + 1);
      })();
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, previewSignature]);

  function updateEach(itemId: string, patch: Partial<Draft>, original: number) {
    setEachDrafts((current) => {
      const prev = current[itemId] ?? defaultDraft(original);
      const next = { ...prev, ...patch };
      if (patch.percent != null && patch.lastEdited === "percent") {
        const pct = parseDecimal(patch.percent);
        if (!Number.isNaN(pct)) next.finalPrice = formatPriceInput(calcFinalFromDiscount(original, pct));
      }
      if (patch.finalPrice != null && patch.lastEdited === "price") {
        const price = parseDecimal(patch.finalPrice);
        if (!Number.isNaN(price)) next.percent = String(calcDiscountPercent(original, price));
      }
      return { ...current, [itemId]: next };
    });
  }

  function updateSku(key: string, patch: Partial<Draft>, sampleOriginal: number) {
    setSkuDrafts((current) => {
      const prev = current[key] ?? defaultDraft(sampleOriginal);
      const next = { ...prev, ...patch };
      if (patch.percent != null && patch.lastEdited === "percent") {
        const pct = parseDecimal(patch.percent);
        if (!Number.isNaN(pct)) next.finalPrice = formatPriceInput(calcFinalFromDiscount(sampleOriginal, pct));
      }
      if (patch.finalPrice != null && patch.lastEdited === "price") {
        const price = parseDecimal(patch.finalPrice);
        if (!Number.isNaN(price)) next.percent = String(calcDiscountPercent(sampleOriginal, price));
      }
      return { ...current, [key]: next };
    });
  }

  function applySharedPercent() {
    const normalized = sharedPercent.replace(",", ".").trim();
    const pct = parseDecimal(normalized);
    if (Number.isNaN(pct) || pct < MIN_DISCOUNT_PERCENT || pct > MAX_DISCOUNT_PERCENT) {
      toast({
        title: "Desconto fora da faixa",
        description: `Use entre ${MIN_DISCOUNT_PERCENT}% e ${MAX_DISCOUNT_PERCENT}%.`,
        variant: "destructive",
      });
      return;
    }
    setEachDrafts((current) => {
      const next = { ...current };
      for (const listing of snapshot) {
        next[listing.itemId] = {
          percent: normalized,
          finalPrice: formatPriceInput(calcFinalFromDiscount(listing.originalPrice, pct)),
          lastEdited: "percent",
        };
      }
      return next;
    });
    setSkuDrafts((current) => {
      const next = { ...current };
      for (const group of groups) {
        const minOriginal = Math.min(...group.items.map((item) => item.originalPrice));
        next[group.key] = {
          percent: normalized,
          finalPrice: formatPriceInput(calcFinalFromDiscount(minOriginal, pct)),
          lastEdited: "percent",
        };
      }
      return next;
    });
  }

  function applySharedPrice() {
    const normalized = sharedPrice.replace(",", ".").trim();
    const price = parseDecimal(normalized);
    if (!normalized || Number.isNaN(price) || price <= 0) {
      toast({
        title: "Preço final inválido",
        description: "Informe o preço com desconto.",
        variant: "destructive",
      });
      return;
    }
    setEachDrafts((current) => {
      const next = { ...current };
      for (const listing of snapshot) {
        next[listing.itemId] = {
          percent: String(calcDiscountPercent(listing.originalPrice, price)),
          finalPrice: normalized,
          lastEdited: "price",
        };
      }
      return next;
    });
    setSkuDrafts((current) => {
      const next = { ...current };
      for (const group of groups) {
        const minOriginal = Math.min(...group.items.map((item) => item.originalPrice));
        next[group.key] = {
          percent: String(calcDiscountPercent(minOriginal, price)),
          finalPrice: normalized,
          lastEdited: "price",
        };
      }
      return next;
    });
  }

  function plannedDeals(): Array<{ listing: BulkDiscountListing; deal: number } | { listing: BulkDiscountListing; error: string }> {
    return snapshot.filter((listing) => includedIds.has(listing.itemId)).map((listing) => {
      const draft =
        mode === "each"
          ? eachDrafts[listing.itemId] ?? defaultDraft(listing.originalPrice)
          : skuDrafts[skuKey(listing)] ?? defaultDraft(listing.originalPrice);
      const result = dealFor(listing.originalPrice, draft);
      if ("error" in result) return { listing, error: result.error };
      return { listing, deal: result.deal };
    });
  }

  async function handleConfirm() {
    if (!durationOk || pending || chosenCount === 0) return;
    const planned = plannedDeals();
    const invalid = planned.filter((row): row is { listing: BulkDiscountListing; error: string } => "error" in row);
    if (invalid.length > 0) {
      setFailures(
        invalid.slice(0, 8).map((row) => ({
          itemId: row.listing.itemId,
          label: row.listing.sku?.trim() || row.listing.itemId,
          message: row.error,
        })),
      );
      toast({
        title: "Revise o desconto",
        description: `${invalid.length} anúncio(s) estão fora da faixa de ${MIN_DISCOUNT_PERCENT}% a ${MAX_DISCOUNT_PERCENT}%.`,
        variant: "destructive",
      });
      return;
    }

    const ready = planned.filter(
      (row): row is { listing: BulkDiscountListing; deal: number } => "deal" in row,
    );
    cancelRef.current = false;
    setPending(true);
    setFailures([]);
    setProgress({ done: 0, total: ready.length });
    const created: string[] = [];
    const failed: Array<{ itemId: string; label: string; message: string }> = [];

    const publishRow = async (row: (typeof ready)[number]) => {
      let message = "Não foi possível criar o desconto.";
      for (let attempt = 0; attempt < 5; attempt++) {
        if (cancelRef.current) return { ok: false as const, message, sibling: false };
        if (attempt > 0) await wait(1500 * attempt);
        try {
          await createPriceDiscount({
            accountId: row.listing.accountId,
            itemId: row.listing.itemId,
            dealPrice: row.deal,
            topDealPrice: null,
            startDate,
            finishDate,
          });
          return { ok: true as const, message: "", sibling: false };
        } catch (err) {
          message = errorMessage(err);
          if (!isRateLimitMessage(message)) break;
        }
      }
      return { ok: false as const, message, sibling: isSiblingInProcess(message) };
    };

    let queue = ready;
    const siblingPauses = [0, 20000, 40000];
    for (let pass = 0; pass < siblingPauses.length && queue.length > 0; pass++) {
      if (cancelRef.current) break;
      if (siblingPauses[pass] > 0) await wait(siblingPauses[pass]);
      const retry: typeof ready = [];
      for (const row of queue) {
        if (cancelRef.current) break;
        const result = await publishRow(row);
        if (result.ok) {
          created.push(row.listing.itemId);
        } else if (result.sibling && pass < siblingPauses.length - 1) {
          retry.push(row);
        } else if (!cancelRef.current) {
          failed.push({
            itemId: row.listing.itemId,
            label: row.listing.sku?.trim() || row.listing.title || row.listing.itemId,
            message: result.message,
          });
        }
        setProgress({
          done: created.length + failed.length,
          total: ready.length,
        });
        if (!cancelRef.current) await wait(result.sibling ? 8000 : 400);
      }
      queue = retry;
    }

    setPending(false);
    setProgress(null);
    if (created.length > 0) {
      onCreated(created);
      queryClient.invalidateQueries({ queryKey: getListPromotionInboxQueryKey() });
      queryClient.invalidateQueries({ queryKey: getListPromotionsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetPromotionsSummaryQueryKey() });
      queryClient.invalidateQueries({ queryKey: ["promotion-active-items"] });
      setSnapshot((current) => current.filter((listing) => !created.includes(listing.itemId)));
      setIncludedIds((current) => {
        const next = new Set(current);
        for (const itemId of created) next.delete(itemId);
        return next;
      });
    }
    setFailures(failed);

    if (failed.length === 0 && !cancelRef.current) {
      toast({
        title: "Descontos criados",
        description: `${created.length} anúncio(s) saíram da lista.`,
      });
      onOpenChange(false);
      return;
    }

    const reason = [...new Set(failed.map((failure) => failure.message))].slice(0, 2).join(" ");
    toast({
      title: cancelRef.current ? "Criação interrompida" : "Alguns descontos não foram criados",
      description: `${created.length} criado(s), ${failed.length} com erro.${reason ? ` ${reason}` : ""}`,
      variant: failed.length > 0 ? "destructive" : "default",
    });
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent className="max-w-2xl gap-0 p-0 overflow-hidden">
        <DialogHeader className="px-5 pt-5 pb-3 border-b border-border">
          <DialogTitle className="text-base font-semibold">
            Desconto em massa · {snapshot.length} anúncio(s)
          </DialogTitle>
        </DialogHeader>

        <div className="px-5 py-4 space-y-4 max-h-[70vh] overflow-y-auto">
          <div>
            <p className="text-sm font-medium text-foreground">Vigência para todos</p>
            <div className="grid grid-cols-2 gap-3 mt-2">
              <div>
                <Label htmlFor="bulk-start" className="text-xs">
                  Início
                </Label>
                <Input
                  id="bulk-start"
                  type="date"
                  value={startDate}
                  min={todayIsoDate()}
                  disabled={pending}
                  onChange={(e) => {
                    const next = e.target.value;
                    setStartDate(next);
                    if (finishDate && daysInclusive(next, finishDate) > MAX_DURATION_DAYS) {
                      setFinishDate(addDaysIso(next, MAX_DURATION_DAYS - 1));
                    } else if (finishDate && finishDate < next) {
                      setFinishDate(next);
                    }
                  }}
                  className="mt-1 h-9 bg-background"
                />
              </div>
              <div>
                <Label htmlFor="bulk-finish" className="text-xs">
                  Fim
                </Label>
                <Input
                  id="bulk-finish"
                  type="date"
                  value={finishDate}
                  min={startDate || todayIsoDate()}
                  max={maxFinish}
                  disabled={pending}
                  onChange={(e) => setFinishDate(e.target.value)}
                  className="mt-1 h-9 bg-background"
                />
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground mt-1">
              Até {MAX_DURATION_DAYS} dias
              {durationOk ? ` · ${span} dia(s)` : " · ajuste as datas"}
            </p>
          </div>

          <div className="space-y-2">
            <p className="text-sm font-medium text-foreground">Desconto para todos</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="bulk-all-pct" className="text-xs">
                  Desconto
                </Label>
                <div className="relative mt-1">
                  <Input
                    id="bulk-all-pct"
                    inputMode="decimal"
                    value={sharedPercent}
                    disabled={pending}
                    onChange={(e) => setSharedPercent(e.target.value)}
                    className="h-9 pr-8 bg-background"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                    %
                  </span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2 h-7 text-xs"
                  disabled={pending}
                  onClick={applySharedPercent}
                >
                  Aplicar %
                </Button>
              </div>
              <div>
                <Label htmlFor="bulk-all-price" className="text-xs">
                  Preço final
                </Label>
                <div className="relative mt-1">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                    R$
                  </span>
                  <Input
                    id="bulk-all-price"
                    inputMode="decimal"
                    value={sharedPrice}
                    disabled={pending}
                    placeholder="Opcional"
                    onChange={(e) => setSharedPrice(e.target.value)}
                    className="h-9 pl-9 bg-background"
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2 h-7 text-xs"
                  disabled={pending || !sharedPrice.trim()}
                  onClick={applySharedPrice}
                >
                  Aplicar preço
                </Button>
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground">
              O mesmo valor entra em todos os anúncios. Fora de {MIN_DISCOUNT_PERCENT}%–{MAX_DISCOUNT_PERCENT}% o anúncio fica marcado antes de publicar.
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setMode("each");
                setPage(1);
              }}
              className={cn(
                "h-8 px-3 rounded-full text-xs font-medium border",
                mode === "each"
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-background text-muted-foreground border-border",
              )}
            >
              Valor um a um
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setMode("sku");
                setPage(1);
              }}
              className={cn(
                "h-8 px-3 rounded-full text-xs font-medium border",
                mode === "sku"
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-background text-muted-foreground border-border",
              )}
            >
              Valor por SKU
            </button>
          </div>

          {failures.length > 0 && (
            <div className="space-y-1 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2">
              <p className="text-xs font-medium text-destructive">Não publicados</p>
              {failures.slice(0, 6).map((failure) => (
                <p key={failure.itemId} className="text-[11px] text-muted-foreground">
                  {failure.label}: {failure.message}
                </p>
              ))}
              {failures.length > 6 && (
                <p className="text-[11px] text-muted-foreground">e mais {failures.length - 6} anúncio(s).</p>
              )}
            </div>
          )}

          {snapshot.length > 0 && (
            <button
              type="button"
              disabled={pending}
              onClick={() => toggleMany(snapshot.map((listing) => listing.itemId))}
              className="flex items-center gap-1.5 text-xs font-medium text-foreground hover:text-primary"
            >
              {allChosen ? (
                <CheckSquare className="w-4 h-4 text-primary" />
              ) : chosenCount > 0 ? (
                <MinusSquare className="w-4 h-4 text-primary" />
              ) : (
                <Square className="w-4 h-4 text-muted-foreground" />
              )}
              {allChosen ? "Desmarcar todos" : "Marcar todos"} ({chosenCount} de {snapshot.length})
            </button>
          )}

          {snapshot.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum anúncio restante nesta seleção.</p>
          ) : mode === "sku" ? (
            <div className="space-y-2">
              {(pageRows as typeof groups).map((group) => {
                const originals = group.items.map((item) => item.originalPrice);
                const minOriginal = Math.min(...originals);
                const maxOriginal = Math.max(...originals);
                const draft = skuDrafts[group.key] ?? defaultDraft(minOriginal);
                const preview = group.items
                  .filter((item) => includedIds.has(item.itemId))
                  .map((item) => dealFor(item.originalPrice, draft));
                const invalid = preview.filter((row) => "error" in row).length;
                const deals = preview.flatMap((row) => ("deal" in row ? [row.deal] : []));
                const minDeal = deals.length ? Math.min(...deals) : null;
                const maxDeal = deals.length ? Math.max(...deals) : null;
                const groupIds = group.items.map((item) => item.itemId);
                const groupChosen = groupIds.filter((itemId) => includedIds.has(itemId)).length;
                return (
                  <div key={group.key} className="border border-border rounded-xl p-3 space-y-2">
                    <div className="flex items-start gap-2 min-w-0">
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => toggleMany(groupIds)}
                        className="mt-0.5 text-muted-foreground hover:text-foreground"
                        aria-label={groupChosen === groupIds.length ? "Desmarcar SKU" : "Marcar SKU"}
                      >
                        {groupChosen === groupIds.length ? (
                          <CheckSquare className="w-4 h-4 text-primary" />
                        ) : groupChosen > 0 ? (
                          <MinusSquare className="w-4 h-4 text-primary" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                      </button>
                      <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground truncate">
                        {group.hasSku ? `SKU ${group.label}` : group.label}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {groupChosen} de {group.items.length} anúncio(s)
                        {minOriginal === maxOriginal
                          ? ` · original ${formatCurrency(minOriginal)}`
                          : ` · original de ${formatCurrency(minOriginal)} a ${formatCurrency(maxOriginal)}`}
                      </p>
                      </div>
                    </div>
                    <div className="space-y-1 pl-6">
                      {group.items.map((item) => (
                        <button
                          key={item.itemId}
                          type="button"
                          disabled={pending}
                          onClick={() => toggleIncluded(item.itemId)}
                          className="flex items-center gap-1.5 text-left text-[11px] text-muted-foreground hover:text-foreground"
                        >
                          {includedIds.has(item.itemId) ? (
                            <CheckSquare className="w-3.5 h-3.5 text-primary flex-shrink-0" />
                          ) : (
                            <Square className="w-3.5 h-3.5 flex-shrink-0" />
                          )}
                          <span className="truncate">{item.title ?? item.itemId} · {item.itemId}</span>
                        </button>
                      ))}
                    </div>
                    <DiscountInputs
                      percentId={`sku-pct-${group.key}`}
                      priceId={`sku-price-${group.key}`}
                      draft={draft}
                      finalPriceValue={
                        draft.lastEdited === "price" || minOriginal === maxOriginal ? draft.finalPrice : ""
                      }
                      pricePlaceholder={minOriginal === maxOriginal ? undefined : "Varia"}
                      disabled={pending}
                      onPercent={(value) =>
                        updateSku(group.key, { percent: value, lastEdited: "percent" }, minOriginal)
                      }
                      onPrice={(value) =>
                        updateSku(group.key, { finalPrice: value, lastEdited: "price" }, minOriginal)
                      }
                    />
                    <p className={cn("text-[11px]", invalid > 0 ? "text-destructive" : "text-muted-foreground")}>
                      {invalid > 0
                        ? `${invalid} anúncio(s) fora de ${MIN_DISCOUNT_PERCENT}%–${MAX_DISCOUNT_PERCENT}%`
                        : minDeal != null && maxDeal != null && minDeal !== maxDeal
                          ? `Preço final de ${formatCurrency(minDeal)} a ${formatCurrency(maxDeal)}`
                          : minDeal != null
                            ? `Preço final ${formatCurrency(minDeal)}`
                            : "Informe o desconto ou o preço final"}
                    </p>
                    <ProfitPreview
                      line={resolveCardProfit(
                        group.key,
                        group.items.flatMap((item) => {
                          const row = dealFor(item.originalPrice, draft);
                          if ("error" in row) return [];
                          return [{ itemId: item.itemId, price: row.deal }];
                        }),
                        profitCacheRef.current,
                        lastProfitRef.current,
                        previewVersion,
                      )}
                    />
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2">
              {(pageRows as BulkDiscountListing[]).map((listing) => {
                const draft = eachDrafts[listing.itemId] ?? defaultDraft(listing.originalPrice);
                const result = dealFor(listing.originalPrice, draft);
                return (
                  <div key={listing.itemId} className="border border-border rounded-xl p-3 space-y-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => toggleIncluded(listing.itemId)}
                        className="text-muted-foreground hover:text-foreground"
                        aria-label={includedIds.has(listing.itemId) ? "Desmarcar anúncio" : "Marcar anúncio"}
                      >
                        {includedIds.has(listing.itemId) ? (
                          <CheckSquare className="w-4 h-4 text-primary" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                      </button>
                      {listing.thumbnail ? (
                        <img src={listing.thumbnail} alt="" className="size-10 rounded-md object-cover bg-muted flex-shrink-0" />
                      ) : (
                        <div className="size-10 rounded-md bg-muted flex items-center justify-center flex-shrink-0">
                          <Package className="w-4 h-4 text-muted-foreground/40" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-foreground truncate">{listing.title ?? listing.itemId}</p>
                        <p className="text-[11px] text-muted-foreground truncate">
                          {listing.sku ? `SKU ${listing.sku} · ` : ""}
                          {listing.itemId} · {formatCurrency(listing.originalPrice)}
                        </p>
                      </div>
                    </div>
                    <DiscountInputs
                      percentId={`each-pct-${listing.itemId}`}
                      priceId={`each-price-${listing.itemId}`}
                      draft={draft}
                      disabled={pending}
                      onPercent={(value) =>
                        updateEach(listing.itemId, { percent: value, lastEdited: "percent" }, listing.originalPrice)
                      }
                      onPrice={(value) =>
                        updateEach(listing.itemId, { finalPrice: value, lastEdited: "price" }, listing.originalPrice)
                      }
                    />
                    {"error" in result && <p className="text-[11px] text-destructive">{result.error}</p>}
                    <ProfitPreview
                      line={resolveCardProfit(
                        listing.itemId,
                        "error" in result ? [] : [{ itemId: listing.itemId, price: result.deal }],
                        profitCacheRef.current,
                        lastProfitRef.current,
                        previewVersion,
                      )}
                    />
                  </div>
                );
              })}
            </div>
          )}

          {totalPages > 1 && (
            <div className="flex items-center justify-center gap-2">
              <Button variant="outline" size="sm" className="h-7" disabled={pageSafe <= 1} onClick={() => setPage(pageSafe - 1)}>
                Anterior
              </Button>
              <span className="text-xs text-muted-foreground">
                {pageSafe} / {totalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="h-7"
                disabled={pageSafe >= totalPages}
                onClick={() => setPage(pageSafe + 1)}
              >
                Próxima
              </Button>
            </div>
          )}
        </div>

        <DialogFooter className="px-5 py-4 border-t border-border flex-col sm:flex-col gap-2">
          <Button onClick={handleConfirm} disabled={!durationOk || pending || chosenCount === 0} className="w-full h-11">
            {pending ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
                {progress ? `Criando ${progress.done}/${progress.total}…` : "Criando…"}
              </>
            ) : (
              `Criar ${chosenCount} desconto(s)`
            )}
          </Button>
          {pending ? (
            <Button variant="ghost" className="w-full" onClick={() => { cancelRef.current = true; }}>
              Interromper
            </Button>
          ) : (
            <Button variant="ghost" className="w-full text-primary" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ProfitPreview({ line }: { line: ProfitView | "loading" | "unavailable" | null }) {
  if (line == null) return null;
  if (line === "loading") {
    return <p className="text-[11px] text-muted-foreground">Calculando lucro…</p>;
  }
  if (line === "unavailable") {
    return <p className="text-[11px] text-muted-foreground">Lucro líquido indisponível</p>;
  }
  return (
    <div className={cn("text-xs font-medium leading-snug tabular-nums", line.tone)}>
      <p>{line.percentText}</p>
      <p>{line.amountText}</p>
      {line.missingPurchase && (
        <p className="text-[11px] font-normal text-muted-foreground">sem preço de compra</p>
      )}
    </div>
  );
}

function DiscountInputs({
  percentId,
  priceId,
  draft,
  finalPriceValue,
  pricePlaceholder,
  disabled,
  onPercent,
  onPrice,
}: {
  percentId: string;
  priceId: string;
  draft: Draft;
  finalPriceValue?: string;
  pricePlaceholder?: string;
  disabled: boolean;
  onPercent: (value: string) => void;
  onPrice: (value: string) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <div>
        <Label htmlFor={percentId} className="text-xs">
          Desconto
        </Label>
        <div className="relative mt-1">
          <Input
            id={percentId}
            inputMode="decimal"
            value={draft.percent}
            disabled={disabled}
            onChange={(e) => onPercent(e.target.value.replace(",", "."))}
            className="h-9 pr-8 bg-background"
          />
          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">%</span>
        </div>
      </div>
      <div>
        <Label htmlFor={priceId} className="text-xs">
          Preço final
        </Label>
        <div className="relative mt-1">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">R$</span>
          <Input
            id={priceId}
            inputMode="decimal"
            value={finalPriceValue ?? draft.finalPrice}
            placeholder={pricePlaceholder}
            disabled={disabled}
            onChange={(e) => onPrice(e.target.value)}
            className="h-9 pl-9 bg-background"
          />
        </div>
      </div>
    </div>
  );
}
