import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useSearchInventory,
  useAdjustMandateInventory,
  usePatchInventorySkuFinancials,
  getSearchInventoryQueryKey,
} from "@workspace/api-client-react";
import type { InventorySearchItem, MandateAdjustRequestOperation } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Search, Package, ScanBarcode, Loader2, Layers, ChevronLeft, History } from "lucide-react";
import { cn } from "@/lib/utils";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import InventoryMovements from "@/pages/inventory/InventoryMovements";

type Operation = MandateAdjustRequestOperation;

function stockColorClass(qty: number): string {
  if (qty === 0) return "text-muted-foreground";
  if (qty < 3) return "text-red-600";
  if (qty <= 7) return "text-amber-600";
  return "text-emerald-600";
}

/** Leitura de código de barras via BarcodeDetector (Chrome/Edge, HTTPS). */
function BarcodeScanDialog({
  open,
  onOpenChange,
  onDetected,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDetected: (text: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const detectorRef = useRef<{ detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>> } | null>(
    null,
  );
  const rafRef = useRef<number>(0);
  const { toast } = useToast();

  const stopCamera = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    detectorRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  useEffect(() => {
    if (!open) {
      stopCamera();
      return;
    }

    const BD = (typeof window !== "undefined" && (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => unknown })
      .BarcodeDetector) as
      | (new (opts: { formats: string[] }) => { detect: (el: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>> })
      | undefined;

    if (!BD) {
      toast({
        variant: "destructive",
        title: "Scanner indisponível",
        description: "Este navegador não suporta leitura de código (BarcodeDetector). Use o campo de texto ou outro navegador.",
      });
      onOpenChange(false);
      return;
    }

    let cancelled = false;

    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        const detector = new BD({
          formats: ["ean_13", "ean_8", "code_128", "code_39", "qr_code", "upc_a", "upc_e"],
        });
        detectorRef.current = detector;

        const tick = async () => {
          if (cancelled || !videoRef.current || !detectorRef.current) return;
          try {
            const codes = await detectorRef.current.detect(videoRef.current);
            const raw = codes[0]?.rawValue;
            if (raw) {
              stopCamera();
              onDetected(raw);
              onOpenChange(false);
              return;
            }
          } catch {
            /* frame skip */
          }
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      } catch {
        toast({
          variant: "destructive",
          title: "Câmera",
          description: "Não foi possível acessar a câmera. Verifique permissões.",
        });
        onOpenChange(false);
      }
    })();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [open, onDetected, onOpenChange, stopCamera, toast]);

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) stopCamera(); onOpenChange(v); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-base">Escanear código</DialogTitle>
        </DialogHeader>
        <div className="rounded-lg overflow-hidden bg-black aspect-video flex items-center justify-center">
          <video ref={videoRef} className="w-full h-full object-cover" playsInline muted />
        </div>
        <p className="text-xs text-muted-foreground">
          Aponte para o código de barras ou QR. A leitura fecha automaticamente.
        </p>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => { stopCamera(); onOpenChange(false); }}>
            Cancelar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const SEARCH_DEBOUNCE_MS = 320;

const ALL_SKUS_PARAMS = { query: "" } as const;

export default function GeneralInventory() {
  const [input, setInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selected, setSelected] = useState<InventorySearchItem | null>(null);
  const [skuPickerOpen, setSkuPickerOpen] = useState(false);
  const [operation, setOperation] = useState<Operation>("set");
  const [amountStr, setAmountStr] = useState("1");
  const [scanOpen, setScanOpen] = useState(false);
  const [tab, setTab] = useState<"stock" | "history">("stock");
  const [historySku, setHistorySku] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  useEffect(() => {
    const trimmed = input.trim();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (trimmed.length === 0) {
      setDebouncedQuery("");
      return;
    }
    debounceRef.current = setTimeout(() => {
      setDebouncedQuery(trimmed);
      debounceRef.current = null;
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [input]);

  const searchParams = { query: debouncedQuery };
  const searchQuery = useSearchInventory(searchParams, {
    query: {
      queryKey: getSearchInventoryQueryKey(searchParams),
      enabled: debouncedQuery.length > 0,
    },
  });

  const allSkusQuery = useSearchInventory(ALL_SKUS_PARAMS, {
    query: {
      queryKey: getSearchInventoryQueryKey(ALL_SKUS_PARAMS),
      staleTime: 60_000,
      enabled: skuPickerOpen,
    },
  });

  const filteredPickerSkus = useMemo(() => {
    const items = allSkusQuery.data?.data ?? [];
    const needle = input.trim().toLowerCase();
    if (!needle) return items;
    return items.filter(
      (it) =>
        it.sku.toLowerCase().includes(needle) ||
        it.titleShort.toLowerCase().includes(needle) ||
        (it.variationLabel?.toLowerCase().includes(needle) ?? false),
    );
  }, [allSkusQuery.data, input]);

  const { mutate: adjust, isPending: adjusting } = useAdjustMandateInventory({
    mutation: {
      onSuccess: (data) => {
        const failedReasons =
          data.results
            ?.filter((r) => !r.success && r.reason)
            .map((r) => r.reason!)
            .slice(0, 2) ?? [];
        if (data.failed > 0) {
          toast({
            variant: data.updated > 0 ? "default" : "destructive",
            title: data.updated > 0 ? "Estoque parcialmente atualizado" : "Falha ao atualizar estoque",
            description:
              data.updated > 0
                ? `SKU ${data.sku}: ${data.updated} ok, ${data.failed} falha(s).${failedReasons.length ? ` ${failedReasons.join(" · ")}` : ""}`
                : `SKU ${data.sku}: nenhum anúncio atualizado.${failedReasons.length ? ` ${failedReasons.join(" · ")}` : ""}`,
          });
        } else {
          toast({
            title: "Estoque atualizado",
            description: `SKU ${data.sku}: mandatário ${data.mandateQuantity} un. · ${data.updated} anúncio(s) atualizado(s), incluindo o depósito de anúncios Full com estoque local.`,
          });
        }
        queryClient.invalidateQueries({ queryKey: ["/api/inventory/search"] });
        queryClient.invalidateQueries({ queryKey: ["/api/inventory/movements"] });
        queryClient.invalidateQueries({ queryKey: ["/api/products"] });
        if (selected?.sku === data.sku) {
          setSelected((s) =>
            s
              ? {
                  ...s,
                  mandateQuantity: data.mandateQuantity,
                }
              : null,
          );
        }
      },
      onError: (err: unknown) => {
        const msg = err instanceof Error ? err.message : "Falha ao ajustar estoque";
        toast({ variant: "destructive", title: "Erro", description: msg });
      },
    },
  });

  const { mutate: patchFinancials, isPending: savingFinancials } = usePatchInventorySkuFinancials({
    mutation: {
      onSuccess: (data) => {
        toast({
          title: "Custos salvos",
          description: `SKU ${data.sku}: dados atualizados para relatórios.`,
        });
        queryClient.invalidateQueries({ queryKey: getSearchInventoryQueryKey(searchParams) });
        setSelected((s) =>
          s && s.sku === data.sku
            ? {
                ...s,
                taxPercent: data.taxPercent ?? null,
                purchasePrice: data.purchasePrice ?? null,
              }
            : s,
        );
      },
      onError: (err: unknown) => {
        const msg = err instanceof Error ? err.message : "Falha ao salvar custos";
        toast({ variant: "destructive", title: "Erro", description: msg });
      },
    },
  });

  const [taxInput, setTaxInput] = useState("");
  const [priceInput, setPriceInput] = useState("");

  useEffect(() => {
    if (!selected) {
      setTaxInput("");
      setPriceInput("");
      return;
    }
    setTaxInput(selected.taxPercent != null && selected.taxPercent !== undefined ? String(selected.taxPercent) : "");
    setPriceInput(
      selected.purchasePrice != null && selected.purchasePrice !== undefined ? String(selected.purchasePrice) : "",
    );
  }, [selected]);

  const saveFinancials = () => {
    if (!selected) return;
    const taxTrim = taxInput.trim();
    const priceTrim = priceInput.trim();

    let taxPercent: number | null | undefined = undefined;
    if (taxTrim === "") {
      taxPercent = null;
    } else {
      const n = Number(taxTrim.replace(",", "."));
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        toast({
          variant: "destructive",
          title: "Imposto inválido",
          description: "Use um percentual entre 0 e 100.",
        });
        return;
      }
      taxPercent = n;
    }

    let purchasePrice: number | null | undefined = undefined;
    if (priceTrim === "") {
      purchasePrice = null;
    } else {
      const n = Number(priceTrim.replace(",", "."));
      if (!Number.isFinite(n) || n < 0) {
        toast({
          variant: "destructive",
          title: "Preço inválido",
          description: "Informe um valor numérico maior ou igual a zero.",
        });
        return;
      }
      purchasePrice = Math.round(n * 100) / 100;
    }

    patchFinancials({
      sku: encodeURIComponent(selected.sku),
      data: { taxPercent, purchasePrice },
    });
  };

  const flushSearchNow = (raw: string) => {
    const q = raw.trim();
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    setDebouncedQuery(q);
  };

  const runSearch = () => {
    const q = input.trim();
    if (!q) {
      toast({ variant: "destructive", title: "Busca vazia", description: "Digite SKU, descrição ou MLB." });
      return;
    }
    flushSearchNow(q);
    setSelected(null);
  };

  const onBarcodeDetected = (text: string) => {
    const t = text.trim();
    setInput(t);
    flushSearchNow(t);
    setSelected(null);
    toast({ title: "Código lido", description: t.slice(0, 80) });
  };

  const applyAdjust = () => {
    if (!selected) return;
    const amount = Math.floor(Number(amountStr));
    if (!Number.isFinite(amount) || amount < 0) {
      toast({ variant: "destructive", title: "Quantidade inválida", description: "Use um número inteiro ≥ 0." });
      return;
    }
    if ((operation === "add" || operation === "subtract") && amount === 0) {
      toast({ variant: "destructive", title: "Quantidade", description: "Para somar ou subtrair, use valor > 0." });
      return;
    }
    adjust({
      data: { sku: selected.sku, operation, amount },
    });
  };

  const openHistory = (sku: string) => {
    setHistorySku(sku);
    setTab("history");
  };

  const displayMandate = selected?.mandateQuantity;
  const nonFullListingCount = selected
    ? (selected.nonFullListingCount ?? selected.listingCount)
    : 0;
  const fullLocalListingCount = selected?.fullLocalListingCount ?? 0;
  const canMandateMirror = nonFullListingCount > 0 || fullLocalListingCount > 0;

  return (
    <div className="h-full flex flex-col overflow-hidden bg-background">
      <div className="sticky top-0 z-10 bg-background border-b border-border flex-shrink-0 px-3 py-3 sm:px-4 space-y-3">
        <div>
          <h1 className="text-base font-bold text-foreground">Inventário geral</h1>
          <p className="text-muted-foreground text-xs leading-snug">
            {tab === "history"
              ? "Consulte entradas e saídas por SKU e data (ajustes manuais, vendas, produto e sync)."
              : "Busque por SKU, descrição ou MLB. Inclui anúncios Full e não Full (ML e Amazon). O estoque mandatário espelha nos anúncios locais e no depósito dos anúncios Full que também vendem estoque local."}
          </p>
        </div>
        <Tabs
          value={tab}
          onValueChange={(v) => {
            const next = v === "history" ? "history" : "stock";
            setTab(next);
            if (next === "stock") setHistorySku("");
          }}
        >
          <TabsList>
            <TabsTrigger value="stock">Estoque</TabsTrigger>
            <TabsTrigger value="history">Histórico</TabsTrigger>
          </TabsList>
        </Tabs>
        {tab === "stock" && (
        <div className="space-y-1.5">
          <Label htmlFor="inv-search" className="text-xs text-muted-foreground">
            SKU, descrição, código de barras ou MLB
          </Label>
          <div className="flex flex-col gap-2 min-[480px]:flex-row min-[480px]:items-center min-[480px]:gap-2">
            <div
              className="relative w-full min-[480px]:flex-1 min-[480px]:min-w-0"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setSkuPickerOpen(false);
                }
              }}
            >
              <Input
                id="inv-search"
                ref={searchInputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onFocus={() => setSkuPickerOpen(true)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") runSearch();
                  if (e.key === "Escape") setSkuPickerOpen(false);
                }}
                placeholder="Ex.: K12MeCMe ou título do produto"
                className="h-10 text-sm w-full"
                autoComplete="off"
                aria-expanded={skuPickerOpen}
                aria-haspopup="listbox"
                role="combobox"
              />
              {skuPickerOpen && (
                <div
                  className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-y-auto rounded-md border border-border bg-popover py-1 text-popover-foreground shadow-md"
                  role="listbox"
                  aria-label="SKUs disponíveis"
                >
                  {allSkusQuery.isLoading && (
                    <div className="flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                      Carregando SKUs…
                    </div>
                  )}
                  {allSkusQuery.isError && (
                    <div className="space-y-1 px-3 py-2">
                      <p className="text-sm text-destructive">Não foi possível carregar a lista de SKUs.</p>
                      {allSkusQuery.error instanceof Error && allSkusQuery.error.message ? (
                        <p className="text-xs text-muted-foreground break-words">{allSkusQuery.error.message}</p>
                      ) : null}
                    </div>
                  )}
                  {!allSkusQuery.isLoading &&
                    !allSkusQuery.isError &&
                    filteredPickerSkus.length === 0 && (
                      <p className="px-3 py-2 text-sm text-muted-foreground">Nenhum SKU encontrado.</p>
                    )}
                  {!allSkusQuery.isLoading &&
                    !allSkusQuery.isError &&
                    filteredPickerSkus.map((item) => (
                      <button
                        key={item.sku}
                        type="button"
                        role="option"
                        className="flex w-full gap-2 px-3 py-2 text-left text-sm hover:bg-accent"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setInput(item.sku);
                          flushSearchNow(item.sku);
                          setSelected(item);
                          setSkuPickerOpen(false);
                        }}
                      >
                        {item.thumbnail ? (
                          <img
                            src={item.thumbnail}
                            alt=""
                            className="size-9 shrink-0 rounded-md border border-border bg-muted object-cover"
                          />
                        ) : (
                          <div className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-muted">
                            <Package className="h-4 w-4 text-muted-foreground/50" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-mono text-[10px] text-muted-foreground">{item.sku}</p>
                          <p className="line-clamp-2 text-sm font-medium leading-tight text-foreground">
                            {item.titleShort}
                          </p>
                          {(item.nonFullListingCount ?? item.listingCount) === 0 ? (
                            <p className="mt-0.5 text-[10px] font-medium text-sky-700">
                              {(item.fullLocalListingCount ?? 0) > 0 ? "Full com estoque local" : "Somente Full"}
                            </p>
                          ) : null}
                          {item.variationLabel && (
                            <p className="mt-0.5 line-clamp-1 text-[10px] text-muted-foreground">
                              {item.variationLabel}
                            </p>
                          )}
                        </div>
                      </button>
                    ))}
                </div>
              )}
            </div>
            <div className="flex gap-2 w-full min-[480px]:w-auto min-[480px]:shrink-0">
              <Button
                type="button"
                size="sm"
                className="h-10 flex-1 min-[480px]:flex-initial min-[480px]:px-4"
                onClick={runSearch}
                disabled={searchQuery.isFetching}
              >
                {searchQuery.isFetching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                <span className="ml-1.5">Buscar</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-10 flex-1 min-[480px]:flex-initial min-[480px]:px-4"
                onClick={() => setScanOpen(true)}
              >
                <ScanBarcode className="w-4 h-4 shrink-0" />
                <span className="ml-1.5">Câmera</span>
              </Button>
            </div>
          </div>
          {!selected && (
            <p className="text-[10px] text-muted-foreground leading-snug">
              Toque no campo de busca para abrir a lista de SKUs (filtre digitando). Resultados detalhados aparecem
              enquanto você digita. Leitor USB: foco no campo e escaneie (Enter força busca imediata).
            </p>
          )}
        </div>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 sm:px-4">
        {tab === "history" ? (
          <InventoryMovements initialSku={historySku} />
        ) : (
          <>
        {debouncedQuery && !selected && searchQuery.isError && (
          <p className="text-sm text-destructive">Não foi possível buscar. Tente novamente.</p>
        )}
        {debouncedQuery && !selected && searchQuery.data?.data?.length === 0 && !searchQuery.isFetching && (
          <p className="text-sm text-muted-foreground">Nenhum anúncio com SKU encontrado.</p>
        )}

        {!selected && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {searchQuery.data?.data.map((item) => (
              <div
                key={item.sku}
                className="rounded-xl border border-border bg-card p-3 transition-colors hover:border-primary/40"
              >
                <button
                  type="button"
                  onClick={() => setSelected(item)}
                  className="flex w-full gap-3 text-left"
                >
                  {item.thumbnail ? (
                    <img src={item.thumbnail} alt="" className="size-14 rounded-lg object-cover border border-border bg-muted shrink-0" />
                  ) : (
                    <div className="size-14 rounded-lg border border-border bg-muted flex items-center justify-center shrink-0">
                      <Package className="w-6 h-6 text-muted-foreground/50" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-mono text-muted-foreground truncate">{item.sku}</p>
                    <p className="text-sm font-medium text-foreground line-clamp-2 leading-tight">{item.titleShort}</p>
                    {item.variationLabel && (
                      <p className="text-[10px] text-muted-foreground mt-1 line-clamp-2">{item.variationLabel}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-2 mt-2 text-xs">
                      <span
                        className={cn(
                          "font-bold tabular-nums",
                          item.mandateQuantity == null
                            ? "text-muted-foreground"
                            : stockColorClass(item.mandateQuantity),
                        )}
                      >
                        {item.mandateQuantity == null ? "Mandatário —" : `Mandatário ${item.mandateQuantity} un.`}
                      </span>
                      <span
                        className={cn(
                          "font-bold tabular-nums",
                          item.stockFull == null ? "text-muted-foreground" : stockColorClass(item.stockFull),
                        )}
                      >
                        {item.stockFull == null ? "Full —" : `Full ${item.stockFull} un.`}
                      </span>
                      {(item.nonFullListingCount ?? item.listingCount) === 0 && (
                        <span className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-800">
                          {(item.fullLocalListingCount ?? 0) > 0 ? "Full com estoque local" : "Somente Full"}
                        </span>
                      )}
                      {item.listingCount > 1 && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground">
                          <Layers className="w-3 h-3" />
                          {item.listingCount} anúncios
                        </span>
                      )}
                    </div>
                  </div>
                </button>
                    <button
                      type="button"
                      className="mt-2 ml-[4.25rem] inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                      onClick={() => openHistory(item.sku)}
                    >
                      <History className="h-3 w-3" />
                      Ver histórico
                    </button>
              </div>
            ))}
          </div>
        )}

        {selected && (
          <div className="rounded-xl border border-border bg-card p-3 sm:p-4 w-full max-w-lg mx-auto sm:mx-0">
            <div className="flex flex-wrap items-center gap-1 mb-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ml-2 h-8 text-muted-foreground hover:text-foreground"
              onClick={() => setSelected(null)}
            >
              <ChevronLeft className="w-4 h-4 mr-0.5" />
              Voltar à lista
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8"
              onClick={() => openHistory(selected.sku)}
            >
              <History className="w-3.5 h-3.5 mr-1" />
              Ver histórico
            </Button>
            </div>
            <h2 className="text-sm font-semibold text-foreground mb-3">
              {canMandateMirror ? "Ajustar estoque mandatário" : "Detalhes do SKU"}
            </h2>
            <div className="flex gap-3 mb-4">
              {selected.thumbnail ? (
                <img src={selected.thumbnail} alt="" className="size-16 rounded-lg object-cover border border-border" />
              ) : (
                <div className="size-16 rounded-lg border border-border bg-muted flex items-center justify-center">
                  <Package className="w-7 h-7 text-muted-foreground/50" />
                </div>
              )}
              <div className="min-w-0">
                <p className="text-xs font-mono text-muted-foreground">{selected.sku}</p>
                <p className="text-sm font-medium line-clamp-2">{selected.titleShort}</p>
                {selected.variationLabel && (
                  <p className="text-xs text-muted-foreground mt-1">{selected.variationLabel}</p>
                )}
                <div className="mt-2 text-xs space-y-0.5">
                  {!canMandateMirror && (
                    <p className="text-amber-800 dark:text-amber-200/90 rounded-md border border-amber-200 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-900 px-2 py-1.5 leading-snug mb-2">
                      Este SKU está apenas em anúncios Full (Fulfillment). O ajuste mandatário não altera o estoque
                      do centro Full. Ele só espelha anúncios locais e anúncios Full que também vendem do seu depósito.
                    </p>
                  )}
                  <p>
                    <span className="text-muted-foreground">Mandatário: </span>
                    <span
                      className={cn(
                        "font-semibold tabular-nums",
                        displayMandate == null ? "text-muted-foreground" : stockColorClass(displayMandate),
                      )}
                    >
                      {displayMandate == null ? "—" : `${displayMandate} un.`}
                    </span>
                  </p>
                  <p>
                    <span className="text-muted-foreground">Full: </span>
                    <span
                      className={cn(
                        "font-semibold tabular-nums",
                        selected.stockFull == null ? "text-muted-foreground" : stockColorClass(selected.stockFull),
                      )}
                    >
                      {selected.stockFull == null ? "—" : `${selected.stockFull} un.`}
                    </span>
                  </p>
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-3 mb-4">
              <p className="text-xs font-semibold text-foreground">Custos (relatórios)</p>
              <p className="text-[10px] text-muted-foreground leading-snug">
                Percentual de imposto e preço de compra de referência são salvos na sua conta para uso futuro em relatórios.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="inv-tax" className="text-xs">
                    Imposto (%)
                  </Label>
                  <Input
                    id="inv-tax"
                    type="number"
                    min={0}
                    max={100}
                    step="any"
                    inputMode="decimal"
                    placeholder="Ex.: 18"
                    value={taxInput}
                    onChange={(e) => setTaxInput(e.target.value)}
                    className="h-9 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="inv-price" className="text-xs">
                    Preço de compra (R$)
                  </Label>
                  <Input
                    id="inv-price"
                    type="number"
                    min={0}
                    step="0.01"
                    inputMode="decimal"
                    placeholder="Ex.: 150,00"
                    value={priceInput}
                    onChange={(e) => setPriceInput(e.target.value)}
                    className="h-9 text-sm"
                  />
                </div>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="w-full sm:w-auto"
                onClick={saveFinancials}
                disabled={savingFinancials}
              >
                {savingFinancials ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                <span className={cn(savingFinancials && "ml-2")}>Salvar custos</span>
              </Button>
            </div>

            {canMandateMirror && (
              <>
            {fullLocalListingCount > 0 && (
              <p className="text-[11px] text-muted-foreground leading-snug mb-3">
                {fullLocalListingCount} anúncio(s) Full com estoque local também recebem esta quantidade no depósito.
                O saldo do centro Full não muda.
              </p>
            )}
            <RadioGroup
              value={operation}
              onValueChange={(v) => setOperation(v as Operation)}
              className="grid gap-2 mb-3"
            >
              <div className="flex items-center space-x-2">
                <RadioGroupItem value="add" id="op-add" />
                <Label htmlFor="op-add" className="text-sm font-normal cursor-pointer">
                  Somar ao estoque mandatário
                </Label>
              </div>
              <div className="flex items-center space-x-2">
                <RadioGroupItem value="subtract" id="op-sub" />
                <Label htmlFor="op-sub" className="text-sm font-normal cursor-pointer">
                  Subtrair do estoque mandatário
                </Label>
              </div>
              <div className="flex items-center space-x-2">
                <RadioGroupItem value="set" id="op-set" />
                <Label htmlFor="op-set" className="text-sm font-normal cursor-pointer">
                  Sobrescrever (definir valor exato)
                </Label>
              </div>
            </RadioGroup>

            <div className="space-y-1 mb-4">
              <Label htmlFor="inv-amount" className="text-xs">
                Quantidade
              </Label>
              <Input
                id="inv-amount"
                type="number"
                min={0}
                step={1}
                value={amountStr}
                onChange={(e) => setAmountStr(e.target.value)}
                className="h-9 text-sm max-w-[140px]"
              />
            </div>

            <Button type="button" size="sm" className="w-full sm:w-auto" onClick={applyAdjust} disabled={adjusting}>
              {adjusting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              <span className={cn(adjusting && "ml-2")}>Aplicar e espelhar nos anúncios</span>
            </Button>
              </>
            )}
          </div>
        )}
          </>
        )}
      </div>

      <BarcodeScanDialog open={scanOpen} onOpenChange={setScanOpen} onDetected={onBarcodeDetected} />
    </div>
  );
}
