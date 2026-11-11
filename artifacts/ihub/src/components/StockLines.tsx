import { cn, stockColor } from "@/lib/utils";

export type StockLine = { channel: "full" | "local"; quantity: number | null };

export type SkuStockBalance = { full: number | null; local: number | null };

type StockCarrier = {
  id?: string;
  sku?: string | null;
  availableQuantity?: number | null;
  isFull?: boolean | null;
  logisticType?: string | null;
  stockLines?: StockLine[] | null;
  skuStock?: SkuStockBalance | null;
};

function sellsFull(row: StockCarrier): boolean {
  if (row.isFull) return true;
  const logistic = (row.logisticType ?? "").toLowerCase();
  return logistic === "fulfillment" || logistic.includes("fulfillment");
}

/** Linhas que a API já calculou. Sem elas, Full não usa available_quantity. */
export function stockLinesOf(row: StockCarrier): StockLine[] {
  if (Array.isArray(row.stockLines) && row.stockLines.length > 0) return row.stockLines;
  if (sellsFull(row)) return [{ channel: "full", quantity: null }];
  return [{ channel: "local", quantity: row.availableQuantity ?? 0 }];
}

export function hasSellableStock(row: StockCarrier): boolean {
  return stockLinesOf(row).some((line) => line.quantity != null && line.quantity > 0);
}

export function sellableQuantity(row: StockCarrier): number {
  return stockLinesOf(row).reduce((sum, line) => sum + (line.quantity ?? 0), 0);
}

export function isEmptyStock(row: StockCarrier): boolean {
  const known = stockLinesOf(row)
    .map((line) => line.quantity)
    .filter((qty): qty is number => qty != null);
  return known.length > 0 && known.every((qty) => qty <= 0);
}

/** Soma cada SKU uma vez. Anúncio sem SKU entra com as próprias linhas. */
export function pooledStockLines(rows: StockCarrier[]): StockLine[] {
  const seen = new Set<string>();
  let full = 0;
  let local = 0;
  let fullAny = false;
  let localAny = false;

  for (const row of rows) {
    const key = row.sku?.trim().toLowerCase() || `id:${row.id ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (row.skuStock) {
      if (row.skuStock.full != null) {
        full += row.skuStock.full;
        fullAny = true;
      }
      if (row.skuStock.local != null) {
        local += row.skuStock.local;
        localAny = true;
      }
      continue;
    }
    for (const line of stockLinesOf(row)) {
      if (line.quantity == null) continue;
      if (line.channel === "full") {
        full += line.quantity;
        fullAny = true;
      } else {
        local += line.quantity;
        localAny = true;
      }
    }
  }

  const lines: StockLine[] = [];
  if (fullAny) lines.push({ channel: "full", quantity: full });
  if (localAny) lines.push({ channel: "local", quantity: local });
  if (lines.length === 0) lines.push({ channel: "local", quantity: null });
  return lines;
}

export function pooledUnits(rows: StockCarrier[]): number {
  return pooledStockLines(rows).reduce((sum, line) => sum + (line.quantity ?? 0), 0);
}

export function StockLines({
  lines,
  className,
  quantityClassName = "text-sm",
}: {
  lines: StockLine[];
  className?: string;
  quantityClassName?: string;
}) {
  return (
    <div className={cn("flex flex-col items-end gap-0.5", className)}>
      {lines.map((line) => (
        <span key={line.channel} className="inline-flex items-baseline justify-end gap-1">
          <span className="text-[10px] font-semibold text-muted-foreground">
            {line.channel === "full" ? "Full" : "Local"}
          </span>
          <span className={cn("font-bold tabular-nums leading-none", quantityClassName, stockColor(line.quantity))}>
            {line.quantity == null ? "—" : line.quantity}
          </span>
        </span>
      ))}
    </div>
  );
}
