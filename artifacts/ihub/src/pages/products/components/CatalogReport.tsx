import { useEffect, useMemo, useRef, useState } from "react";
import { listProducts, useListAccounts } from "@workspace/api-client-react";
import { Download, Loader2, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatCurrency } from "@/lib/utils";
import { MLB_LISTING_TYPES } from "./listing-constants";
import { parseVariations } from "./VariationsListing";

const REPORT_TZ = "America/Sao_Paulo";
const PAGE_SIZE = 5000;

type ReportProduct = {
  id: string;
  title?: string | null;
  sku?: string | null;
  amazonSku?: string | null;
  amazonAsin?: string | null;
  availableQuantity?: number | null;
  price?: number | null;
  amount?: number | null;
  status?: string | null;
  isFull?: boolean | null;
  isFlex?: boolean | null;
  catalogListing?: boolean | null;
  logisticType?: string | null;
  thumbnail?: string | null;
  mlItemId?: string | null;
  accountId?: string;
  soldQuantity?: number | null;
  listingType?: string | null;
  variationsJson?: unknown;
  familyId?: string | null;
  familyName?: string | null;
  lastSyncedAt?: string | null;
  stockLines?: Array<{ channel: "full" | "local"; quantity: number | null }>;
  account?: { mlNickname?: string | null } | null;
};

const COLOR_TOKENS: Array<[RegExp, string]> = [
  [/\boff[\s-]?white\b/i, "Off-white"],
  [/\bpreto\b/i, "Preto"],
  [/\bbranco\b/i, "Branco"],
  [/\bmarinho\b/i, "Azul"],
  [/\bazul\b/i, "Azul"],
  [/\bbege\b/i, "Bege"],
  [/\bnude\b/i, "Nude"],
  [/\bcreme\b/i, "Creme"],
  [/\bcaqui\b/i, "Caqui"],
  [/\bvermelho\b/i, "Vermelho"],
  [/\bvinho\b/i, "Vinho"],
  [/\bbord[oô]\b/i, "Bordô"],
  [/\bverde\b/i, "Verde"],
  [/\brosa\b/i, "Rosa"],
  [/\blil[aá]s\b/i, "Lilás"],
  [/\broxo\b/i, "Roxo"],
  [/\bamarelo\b/i, "Amarelo"],
  [/\blaranja\b/i, "Laranja"],
  [/\bgrafite\b/i, "Grafite"],
  [/\bcinza\b/i, "Cinza"],
  [/\bcaramelo\b/i, "Caramelo"],
  [/\bmarrom\b/i, "Marrom"],
  [/\bdourado\b/i, "Dourado"],
  [/\bprata\b/i, "Prata"],
];

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatWhen(date: Date): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: REPORT_TZ,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function fileStamp(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: REPORT_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "payload" in err) {
    const payload = (err as { payload?: { error?: { message?: string } } }).payload;
    if (payload?.error?.message) return payload.error.message;
  }
  if (err instanceof Error && err.message) return err.message;
  return "Não foi possível carregar os anúncios.";
}

function listingSku(p: ReportProduct): string | null {
  const sku = p.sku?.trim() || p.amazonSku?.trim();
  return sku || null;
}

function listingCode(p: ReportProduct): string | null {
  if (p.mlItemId?.trim()) return p.mlItemId.trim();
  if (p.amazonAsin?.trim()) return p.amazonAsin.trim();
  return null;
}

function codeLines(p: ReportProduct): string[] {
  const lines: string[] = [];
  if (p.mlItemId?.trim()) lines.push(p.mlItemId.trim());
  if (p.amazonAsin?.trim()) lines.push(`ASIN ${p.amazonAsin.trim()}`);
  return lines;
}

function familyCode(id: string): string {
  if (id.startsWith("#")) return id;
  if (/^\d+$/.test(id)) return `#${id}`;
  return id;
}

function familyText(p: ReportProduct): string | null {
  const name = p.familyName?.trim() || "";
  const id = p.familyId?.trim() || "";
  if (name && id) return `${name} · ${familyCode(id)}`;
  if (name) return name;
  if (id) return familyCode(id);
  return null;
}

function colorsFromAttributes(raw: unknown): string[] {
  const found: string[] = [];
  for (const variation of parseVariations(raw)) {
    const named = variation.attributes.find((attr) => /cor|color/i.test(attr.name));
    const value = named?.value?.trim() ?? "";
    if (value && value !== "—" && !found.includes(value)) found.push(value);
  }
  return found;
}

function colorsFromTitle(title: string): string[] {
  const found: string[] = [];
  for (const [pattern, label] of COLOR_TOKENS) {
    if (pattern.test(title) && !found.includes(label)) found.push(label);
  }
  return found;
}

function listingColors(p: ReportProduct): string[] {
  const fromAttributes = colorsFromAttributes(p.variationsJson);
  if (fromAttributes.length > 0) return fromAttributes;
  return colorsFromTitle(p.title ?? "");
}

function variationLines(raw: unknown): string[] {
  return parseVariations(raw).map((variation) => {
    const attrs = variation.attributes
      .map((attr) => attr.value)
      .filter((value) => value && value !== "—");
    const parts = [...attrs];
    if (variation.sku) parts.push(`SKU ${variation.sku}`);
    parts.push(`${variation.availableQuantity} un.`);
    return parts.join(" · ");
  });
}

function statusLabel(status?: string | null): string {
  if (status === "active") return "Ativo";
  if (status === "paused") return "Pausado";
  if (status === "closed") return "Encerrado";
  if (status === "under_review") return "Em revisão";
  return status?.trim() || "—";
}

function listingTypeLabel(id?: string | null): string | null {
  if (!id) return null;
  return MLB_LISTING_TYPES.find((type) => type.id === id)?.label ?? null;
}

function logisticsLabel(p: ReportProduct): string | null {
  const parts: string[] = [];
  const logistic = p.logisticType ?? "";
  if (logistic === "fulfillment" || p.isFull) parts.push("Full");
  if (p.isFlex || logistic === "self_service" || logistic.includes("self_service")) parts.push("Flex");
  if (
    logistic === "cross_docking" ||
    logistic === "xd_drop_off" ||
    logistic.includes("cross_docking")
  ) {
    parts.push("Cross");
  }
  if (p.catalogListing) parts.push("Catálogo");
  return parts.length > 0 ? parts.join(" · ") : null;
}

function stockClass(qty: number | null): string {
  if (qty == null) return "";
  if (qty < 5) return "low";
  if (qty <= 20) return "mid";
  return "ok";
}

function salePrice(p: ReportProduct): number | null {
  return p.amount ?? p.price ?? null;
}

function familySortKey(p: ReportProduct): string {
  return (p.familyName?.trim() || p.familyId?.trim() || "\uffff").toLowerCase();
}

function normalizePhotoUrl(raw?: string | null): string | null {
  if (!raw) return null;
  let url = raw.trim();
  if (!url) return null;
  if (url.startsWith("//")) url = `https:${url}`;
  else if (/^http:\/\//i.test(url)) url = `https://${url.slice(url.indexOf("://") + 3)}`;
  if (!url.startsWith("https://")) return null;
  return url;
}

function photoSrc(p: ReportProduct): string | null {
  const fromListing = normalizePhotoUrl(p.thumbnail);
  if (fromListing) return fromListing;
  for (const variation of parseVariations(p.variationsJson)) {
    const fromVariation = normalizePhotoUrl(variation.pictureUrl);
    if (fromVariation) return fromVariation;
  }
  return null;
}

function storeName(p: ReportProduct, nicknames: Record<string, string | null>): string {
  const fromMap = p.accountId ? nicknames[p.accountId]?.trim() : "";
  const fromRow = p.account?.mlNickname?.trim() ?? "";
  return fromMap || fromRow || "Sem loja";
}

function stockParts(p: ReportProduct): Array<{ label: string; qty: number | null }> {
  if (Array.isArray(p.stockLines) && p.stockLines.length > 0) {
    return p.stockLines.map((line) => ({
      label: line.channel === "full" ? "Full" : "Local",
      qty: line.quantity,
    }));
  }
  const full = p.logisticType === "fulfillment" || !!p.isFull || (p.logisticType ?? "").includes("fulfillment");
  return [{ label: full ? "Full" : "Local", qty: p.availableQuantity ?? 0 }];
}

function knownQuantities(p: ReportProduct): number[] {
  return stockParts(p).map((part) => part.qty).filter((qty): qty is number => qty != null);
}

function buildReportHtml(input: {
  products: ReportProduct[];
  accountLabel: string;
  nicknames: Record<string, string | null>;
  generatedAt: Date;
  truncatedAt: number | null;
}): string {
  const { products: source, accountLabel, nicknames, generatedAt, truncatedAt } = input;
  const products = [...source].sort((a, b) => {
    const byStore = storeName(a, nicknames).localeCompare(storeName(b, nicknames), "pt-BR");
    if (byStore !== 0) return byStore;
    const byFamily = familySortKey(a).localeCompare(familySortKey(b), "pt-BR");
    if (byFamily !== 0) return byFamily;
    const bySku = (listingSku(a) ?? "\uffff").localeCompare(listingSku(b) ?? "\uffff", "pt-BR", {
      numeric: true,
      sensitivity: "base",
    });
    if (bySku !== 0) return bySku;
    return (listingCode(a) ?? "").localeCompare(listingCode(b) ?? "", "pt-BR", { numeric: true });
  });
  const units = products.reduce((sum, p) => sum + knownQuantities(p).reduce((inner, qty) => inner + qty, 0), 0);
  const critical = products.filter((p) => knownQuantities(p).some((qty) => qty < 5)).length;
  const empty = products.filter((p) => {
    const qtys = knownQuantities(p);
    return qtys.length > 0 && qtys.every((qty) => qty <= 0);
  }).length;
  const synced = products
    .map((p) => (p.lastSyncedAt ? new Date(p.lastSyncedAt).getTime() : 0))
    .reduce((max, value) => Math.max(max, value), 0);

  let previousStore = "";
  const rows = products
    .map((p) => {
      const sku = listingSku(p);
      const colors = listingColors(p);
      const family = familyText(p);
      const lines = variationLines(p.variationsJson);
      const visibleLines = lines.slice(0, 6);
      const hidden = lines.length - visibleLines.length;
      const photo = photoSrc(p);
      const store = storeName(p, nicknames);
      const typeLabel = listingTypeLabel(p.listingType);
      const logistic = logisticsLabel(p);
      const sold = p.soldQuantity ?? 0;
      const situation = [
        statusLabel(p.status),
        typeLabel,
        logistic,
        sold > 0 ? `${sold} vendidos` : null,
      ].filter(Boolean);
      const stockHtml = stockParts(p)
        .map(
          (part) =>
            `<div class="stockline"><span class="ch">${esc(part.label)}</span> <span class="qty ${stockClass(part.qty)}">${part.qty == null ? "—" : part.qty}</span></div>`,
        )
        .join("");
      const storeBanner =
        store !== previousStore
          ? `<tr class="store"><td colspan="8">${esc(store)}</td></tr>`
          : "";
      previousStore = store;

      return `${storeBanner}<tr>
        <td class="photo">${
          photo
            ? `<img src="${esc(photo)}" alt="" referrerpolicy="no-referrer" />`
            : `<div class="nophoto">sem foto</div>`
        }</td>
        <td>
          <div class="title">${esc(p.title?.trim() || "Sem título")}</div>
          <div class="sub">SKU ${esc(sku ?? "—")}</div>
          ${
            codeLines(p).length
              ? codeLines(p).map((line) => `<div class="sub">${esc(line)}</div>`).join("")
              : `<div class="sub">—</div>`
          }
          ${
            visibleLines.length
              ? `<div class="vars">${visibleLines.map((line) => esc(line)).join("<br />")}${
                  hidden > 0 ? `<br />e mais ${hidden}` : ""
                }</div>`
              : ""
          }
        </td>
        <td class="loja">${esc(store)}</td>
        <td>${colors.length ? esc(colors.join(" · ")) : "—"}</td>
        <td>${family ? esc(family) : "—"}</td>
        <td class="num">${stockHtml}</td>
        <td class="num">${esc(formatCurrency(salePrice(p)))}</td>
        <td class="sit">${situation.map((part) => `<div>${esc(String(part))}</div>`).join("")}</td>
      </tr>`;
    })
    .join("");

  const bodyRows =
    products.length === 0
      ? `<tr><td class="empty" colspan="8">Nenhum anúncio nesta conta. Conecte a conta em Integrações e sincronize o catálogo.</td></tr>`
      : rows;

  const limitNote =
    truncatedAt != null
      ? `<p class="note">A lista passou de ${truncatedAt} anúncios e o relatório foi interrompido nesse ponto.</p>`
      : "";

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>Relatório de anúncios — iHub</title>
  <style>
    @page { size: A4 portrait; margin: 10mm 10mm 12mm; }
    * { box-sizing: border-box; }
    html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { margin: 0; color: #111; font-family: "Segoe UI", Arial, sans-serif; font-size: 8.5pt; }
    header { display: flex; justify-content: space-between; gap: 12px; align-items: flex-end; border-bottom: 2px solid #111; padding-bottom: 6px; }
    h1 { margin: 0; font-size: 15pt; letter-spacing: -0.02em; }
    .brand { font-size: 8pt; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #444; }
    .meta { margin: 2px 0 0; color: #444; font-size: 8pt; }
    .kpis { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }
    .kpi { border: 1px solid #ddd; border-radius: 6px; padding: 4px 8px; min-width: 28mm; }
    .kpi b { display: block; font-size: 13pt; line-height: 1.1; }
    .kpi span { font-size: 7pt; color: #555; }
    .kpi.alert { border-color: #fecaca; background: #fef2f2; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    th { text-align: left; font-size: 7pt; letter-spacing: 0.04em; text-transform: uppercase; color: #555; border-bottom: 1px solid #111; padding: 3px 4px; }
    td { vertical-align: top; border-bottom: 1px solid #e5e5e5; padding: 4px; overflow-wrap: break-word; }
    col.photo { width: 12%; }
    col.loja { width: 14%; }
    col.color { width: 10%; }
    col.family { width: 16%; }
    col.stock { width: 14%; }
    col.price { width: 11%; }
    col.sit { width: 12%; }
    tr.store td { background: #111827; color: #fff; font-size: 11pt; font-weight: 700; letter-spacing: 0.03em; padding: 5px 8px; }
    td.loja { font-weight: 700; color: #1e3a8a; background: #eef2ff; }
    td.photo { width: 16mm; }
    td.photo img, .nophoto { width: 14mm; height: 14mm; object-fit: cover; border: 1px solid #e5e5e5; border-radius: 2px; background: #f4f4f5; }
    .nophoto { display: flex; align-items: center; justify-content: center; color: #888; font-size: 6pt; text-align: center; }
    .title { font-weight: 600; font-size: 8.5pt; line-height: 1.25; }
    .sub, .sit { color: #333; font-size: 7.5pt; line-height: 1.35; }
    .sub { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; }
    .vars { margin-top: 2px; color: #333; font-size: 7.5pt; line-height: 1.35; }
    td.num { white-space: nowrap; }
    .qty { display: inline-block; min-width: 1.8em; text-align: center; font-weight: 700; border-radius: 3px; padding: 1px 4px; }
    .qty.low { background: #fef2f2; color: #b91c1c; }
    .qty.mid { background: #fffbeb; color: #b45309; }
    .qty.ok { background: #ecfdf5; color: #047857; }
    .stockline { margin-bottom: 2px; }
    .ch { display: inline-block; min-width: 2.4em; font-size: 7pt; font-weight: 700; color: #374151; }
    td.empty { padding: 18px 8px; color: #444; }
    .note, footer { margin-top: 8px; color: #555; font-size: 7.5pt; }
  </style>
</head>
<body>
  <header>
    <div>
      <div class="brand">iHub</div>
      <h1>Relatório de anúncios</h1>
      <p class="meta">${esc(accountLabel)} · todos os status · gerado em ${esc(formatWhen(generatedAt))} (Brasília)</p>
    </div>
  </header>
  <div class="kpis">
    <div class="kpi"><b>${products.length}</b><span>anúncios</span></div>
    <div class="kpi"><b>${units}</b><span>unidades em estoque</span></div>
    <div class="kpi alert"><b>${critical}</b><span>estoque crítico (&lt; 5)</span></div>
    <div class="kpi"><b>${empty}</b><span>sem estoque</span></div>
  </div>
  ${
    synced
      ? `<p class="meta">Estoque da última sincronização em ${esc(formatWhen(new Date(synced)))}.</p>`
      : ""
  }
  ${limitNote}
  <table>
    <colgroup>
      <col class="photo" />
      <col />
      <col class="loja" />
      <col class="color" />
      <col class="family" />
      <col class="stock" />
      <col class="price" />
      <col class="sit" />
    </colgroup>
    <thead>
      <tr>
        <th>Foto</th>
        <th>Anúncio</th>
        <th>Loja</th>
        <th>Cor</th>
        <th>Família</th>
        <th>Estoque</th>
        <th>Preço</th>
        <th>Situação</th>
      </tr>
    </thead>
    <tbody>
      ${bodyRows}
    </tbody>
  </table>
  <footer>
    Cor vem do atributo da variação. Sem atributo, usa a cor citada no título.
    Full é o saldo do centro; Local é o depósito do anúncio (no Full com estoque local, o mandatário do SKU).
    Estoque vermelho é menor que 5; âmbar vai até 20. Imprima em A4 retrato ou salve como PDF.
  </footer>
</body>
</html>`;
}

export function CatalogReport({ initialAccountId = "all" }: { initialAccountId?: string }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [accountId, setAccountId] = useState(initialAccountId);
  const { data: accountsData } = useListAccounts();
  const accounts = (
    accountsData as { data?: { id: string; mlNickname?: string | null }[] } | null
  )?.data ?? [];
  const nicknames = useMemo(
    () => Object.fromEntries(accounts.map((account) => [account.id, account.mlNickname ?? null])),
    [accounts],
  );
  const accountLabel =
    accountId === "all" ? "Todas as contas" : (nicknames[accountId] ?? "Conta selecionada");

  useEffect(() => {
    setAccountId(initialAccountId);
  }, [initialAccountId]);
  const [products, setProducts] = useState<ReportProduct[] | null>(null);
  const [truncatedAt, setTruncatedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const generatedAt = useMemo(() => new Date(), [accountId]);

  useEffect(() => {
    let cancelled = false;
    setProducts(null);
    setError(null);
    setReady(false);
    setTruncatedAt(null);

    (async () => {
      try {
        const all: ReportProduct[] = [];
        const seen = new Set<string>();
        let page = 1;
        let totalPages = 1;
        const maxPages = 20;
        do {
          const res = await listProducts({
            page,
            limit: PAGE_SIZE,
            picker: true,
            ...(accountId !== "all" ? { account_id: accountId } : {}),
          });
          for (const row of res.data ?? []) {
            const product = row as ReportProduct;
            if (seen.has(product.id)) continue;
            seen.add(product.id);
            all.push(product);
          }
          totalPages = res.pagination?.totalPages ?? 1;
          page += 1;
        } while (page <= totalPages && page <= maxPages);

        if (cancelled) return;
        setProducts(all);
        if (page > maxPages && totalPages >= page) setTruncatedAt(all.length);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [accountId]);

  const html = useMemo(() => {
    if (!products) return null;
    return buildReportHtml({
      products,
      accountLabel,
      nicknames,
      generatedAt,
      truncatedAt,
    });
  }, [products, accountLabel, nicknames, generatedAt, truncatedAt]);

  const download = () => {
    if (!html) return;
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `relatorio-anuncios-${fileStamp(generatedAt)}.html`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const print = () => {
    frameRef.current?.contentWindow?.print();
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-muted">
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-background px-4 py-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-base font-bold text-foreground">Relatório de anúncios</h1>
          <p className="text-xs text-muted-foreground">
            Folha A4 · {accountLabel} · foto, SKU, MLB, cor, família e estoque
          </p>
        </div>
        {accounts.length > 0 && (
          <Select value={accountId} onValueChange={setAccountId}>
            <SelectTrigger className="h-8 w-[180px] text-xs" aria-label="Conta do relatório">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todas as contas</SelectItem>
              {accounts.map((account) => (
                <SelectItem key={account.id} value={account.id}>
                  {account.mlNickname ?? account.id.slice(0, 8)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Button type="button" variant="outline" size="sm" className="h-8 text-xs" disabled={!html} onClick={download}>
          <Download className="w-3.5 h-3.5" />
          Baixar
        </Button>
        <Button type="button" size="sm" className="h-8 text-xs" disabled={!html || !ready} onClick={print}>
          <Printer className="w-3.5 h-3.5" />
          Imprimir
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-3 md:p-6">
        {!html && !error && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Carregando anúncios…
          </div>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
        {html && (
          <iframe
            ref={frameRef}
            title="Relatório de anúncios para impressão A4"
            srcDoc={html}
            onLoad={() => setReady(true)}
            className="mx-auto block h-full min-h-[70vh] w-[210mm] max-w-none border border-border bg-white shadow-sm"
          />
        )}
      </div>
    </div>
  );
}
