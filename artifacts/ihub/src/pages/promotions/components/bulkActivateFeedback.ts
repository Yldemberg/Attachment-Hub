import { activatePromotionItem } from "@workspace/api-client-react";
import type { BulkActivatePromotionItemResult } from "@workspace/api-client-react";
import {
  defaultStockValue,
  getPromotionActivationConfig,
} from "./promotionActivationConfig";

export function summarizeBulkActivateResults(results: BulkActivatePromotionItemResult[] | undefined) {
  const list = results ?? [];
  return {
    ok: list.filter((r) => r.ok).length,
    fail: list.filter((r) => !r.ok).length,
    firstError: list.find((r) => !r.ok)?.error,
  };
}

export function bulkActivateToastContent(results: BulkActivatePromotionItemResult[] | undefined): {
  title: string;
  description?: string;
  variant: "default" | "destructive";
} {
  const list = results ?? [];
  const { ok, fail, firstError } = summarizeBulkActivateResults(list);

  if (fail === 0) {
    return {
      title: "Ativação concluída",
      description: `${ok} anúncio(s) ativado(s) com sucesso.`,
      variant: "default",
    };
  }

  if (ok === 0) {
    return {
      title: "Nenhum anúncio foi ativado",
      description: formatFailures(list, fail, firstError),
      variant: "destructive",
    };
  }

  return {
    title: "Ativação parcial",
    description: `${ok} ativado(s), ${fail} com erro. ${formatFailures(list, fail, firstError)}`,
    variant: "destructive",
  };
}

function formatFailures(
  results: BulkActivatePromotionItemResult[],
  failCount: number,
  firstError?: string | null,
): string {
  const groups = new Map<string, string[]>();
  for (const result of results) {
    if (result.ok) continue;
    const message = result.error ?? firstError ?? "erro sem detalhe";
    const itemIds = groups.get(message) ?? [];
    itemIds.push(result.itemId);
    groups.set(message, itemIds);
  }
  const examples = [...groups.entries()]
    .slice(0, 3)
    .map(([message, itemIds]) => {
      const shownIds = itemIds.slice(0, 3).join(", ");
      const more = itemIds.length > 3 ? ` e mais ${itemIds.length - 3}` : "";
      return `${shownIds}${more}: ${message}`;
    })
    .join(" | ");
  return examples || firstError || `${failCount} anúncio(s) não puderam ser ativados.`;
}

type BulkItemSource = {
  itemId: string;
  suggestedDiscountedPrice?: number | null;
  originalPrice?: number | null;
  minDiscountedPrice?: number | null;
  maxDiscountedPrice?: number | null;
  availableQuantity?: number | null;
  stockMin?: number | null;
  stockMax?: number | null;
  offerId?: string | null;
};

export type BulkActivatePreparedItem = {
  itemId: string;
  dealPrice?: number;
  stock?: number;
  offerId?: string;
  /** Falha local — não chamar o ML */
  validationError?: string;
};

function stockRangeLabel(stockMin: number | null | undefined, stockMax: number | null | undefined): string {
  const min = stockMin ?? 1;
  if (stockMax != null) return `entre ${min} e ${stockMax}`;
  return `no mínimo ${min}`;
}

function validateBulkStock(
  entry: BulkItemSource,
  stock: number,
  needsStock: boolean,
  promotionType: string,
): string | undefined {
  if (!needsStock) return undefined;

  const { stockMin, stockMax, availableQuantity } = entry;
  const total = availableQuantity ?? 0;
  const hasAvailable = availableQuantity != null;

  if (promotionType === "LIGHTNING") {
    const min = stockMin != null ? stockMin : 6;
    const maxCap = stockMax != null ? stockMax : 10;
    if (hasAvailable && total < min) {
      return `Estoque insuficiente: a promoção exige ${stockRangeLabel(min, maxCap)} unidades (disponível: ${total}).`;
    }
    if (stock < min) {
      return `Estoque reservado inválido: mínimo de ${min} unidade(s) para esta promoção.`;
    }
    if (stock > maxCap) {
      return `Estoque reservado inválido: máximo de ${maxCap} unidade(s) para esta promoção.`;
    }
    if (hasAvailable && stock > total) {
      return `Estoque insuficiente: disponível ${total}, necessário ${stock}.`;
    }
    return undefined;
  }

  if (stockMin != null && total < stockMin) {
    return `Estoque insuficiente: a promoção exige ${stockRangeLabel(stockMin, stockMax)} unidades (disponível: ${total}).`;
  }

  if (stockMin != null && stock < stockMin) {
    return `Estoque reservado inválido: mínimo de ${stockMin} unidade(s) para esta promoção.`;
  }

  if (stockMax != null && stock > stockMax) {
    return `Estoque reservado inválido: máximo de ${stockMax} unidade(s) para esta promoção.`;
  }

  if (total > 0 && stock > total) {
    return `Estoque insuficiente: disponível ${total}, necessário ${stock}.`;
  }

  if (stock < 1) {
    return "Informe a quantidade de estoque a reservar (mínimo 1).";
  }

  return undefined;
}

/** Traduz mensagens conhecidas do ML (estoque, offer_id, credibilidade, etc.). */
export function translateMlPromotionMessage(message: string): string {
  const trimmed = message.trim();
  if (!trimmed) return trimmed;

  if (/no candidates found for item/i.test(trimmed)) {
    return "Este anúncio não é candidato desta campanha no Mercado Livre. Atualize a lista e tente de novo.";
  }

  if (trimmed.includes("Offer id is required") || trimmed === "OFFER_ID_REQUIRED") {
    return "Esta campanha exige o identificador da oferta. Atualize a página e tente novamente.";
  }

  if (
    trimmed.includes("ERROR_CREDIBILITY_DISCOUNTED_PRICE") ||
    /discounted price is not credible/i.test(trimmed)
  ) {
    return "O Mercado Livre rejeitou o preço da oferta por critérios de credibilidade. O candidato pode ter sido recalculado ou perdido a elegibilidade; atualize a lista e tente ativar individualmente para revisar a faixa de preço.";
  }

  if (/Preço promocional credível não disponível/i.test(trimmed)) {
    return trimmed;
  }

  if (
    trimmed.includes("MINIMUM_DISCOUNT_PERCENT") ||
    /more than 5 Percent of Initial Price/i.test(trimmed)
  ) {
    return "O Mercado Livre exige desconto maior que 5% sobre o preço inicial. Este anúncio está com desconto menor que isso.";
  }

  const stockGreaterLess = trimmed.match(
    /Stock must be greater than (\d+) and less than (\d+)/i,
  );
  if (stockGreaterLess) {
    const greater = stockGreaterLess[1];
    const less = stockGreaterLess[2];
    return `O estoque reservado deve ser maior que ${greater} e menor que ${less}.`;
  }

  const stockBetween = trimmed.match(/Stock must be between (\d+) and (\d+)/i);
  if (stockBetween) {
    return `O estoque reservado deve estar entre ${stockBetween[1]} e ${stockBetween[2]}.`;
  }

  const stockMinOnly = trimmed.match(/Stock must be greater than (\d+)/i);
  if (stockMinOnly) {
    return `O estoque reservado deve ser maior que ${stockMinOnly[1]}.`;
  }

  const stockMaxOnly = trimmed.match(/Stock must be less than (\d+)/i);
  if (stockMaxOnly) {
    return `O estoque reservado deve ser menor que ${stockMaxOnly[1]}.`;
  }

  return trimmed;
}

export function buildBulkActivatePayloadItems(
  entries: BulkItemSource[],
  promotionType: string,
): BulkActivatePreparedItem[] {
  const config = getPromotionActivationConfig(promotionType);

  return entries.map((entry) => {
    const base: BulkActivatePreparedItem = {
      itemId: entry.itemId,
      offerId: entry.offerId ?? undefined,
      // dealPrice omitido: backend busca suggested_discounted_price fresco no ML
    };

    if (!(config.needsStock || config.stockOptional)) {
      return base;
    }

    const stockStr = defaultStockValue(
      {
        availableQuantity: entry.availableQuantity,
        stockMin: entry.stockMin,
        stockMax: entry.stockMax,
        originalPrice: null,
        maxOriginalPrice: null,
        minDiscountedPrice: null,
        maxDiscountedPrice: null,
        suggestedDiscountedPrice: entry.suggestedDiscountedPrice,
        price: null,
        discountPercentage: null,
        status: "candidate",
        netProceeds: null,
        feeSubsidyAmount: null,
        taxPercent: null,
        purchasePrice: null,
        startDate: null,
        endDate: null,
      },
      config,
      promotionType,
    );
    const stock = parseInt(stockStr, 10);

    if (Number.isNaN(stock)) {
      return {
        ...base,
        validationError:
          base.validationError ??
          (config.needsStock
            ? "Não foi possível definir o estoque reservado para esta promoção."
            : undefined),
      };
    }

    const validationError = validateBulkStock(entry, stock, config.needsStock, promotionType);
    if (validationError) {
      return { ...base, stock, validationError };
    }

    return { ...base, stock };
  });
}

export function bulkActivateErrorMessage(err: unknown): string {
  if (err && typeof err === "object") {
    const apiErr = err as { message?: string; data?: unknown; status?: number };
    const data = apiErr.data;
    if (data && typeof data === "object" && data !== null) {
      const record = data as Record<string, unknown>;
      if (typeof record.error === "string" && record.error.trim()) {
        return translateMlPromotionMessage(record.error);
      }
      if (typeof record.message === "string" && record.message.trim()) {
        return translateMlPromotionMessage(record.message);
      }
    }
    const raw = apiErr.message ?? "";
    const jsonStart = raw.indexOf("{");
    if (jsonStart >= 0) {
      try {
        const parsed = JSON.parse(raw.slice(jsonStart)) as { message?: string };
        if (typeof parsed.message === "string" && parsed.message.trim()) {
          return translateMlPromotionMessage(parsed.message);
        }
      } catch {
        // ignore
      }
    }
    if (raw.trim()) {
      return translateMlPromotionMessage(raw.replace(/^HTTP \d+ [^:]+:\s*/, ""));
    }
  }
  return "Não foi possível comunicar com o servidor. Tente novamente.";
}

const ACTIVATE_CONCURRENCY = 3;

/** Ativa em paralelo (chunks) via endpoint individual — reduz o tempo total vs 1 a 1. */
export async function activatePromotionItemsSequentially(params: {
  promotionId: string;
  accountId: string;
  promotionType: string;
  items: BulkActivatePreparedItem[];
  onProgress?: (done: number, total: number) => void;
}): Promise<BulkActivatePromotionItemResult[]> {
  const { promotionId, accountId, promotionType, items, onProgress } = params;
  const results: BulkActivatePromotionItemResult[] = new Array(items.length);
  let doneCount = 0;

  for (let i = 0; i < items.length; i += ACTIVATE_CONCURRENCY) {
    const chunk = items.slice(i, i + ACTIVATE_CONCURRENCY);
    await Promise.all(
      chunk.map(async (item, idxInChunk) => {
        const index = i + idxInChunk;

        if (item.validationError) {
          results[index] = {
            itemId: item.itemId,
            ok: false,
            error: item.validationError,
          };
        } else {
          try {
            await activatePromotionItem(promotionId, item.itemId, {
              accountId,
              promotionType,
              dealPrice: item.dealPrice,
              stock: item.stock,
              offerId: item.offerId,
            });
            results[index] = { itemId: item.itemId, ok: true };
          } catch (err) {
            results[index] = {
              itemId: item.itemId,
              ok: false,
              error: bulkActivateErrorMessage(err),
            };
          }
        }

        doneCount += 1;
        onProgress?.(doneCount, items.length);
      }),
    );
  }

  return results;
}
