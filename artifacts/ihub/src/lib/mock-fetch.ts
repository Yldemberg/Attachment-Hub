import {
  DEMO_ACCOUNT,
  DEMO_ME,
  DEMO_DASHBOARD_SUMMARY,
  DEMO_SALES_CHART_7D,
  DEMO_SALES_CHART_30D,
  DEMO_SALES_CHART_90D,
  DEMO_PRODUCTS,
  DEMO_LOW_STOCK_PRODUCTS,
  DEMO_ORDERS,
  DEMO_QUESTIONS,
  DEMO_NOTIFICATIONS,
} from "./mock-data";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function currentMonthKeyDemo(): string {
  const today = new Date();
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-01`;
}

function productListingForMlItem(mlItemId: string | undefined | null): {
  listingThumbnailUrl: string | null;
  listingPermalink: string | null;
} {
  if (!mlItemId) return { listingThumbnailUrl: null, listingPermalink: null };
  const p = DEMO_PRODUCTS.find((pr) => pr.mlItemId === mlItemId);
  return {
    listingThumbnailUrl: (p?.thumbnail as string | undefined) ?? null,
    listingPermalink: (p as { permalink?: string | null } | undefined)?.permalink ?? null,
  };
}

function paginate<T>(items: T[], page: number, limit: number) {
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.max(1, Math.min(page, totalPages));
  const start = (safePage - 1) * limit;
  const data = items.slice(start, start + limit);
  return { data, pagination: { page: safePage, limit, total, totalPages } };
}

function parseSearch(url: string): URLSearchParams {
  const idx = url.indexOf("?");
  return new URLSearchParams(idx >= 0 ? url.slice(idx + 1) : "");
}

function getNum(params: URLSearchParams, key: string, def: number): number {
  const v = params.get(key);
  return v !== null && !isNaN(Number(v)) ? Number(v) : def;
}

function demoDaysWithoutSales(value: string | null): number | null {
  if (!value) return null;
  const match = value.trim().match(/\d+/);
  if (!match) return null;
  const days = Number(match[0]);
  return Number.isFinite(days) ? days : null;
}

function demoMatchesDays(value: string | null, bucket: string): boolean {
  const days = demoDaysWithoutSales(value);
  if (days == null) return false;
  if (bucket === "2_5") return days >= 2 && days <= 5;
  if (bucket === "6_10") return days >= 6 && days <= 10;
  if (bucket === "over_11") return days >= 11;
  return true;
}

function demoMlOffer(
  itemId: string,
  title: string,
  sku: string,
  status: "started" | "candidate",
  percent: number,
) {
  const net = 100;
  return {
    itemId,
    status,
    title,
    sku,
    originalPrice: 100,
    price: status === "started" ? 80 : null,
    suggestedDiscountedPrice: 80,
    availableQuantity: 5,
    netProceeds: { amount: net, currency: "BRL" },
    taxPercent: 0,
    purchasePrice: Math.round((net - net * (percent / 100)) * 100) / 100,
    accountId: DEMO_ACCOUNT.id,
  };
}

function demoInboxEntry(index: number, percent: number | null) {
  const net = 50;
  const amount = percent == null ? null : Math.round(net * (percent / 100) * 100) / 100;
  return {
    itemId: `MLB${String(100000 + index)}`,
    promotionId: "PROMO-DEMO",
    promotionType: "DEAL",
    promotionTypeLabel: "Campanha",
    promotionName: "Super Ofertas Demo",
    promotionStatus: "started",
    deadlineDate: null,
    itemStatus: "candidate",
    accountId: DEMO_ACCOUNT.id,
    accountNickname: DEMO_ACCOUNT.mlNickname,
    originalPrice: 100,
    suggestedDiscountedPrice: 80,
    discountPercent: 20,
    title: `Anúncio demo ${index + 1}`,
    sku: `SKU-${index + 1}`,
    availableQuantity: 3,
    netProceeds: percent == null ? null : { amount: net, currency: "BRL" },
    taxPercent: 0,
    purchasePrice: amount == null ? null : Math.round((net - amount) * 100) / 100,
  };
}

const DEMO_PROMOTION_INBOX = [
  ...Array.from({ length: 55 }, (_, index) => demoInboxEntry(index, 40)),
  ...Array.from({ length: 20 }, (_, index) => demoInboxEntry(55 + index, 18)),
  ...Array.from({ length: 35 }, (_, index) => demoInboxEntry(75 + index, 8)),
  ...Array.from({ length: 20 }, (_, index) => demoInboxEntry(110 + index, null)),
];

function pathAfterApi(url: string): string {
  const match = url.match(/\/api(\/.*?)(\?|$)/);
  return match ? match[1] : "";
}

type DemoQuestion = (typeof DEMO_QUESTIONS)[number] & { answerText: string | null };
type DemoNotification = (typeof DEMO_NOTIFICATIONS)[number];
type DemoProduct = (typeof DEMO_PRODUCTS)[number];

const _removedPromotionItems = new Set<string>();

let _mockQuestions: DemoQuestion[] = DEMO_QUESTIONS.map((q) => ({ ...q }));
let _mockNotifications: DemoNotification[] = DEMO_NOTIFICATIONS.map((n) => ({ ...n }));
let _mockProducts: DemoProduct[] = DEMO_PRODUCTS.map((p) => ({ ...p }));

const DEMO_LISTING_TEMPLATES = [
  {
    id: "tpl-fam-1",
    userId: "demo-user",
    sourceAccountId: "demo-account-1",
    sourceProductId: "demo-fam-1",
    sourceMlItemId: "MLB6993113104",
    sku: "BolsaLofre",
    name: "Bolsa Mala Esportiva Academia Viagem Fitness Feminina Bordo Preto",
    thumbnail: "https://picsum.photos/seed/bag1/200/200",
    categoryId: "MLB1234",
    listingTypeId: "gold_special",
    condition: "new",
    sourceStatus: "active",
    isFull: false,
    isCatalog: false,
    hasVariations: false,
    lastSyncedAt: "2026-09-29T12:00:00.000Z",
    createdAt: "2026-09-01T12:00:00.000Z",
    updatedAt: "2026-09-29T12:00:00.000Z",
    payload: {
      title: "Bolsa Mala Esportiva Academia Viagem Fitness Feminina Bordo Preto",
      familyId: "8291148670376399",
      familyName: "Bolsa Mala Esportiva Academia",
      categoryId: "MLB1234",
      price: 59.61,
      availableQuantity: 5,
      condition: "new" as const,
      listingTypeId: "gold_special",
      pictureSources: ["https://picsum.photos/seed/bag1/200/200"],
      attributes: [],
    },
  },
  {
    id: "tpl-fam-2",
    userId: "demo-user",
    sourceAccountId: "demo-account-1",
    sourceProductId: "demo-fam-2",
    sourceMlItemId: "MLB5015715957",
    sku: "BolsaLofre",
    name: "Bolsa Academia Mala Mão Viagem Transversal Preto",
    thumbnail: "https://picsum.photos/seed/bag2/200/200",
    categoryId: "MLB1234",
    listingTypeId: "gold_special",
    condition: "new",
    sourceStatus: "active",
    isFull: false,
    isCatalog: false,
    hasVariations: false,
    lastSyncedAt: "2026-09-29T12:00:00.000Z",
    createdAt: "2026-09-01T12:00:00.000Z",
    updatedAt: "2026-09-29T12:00:00.000Z",
    payload: {
      title: "Bolsa Academia Mala Mão Viagem Transversal Preto",
      familyId: "8291148670376399",
      familyName: "Bolsa Mala Esportiva Academia",
      categoryId: "MLB1234",
      price: 80.97,
      availableQuantity: 5,
      condition: "new" as const,
      listingTypeId: "gold_special",
      pictureSources: ["https://picsum.photos/seed/bag2/200/200"],
      attributes: [],
    },
  },
  {
    id: "tpl-fam-3",
    userId: "demo-user",
    sourceAccountId: "demo-account-1",
    sourceProductId: "demo-fam-3",
    sourceMlItemId: "MLB5773290942",
    sku: "BolsaLofre",
    name: "Bolsa Academia Mala Mão Transversal Rosa",
    thumbnail: "https://picsum.photos/seed/bag3/200/200",
    categoryId: "MLB1234",
    listingTypeId: "gold_special",
    condition: "new",
    sourceStatus: "paused",
    isFull: false,
    isCatalog: false,
    hasVariations: false,
    lastSyncedAt: "2026-09-29T12:00:00.000Z",
    createdAt: "2026-09-01T12:00:00.000Z",
    updatedAt: "2026-09-29T12:00:00.000Z",
    payload: {
      title: "Bolsa Academia Mala Mão Transversal Rosa",
      familyId: "8291148670376399",
      familyName: "Bolsa Mala Esportiva Academia",
      categoryId: "MLB1234",
      price: 80.97,
      availableQuantity: 0,
      condition: "new" as const,
      listingTypeId: "gold_special",
      pictureSources: ["https://picsum.photos/seed/bag3/200/200"],
      attributes: [],
    },
  },
];
/** Estoque mandatário demo por SKU */
let _mockMandateQty: Record<string, number> = {};
/** Imposto / preço de compra demo por SKU */
let _mockSkuFinancials: Record<string, { taxPercent: number | null; purchasePrice: number | null }> = {};

type MockMovementListing = {
  storeName: string | null;
  mlItemId: string | null;
  quantity: number;
  success: boolean;
  reason: string | null;
};

type MockInventoryMovement = {
  id: string;
  sku: string;
  source: "manual" | "product" | "sale" | "cancel" | "sync";
  operation: "add" | "subtract" | "set" | "decrement" | "increment" | "sync";
  quantityBefore: number;
  quantityDelta: number;
  quantityAfter: number;
  actorUserId: string | null;
  relatedOrderId: string | null;
  relatedProductId: string | null;
  createdAt: string;
  listings: MockMovementListing[];
};

function hoursAgoIso(hours: number): string {
  return new Date(Date.now() - hours * 3600_000).toISOString();
}

let _mockInventoryMovements: MockInventoryMovement[] = [
  {
    id: "mov-demo-1",
    sku: "TNK-AIR-270-BLK",
    source: "manual",
    operation: "add",
    quantityBefore: 10,
    quantityDelta: 5,
    quantityAfter: 15,
    actorUserId: DEMO_ME.id,
    relatedOrderId: null,
    relatedProductId: null,
    createdAt: hoursAgoIso(6),
    listings: [],
  },
  {
    id: "mov-demo-2",
    sku: "TNK-AIR-270-BLK",
    source: "sale",
    operation: "decrement",
    quantityBefore: 15,
    quantityDelta: -1,
    quantityAfter: 14,
    actorUserId: null,
    relatedOrderId: "2345678901",
    relatedProductId: null,
    createdAt: hoursAgoIso(4),
    listings: [
      {
        storeName: "Loja demo",
        mlItemId: "MLB1000000001",
        quantity: 14,
        success: true,
        reason: null,
      },
      {
        storeName: "Outra loja",
        mlItemId: "MLB1000000002",
        quantity: 14,
        success: false,
        reason: "Mercado Livre não aceitou a quantidade neste anúncio.",
      },
    ],
  },
  {
    id: "mov-demo-3",
    sku: "SMS-A54-128-AZL",
    source: "product",
    operation: "set",
    quantityBefore: 8,
    quantityDelta: 4,
    quantityAfter: 12,
    actorUserId: DEMO_ME.id,
    relatedOrderId: null,
    relatedProductId: null,
    createdAt: hoursAgoIso(28),
    listings: [],
  },
  {
    id: "mov-demo-4",
    sku: "JBL-T510BT-WHT",
    source: "sync",
    operation: "sync",
    quantityBefore: 20,
    quantityDelta: -3,
    quantityAfter: 17,
    actorUserId: DEMO_ME.id,
    relatedOrderId: null,
    relatedProductId: null,
    createdAt: hoursAgoIso(50),
    listings: [],
  },
];

const DEMO_CRITICAL_ADS = [
  {
    itemId: "MLB6993113104",
    nomeLoja: "LOJA_DEMO_BR",
    titulo: "Bolsa Mala Esportiva Academia Viagem Fitness Feminina Bordo Preto Alsa Transversal",
    problemas: "Thumbnail sem qualidade\nSem Clips\nSem Promoção\nFoto principal com baixa resolução — envie uma imagem com pelo menos 1200 px.",
    permalink: "https://www.mercadolivre.com.br/bolsa-bordo",
    status: "active",
    tipoEnvio: "Flex",
    faltasRelevancia: "1",
    diasSemVend: "6",
  },
  {
    itemId: "MLB5015715957",
    nomeLoja: "LOJA_DEMO_BR",
    titulo: "Bolsa Academia Mala Mão Viagem Transversal Blogueira Grande Preto Alsa Transversal",
    problemas: "Sem Promoção\nSem Clips\nAtivo sem vendas há 5 dias",
    permalink: "https://www.mercadolivre.com.br/bolsa-academia",
    status: "active",
    tipoEnvio: "Coleta",
    faltasRelevancia: null,
    diasSemVend: "5",
  },
  {
    itemId: "MLB3847291001",
    nomeLoja: "LOJA_DEMO_BR",
    titulo: "Tênis Nike Air Max 270 Masculino Preto",
    problemas: "Sem Promoção\nThumbnail sem qualidade\nPausado com estoque: 12 un. no anúncio",
    permalink: "https://www.mercadolivre.com.br/tenis-air-max",
    status: "paused",
    tipoEnvio: "Padrão",
    faltasRelevancia: null,
    diasSemVend: "9",
  },
  {
    itemId: "MLB3847291002",
    nomeLoja: "LOJA_DEMO_BR",
    titulo: "Fone de Ouvido Bluetooth JBL Tune 510BT",
    problemas: "Sem Clips\nSem Promoção\nInativo com estoque: 4 un. no Full",
    permalink: "https://www.mercadolivre.com.br/fone-jbl",
    status: "inactive",
    tipoEnvio: "Full",
    faltasRelevancia: null,
    diasSemVend: "15",
  },
];

const _originalFetch = globalThis.fetch;

export function installMockFetch(): void {
  globalThis.fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const path = pathAfterApi(rawUrl);
    const params = parseSearch(rawUrl);

    const page = getNum(params, "page", 1);
    const limit = getNum(params, "limit", 20);

    if (path === "/auth/me") {
      return jsonResponse(DEMO_ME);
    }

    if (path === "/accounts") {
      return jsonResponse({ data: [DEMO_ACCOUNT] });
    }

    if (path.match(/^\/accounts\/[^/]+$/) && method === "GET") {
      return jsonResponse(DEMO_ACCOUNT);
    }

    if (path.match(/^\/accounts\/[^/]+\/sync$/) && method === "POST") {
      return jsonResponse({ message: "Sync iniciada com sucesso (modo demo)" });
    }

    if (path === "/accounts/connect/url") {
      return jsonResponse({ url: "#demo" });
    }

    if (path === "/dashboard/summary") {
      const criticalCount = _mockProducts.filter((p) => (p.availableQuantity ?? 0) < 5).length;
      const unansweredCount = _mockQuestions.filter((q) => q.status === "unanswered").length;
      return jsonResponse({ ...DEMO_DASHBOARD_SUMMARY, criticalStockCount: criticalCount, unansweredQuestions: unansweredCount });
    }

    if (path === "/dashboard/ml-extra-costs") {
      const periodKey = params.get("period_key") ?? currentMonthKeyDemo();
      const today = new Date();
      const [y, m] = periodKey.split("-").map(Number);
      const from = new Date(y, m - 1, 1);
      const isCurrent = periodKey === currentMonthKeyDemo();
      const to = isCurrent ? today : new Date(y, m, 0);
      const fmt = (d: Date) => d.toISOString().slice(0, 10);
      const availablePeriods = Array.from({ length: 12 }, (_, i) => {
        const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
        const rangeFrom = fmt(new Date(d.getFullYear(), d.getMonth(), 1));
        const rangeTo =
          key === currentMonthKeyDemo()
            ? fmt(today)
            : fmt(new Date(d.getFullYear(), d.getMonth() + 1, 0));
        return {
          key,
          dateFrom: rangeFrom,
          dateTo: rangeTo,
          status: key === currentMonthKeyDemo() ? "OPEN" : "CLOSED",
        };
      });
      return jsonResponse({
        periodKey: periodKey,
        selectedPeriodKey: periodKey,
        periodFrom: fmt(from),
        periodTo: fmt(to),
        productAds: 486.5,
        fullShipping: 312.4,
        fullStorage: 189.75,
        totalExtraCosts: 988.65,
        available: true,
        message: null,
        availablePeriods,
      });
    }

    if (path === "/critical-ads") {
      const search = (params.get("search") ?? "").trim().toLowerCase();
      const store = (params.get("store") ?? "").trim().toLowerCase();
      const days = params.get("days_without_sales") ?? "";
      const rows = DEMO_CRITICAL_ADS.filter((ad) => {
        if (store && (ad.nomeLoja ?? "").trim().toLowerCase() !== store) return false;
        if (days && !demoMatchesDays(ad.diasSemVend, days)) return false;
        if (!search) return true;
        return [ad.itemId, ad.nomeLoja, ad.titulo, ad.problemas, ad.faltasRelevancia, ad.status]
          .filter((value): value is string => Boolean(value))
          .join("\n")
          .toLowerCase()
          .includes(search);
      });
      return jsonResponse(paginate(rows, page, limit));
    }

    if (path === "/dashboard/sales-chart") {
      const period = params.get("period") ?? "30d";
      if (period === "7d") return jsonResponse(DEMO_SALES_CHART_7D);
      if (period === "90d") return jsonResponse(DEMO_SALES_CHART_90D);
      return jsonResponse(DEMO_SALES_CHART_30D);
    }

    if (path === "/dashboard/sales-report") {
      const dateFrom = params.get("date_from") ?? "";
      const dateTo = params.get("date_to") ?? "";
      const format = (params.get("format") ?? "json").toLowerCase();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
        return jsonResponse(
          { error: { code: "BAD_REQUEST", message: "date_from e date_to são obrigatórios (YYYY-MM-DD)" } },
          400,
        );
      }
      const paid = DEMO_ORDERS.filter((o) => o.status === "paid" || o.status === "confirmed");
      const rows = paid
        .map((o) => {
          const created = typeof o.createdAt === "string" ? o.createdAt : String(o.createdAt);
          const ref = created.slice(0, 10);
          return { ref, o };
        })
        .filter((x) => x.ref >= dateFrom && x.ref <= dateTo)
        .map((x) => {
          const o = x.o;
          const items = (o.itemsJson as {
            price: number;
            quantity: number;
            sku?: string | null;
            title?: string | null;
            logistic_type?: string | null;
            sale_logistic_type?: string | null;
            listing_type?: string | null;
          }[]) ?? [];
          const lineSubtotal = Math.round(items.reduce((s, it) => s + it.price * it.quantity, 0) * 100) / 100;
          const snap = (o as { reportFinancials?: { itemsSubtotal: number; marketplaceFeesTotal: number; shippingTotal: number } })
            .reportFinancials;
          const itemsSubtotal = snap?.itemsSubtotal ?? lineSubtotal;
          const marketplaceFeesTotal =
            snap?.marketplaceFeesTotal ?? Math.round(lineSubtotal * 0.12 * 100) / 100;
          const shippingTotal = snap?.shippingTotal ?? 14.9;
          const productPurchaseTotal = Math.round(lineSubtotal * 0.42 * 100) / 100;
          const taxTotal = Math.round(lineSubtotal * 0.06 * 100) / 100;
          const netReceivedAmount =
            (snap as { netReceivedAmount?: number | null } | undefined)?.netReceivedAmount ??
            Math.round((lineSubtotal - marketplaceFeesTotal) * 0.92 * 100) / 100;
          const adsFee = Math.round(lineSubtotal * 0.03 * 100) / 100;
          const profit = Math.round((netReceivedAmount - taxTotal - productPurchaseTotal - adsFee) * 100) / 100;
          const first = items[0];
          const sku = [...new Set(items.map((it) => it.sku).filter(Boolean))].join(", ") || null;
          let titleShort: string | null = first?.title?.trim() ? first.title.trim().slice(0, 40) : null;
          if (titleShort && items.length > 1) titleShort = `${titleShort} (+${items.length - 1})`;
          const listingRaw = first?.listing_type;
          const listingTypeLabel =
            listingRaw === "gold_pro" || listingRaw === "gold_premium"
              ? "Premium"
              : listingRaw === "gold_special"
                ? "Clássico"
                : listingRaw ?? "Clássico";
          const logRaw = first?.sale_logistic_type ?? first?.logistic_type ?? "cross_docking";
          const logisticLabel =
            logRaw === "fulfillment"
              ? "Full"
              : logRaw === "self_service" || logRaw === "self_service_in"
                ? "Flex"
                : logRaw === "cross_docking"
                  ? "Coleta"
                  : "Padrão";
          return {
            referenceDate: x.ref,
            mlOrderId: Number(o.mlOrderId),
            accountNickname: o.account?.mlNickname ?? null,
            listingTypeLabel,
            sku,
            titleShort,
            logisticLabel,
            orderTotal: o.totalAmount as number,
            productPurchaseTotal,
            marketplaceFeesTotal,
            shippingTotal,
            taxTotal,
            netReceivedAmount,
            adsFee,
            profit,
          };
        });
      const summary = {
        orderCount: rows.length,
        revenue: rows.reduce((s, r) => s + (r.orderTotal ?? 0), 0),
      };
      if (format === "json") {
        return jsonResponse({
          period: { dateFrom, dateTo },
          summary,
          rows,
        });
      }
      if (format === "csv") {
        const header =
          "Data,Conta,Nº Pedido,Tipo,SKU,Título,Logística,Tot. Venda,P. Compra,Frete/Op.,Imposto,A Receber,Ads,$ Mg Cont";
        const lines = rows.map(
          (r) =>
            `${r.referenceDate},"${(r.accountNickname ?? "").replace(/"/g, '""')}",${r.mlOrderId},${r.listingTypeLabel ?? ""},${r.sku ?? ""},"${(r.titleShort ?? "").replace(/"/g, '""')}",${r.logisticLabel ?? ""},${r.orderTotal ?? ""},${r.productPurchaseTotal},${r.shippingTotal},${r.taxTotal},${r.netReceivedAmount ?? ""},${r.adsFee ?? ""},${r.profit}`,
        );
        const body = "\uFEFF" + [header, ...lines].join("\n");
        return new Response(body, {
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="relatorio-vendas_${dateFrom}_${dateTo}.csv"`,
          },
        });
      }
      return _originalFetch(input, init);
    }

    if (path === "/products/low-stock") {
      const lowStock = _mockProducts.filter((p) => (p.availableQuantity ?? 0) < 5);
      return jsonResponse({ data: lowStock });
    }

    if (path === "/products") {
      let filtered = [..._mockProducts];
      const search = params.get("search");
      if (search && search.trim()) {
        const tokens = search
          .trim()
          .split(/\s+/)
          .map((t) => t.trim().toLowerCase())
          .filter((t) => t.length > 0);
        filtered = filtered.filter((p) => {
          const hay = [
            p.title ?? "",
            p.sku ?? "",
            p.mlItemId ?? "",
            JSON.stringify((p as Record<string, unknown>).variationsJson ?? ""),
          ]
            .join(" ")
            .toLowerCase();
          return tokens.every((t) => hay.includes(t));
        });
      }
      const listingFilter = params.get("listing_filter") ?? params.get("status");
      if (listingFilter === "active" || listingFilter === "paused" || listingFilter === "closed" || listingFilter === "under_review") {
        filtered = filtered.filter((p) => p.status === listingFilter);
      } else if (listingFilter === "flex") {
        filtered = filtered.filter(
          (p) => p.logisticType === "self_service" || p.isFlex === true,
        );
      } else if (listingFilter === "full") {
        filtered = filtered.filter(
          (p) => p.logisticType === "fulfillment" || p.isFull === true,
        );
      } else if (listingFilter === "catalog") {
        filtered = filtered.filter((p) => p.catalogListing === true);
      } else if (listingFilter === "cross") {
        filtered = filtered.filter(
          (p) =>
            p.isFull !== true &&
            (p.logisticType === "cross_docking" ||
              p.logisticType === "xd_drop_off" ||
              (p.logisticType ?? "").includes("cross_docking")),
        );
      } else if (listingFilter === "with_variations") {
        filtered = filtered.filter((p) => {
          const variations = (p as { variationsJson?: unknown }).variationsJson;
          return Array.isArray(variations) && variations.length > 0;
        });
      } else if (listingFilter === "promo") {
        filtered = filtered.filter((p) => {
          const ra = p.regularAmount;
          const am = p.amount;
          const op = (p as { originalPrice?: number | null }).originalPrice;
          const pr = p.price;
          const byMlPrices =
            ra != null && am != null && Number(ra) > Number(am);
          const byDb =
            op != null && pr != null && Number(op) > Number(pr);
          return byMlPrices || byDb;
        });
      }
      filtered.sort((a, b) => {
        const sa = (a.sku ?? "").trim();
        const sb = (b.sku ?? "").trim();
        const aNoSku = sa.length === 0;
        const bNoSku = sb.length === 0;
        if (aNoSku !== bNoSku) return aNoSku ? 1 : -1;
        const bySku = sa.localeCompare(sb, undefined, { numeric: true, sensitivity: "base" });
        if (bySku !== 0) return bySku;
        return (a.mlItemId ?? "").localeCompare(b.mlItemId ?? "", undefined, { numeric: true, sensitivity: "base" });
      });
      return jsonResponse(paginate(filtered, page, limit));
    }

    if (path === "/products/bulk-status" && method === "POST") {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse((init?.body as string) ?? "{}");
      } catch {
        /* ignore */
      }
      const st = body.status === "active" || body.status === "paused" ? body.status : null;
      const rawIds = body.product_ids;
      if (!st || !Array.isArray(rawIds) || rawIds.length === 0) {
        return jsonResponse({ error: { message: "payload inválido" } }, 400);
      }
      const ids = rawIds.filter((id): id is string => typeof id === "string");
      const results: {
        productId: string;
        mlItemId: string | null;
        ok: boolean;
        error?: string;
        skipped?: boolean;
      }[] = [];
      for (const id of ids) {
        const prod = _mockProducts.find((p) => p.id === id);
        if (!prod) {
          results.push({ productId: id, mlItemId: null, ok: false, error: "Anúncio não encontrado" });
          continue;
        }
        if (prod.status !== "active" && prod.status !== "paused") {
          results.push({
            productId: id,
            mlItemId: prod.mlItemId ?? null,
            ok: false,
            skipped: true,
            error: "status não permitido",
          });
          continue;
        }
        if (prod.status === st) {
          results.push({
            productId: id,
            mlItemId: prod.mlItemId ?? null,
            ok: true,
            skipped: true,
          });
          continue;
        }
        _mockProducts = _mockProducts.map((p) => (p.id === id ? { ...p, status: st } : p));
        results.push({ productId: id, mlItemId: prod.mlItemId ?? null, ok: true });
      }
      const summary = {
        updated: results.filter((r) => r.ok && !r.skipped).length,
        skipped: results.filter((r) => r.skipped).length,
        failed: results.filter((r) => !r.ok && !r.skipped).length,
      };
      return jsonResponse({ success: true, status: st, results, summary });
    }

    if (path.match(/^\/products\/([^/]+)\/status$/) && method === "PATCH") {
      const id = path.split("/")[2];
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse((init?.body as string) ?? "{}");
      } catch {
        /* ignore */
      }
      const st = body.status === "active" || body.status === "paused" ? body.status : null;
      if (!st) {
        return jsonResponse({ error: { message: "status inválido" } }, 400);
      }
      const prod = _mockProducts.find((p) => p.id === id);
      if (!prod) {
        return jsonResponse({ error: { message: "not found" } }, 404);
      }
      if (prod.status !== "active" && prod.status !== "paused") {
        return jsonResponse({ error: { message: "status não permitido" } }, 400);
      }
      _mockProducts = _mockProducts.map((p) => (p.id === id ? { ...p, status: st } : p));
      return jsonResponse({ success: true, productId: id, status: st });
    }

    if (path === "/products/bulk-flex" && method === "POST") {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse((init?.body as string) ?? "{}");
      } catch {
        /* ignore */
      }
      const enabled = body.enabled;
      const rawIds = body.product_ids;
      if (typeof enabled !== "boolean" || !Array.isArray(rawIds) || rawIds.length === 0) {
        return jsonResponse({ error: { message: "payload inválido" } }, 400);
      }
      const ids = rawIds.filter((id): id is string => typeof id === "string");
      const results: {
        productId: string;
        mlItemId: string | null;
        ok: boolean;
        error?: string;
        skipped?: boolean;
      }[] = [];
      for (const id of ids) {
        const prod = _mockProducts.find((p) => p.id === id);
        if (!prod) {
          results.push({ productId: id, mlItemId: null, ok: false, error: "Anúncio não encontrado" });
          continue;
        }
        if (!prod.mlItemId) {
          results.push({
            productId: id,
            mlItemId: null,
            ok: false,
            skipped: true,
            error: "Produto sem mlItemId (não ML)",
          });
          continue;
        }
        if (enabled && prod.status !== "active") {
          results.push({
            productId: id,
            mlItemId: prod.mlItemId ?? null,
            ok: false,
            skipped: true,
            error: "Só é possível ativar Flex em anúncios ativos",
          });
          continue;
        }
        if (!enabled && prod.status !== "active" && prod.status !== "paused") {
          results.push({
            productId: id,
            mlItemId: prod.mlItemId ?? null,
            ok: false,
            skipped: true,
            error: "Só é possível desativar Flex em anúncios ativos ou pausados",
          });
          continue;
        }
        const isFlexNow = prod.isFlex === true || prod.logisticType === "self_service";
        if (isFlexNow === enabled) {
          results.push({
            productId: id,
            mlItemId: prod.mlItemId ?? null,
            ok: true,
            skipped: true,
          });
          continue;
        }
        _mockProducts = _mockProducts.map((p) =>
          p.id === id
            ? {
                ...p,
                isFlex: enabled,
                logisticType: enabled ? "self_service" : p.logisticType === "self_service" ? "cross_docking" : p.logisticType,
              }
            : p,
        );
        results.push({ productId: id, mlItemId: prod.mlItemId ?? null, ok: true });
      }
      const summary = {
        updated: results.filter((r) => r.ok && !r.skipped).length,
        skipped: results.filter((r) => r.skipped).length,
        failed: results.filter((r) => !r.ok && !r.skipped).length,
      };
      return jsonResponse({ success: true, enabled, results, summary });
    }

    if (path.match(/^\/products\/([^/]+)\/flex$/) && method === "PATCH") {
      const id = path.split("/")[2];
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse((init?.body as string) ?? "{}");
      } catch {
        /* ignore */
      }
      if (typeof body.enabled !== "boolean") {
        return jsonResponse({ error: { message: "enabled inválido" } }, 400);
      }
      const enabled = body.enabled;
      const prod = _mockProducts.find((p) => p.id === id);
      if (!prod) {
        return jsonResponse({ error: { message: "not found" } }, 404);
      }
      if (!prod.mlItemId) {
        return jsonResponse({ error: { message: "Produto sem mlItemId (não ML)" } }, 400);
      }
      if (enabled && prod.status !== "active") {
        return jsonResponse({ error: { message: "Só é possível ativar Flex em anúncios ativos" } }, 400);
      }
      if (!enabled && prod.status !== "active" && prod.status !== "paused") {
        return jsonResponse({
          error: { message: "Só é possível desativar Flex em anúncios ativos ou pausados" },
        }, 400);
      }
      const logisticType = enabled
        ? "self_service"
        : prod.logisticType === "self_service"
          ? "cross_docking"
          : prod.logisticType;
      _mockProducts = _mockProducts.map((p) =>
        p.id === id ? { ...p, isFlex: enabled, logisticType } : p,
      );
      return jsonResponse({ success: true, productId: id, isFlex: enabled, logisticType });
    }

    if (path.match(/^\/products\/sku\/([^/]+)\/stock$/) && method === "PUT") {
      const sku = path.split("/")[3];
      let body: Record<string, unknown> = {};
      try { body = JSON.parse(init?.body as string ?? "{}"); } catch { /* ignore */ }
      const qty = typeof body.quantity === "number" ? body.quantity : null;
      let updated = 0;
      if (qty !== null) {
        _mockProducts = _mockProducts.map((p) => {
          if (p.sku === sku && !p.isFull) {
            updated++;
            return { ...p, availableQuantity: qty };
          }
          return p;
        });
      }
      return jsonResponse({ updated, skipped: 0 });
    }

    if (path.match(/^\/products\/([^/]+)\/stock$/) && method === "PUT") {
      const id = path.split("/")[2];
      let body: Record<string, unknown> = {};
      try { body = JSON.parse(init?.body as string ?? "{}"); } catch { /* ignore */ }
      const qty = typeof body.quantity === "number" ? body.quantity : null;
      if (qty !== null) {
        const current = _mockProducts.find((p) => p.id === id);
        const sku = current?.sku;
        _mockProducts = _mockProducts.map((p) => {
          if (p.id === id) return { ...p, availableQuantity: qty };
          if (sku && p.sku === sku && !p.isFull) return { ...p, availableQuantity: qty };
          return p;
        });
      }
      return jsonResponse({ success: true });
    }

    if (path.match(/^\/products\/[^/]+$/) && method === "GET") {
      const id = path.split("/")[2];
      const product = _mockProducts.find((p) => p.id === id) ?? _mockProducts[0];
      return jsonResponse(product);
    }

    if (path === "/orders") {
      let filtered = [...DEMO_ORDERS];
      const status = params.get("status");
      if (status) {
        filtered = filtered.filter((o) => o.status === status);
      }
      return jsonResponse(paginate(filtered, page, limit));
    }

    if (path.match(/^\/orders\/[^/]+$/) && method === "GET") {
      const id = path.split("/")[2];
      const order = DEMO_ORDERS.find((o) => o.id === id) ?? DEMO_ORDERS[0];
      return jsonResponse(order);
    }

    if (path === "/questions") {
      let filtered = [..._mockQuestions];
      const status = params.get("status");
      if (status) {
        filtered = filtered.filter((q) => q.status === status);
      }
      const enriched = filtered.map((q) => ({
        ...q,
        ...productListingForMlItem(q.mlItemId),
      }));
      return jsonResponse(paginate(enriched, page, limit));
    }

    if (path.match(/^\/questions\/([^/]+)\/answer$/) && method === "POST") {
      const id = path.split("/")[2];
      let body: Record<string, unknown> = {};
      try { body = JSON.parse(init?.body as string ?? "{}"); } catch { /* ignore */ }
      const text = typeof body.text === "string" ? body.text : "";
      _mockQuestions = _mockQuestions.map((q) =>
        q.id === id ? { ...q, status: "answered", answerText: text } : q
      );
      return jsonResponse({ success: true });
    }

    if (path.match(/^\/questions\/[^/]+$/) && method === "GET") {
      const id = path.split("/")[2];
      const question = _mockQuestions.find((q) => q.id === id) ?? _mockQuestions[0];
      return jsonResponse({
        ...question,
        ...productListingForMlItem(question.mlItemId),
      });
    }

    if (path === "/notifications") {
      let filtered = [..._mockNotifications];
      const isRead = params.get("is_read");
      if (isRead === "false") {
        filtered = filtered.filter((n) => !n.isRead);
      } else if (isRead === "true") {
        filtered = filtered.filter((n) => n.isRead);
      }
      return jsonResponse(paginate(filtered, page, limit));
    }

    if (path.match(/^\/notifications\/([^/]+)\/read$/) && method === "PUT") {
      const id = path.split("/")[2];
      _mockNotifications = _mockNotifications.map((n) =>
        n.id === id ? { ...n, isRead: true } : n
      );
      return jsonResponse({ success: true });
    }

    if (path === "/notifications/read-all" && method === "PUT") {
      const count = _mockNotifications.filter((n) => !n.isRead).length;
      _mockNotifications = _mockNotifications.map((n) => ({ ...n, isRead: true }));
      return jsonResponse({ updated: count });
    }

    if (path === "/inventory/search" && method === "GET") {
      const q = params.get("query")?.trim() ?? "";
      let filtered = _mockProducts.filter((p) => !!p.sku);
      if (q) {
        const tokens = q
          .toLowerCase()
          .split(/\s+/)
          .map((t) => t.trim())
          .filter((t) => t.length > 0);
        filtered = filtered.filter((p) => {
          const hay = [
            p.title ?? "",
            p.sku ?? "",
            p.mlItemId ?? "",
            JSON.stringify((p as Record<string, unknown>).variationsJson ?? ""),
          ]
            .join(" ")
            .toLowerCase();
          return tokens.every((t) => hay.includes(t));
        });
      }
      const bySku = new Map<string, DemoProduct[]>();
      for (const p of filtered) {
        const sku = p.sku as string;
        const list = bySku.get(sku) ?? [];
        list.push(p);
        bySku.set(sku, list);
      }
      const skus = [...bySku.keys()].sort((a, b) => a.localeCompare(b, "pt-BR"));
      const data = skus.map((sku) => {
        const list = bySku.get(sku)!;
        const rep = list.find((p) => !p.isFull) ?? list[0]!;
        const title = (rep.title ?? "").trim();
        const titleShort = title.length <= 72 ? title : `${title.slice(0, 71)}…`;
        const nonFullListingCount = list.filter((p) => !p.isFull).length;
        const fullLocalListingCount = list.filter((p) => p.isFull && p.isFlex).length;
        return {
          sku,
          mandateQuantity: _mockMandateQty[sku] ?? null,
          taxPercent: _mockSkuFinancials[sku]?.taxPercent ?? null,
          purchasePrice: _mockSkuFinancials[sku]?.purchasePrice ?? null,
          thumbnail: rep.thumbnail ?? null,
          titleShort,
          variationLabel: null as string | null,
          currentStock: rep.availableQuantity ?? 0,
          representativeProductId: rep.id,
          listingCount: list.length,
          nonFullListingCount,
          fullLocalListingCount,
        };
      });
      return jsonResponse({ data });
    }

    if (path === "/inventory/movements" && method === "GET") {
      const skuQ = (params.get("sku") ?? "").trim().toLowerCase();
      const sourceQ = (params.get("source") ?? "").trim();
      const dateFrom = params.get("date_from") ?? "";
      const dateTo = params.get("date_to") ?? "";
      const offset = getNum(params, "offset", 0);
      const movLimit = getNum(params, "limit", 50);
      const tz = "America/Sao_Paulo";
      const ymdSp = (iso: string) =>
        new Intl.DateTimeFormat("en-CA", {
          timeZone: tz,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date(iso));
      let rows = _mockInventoryMovements.slice();
      if (skuQ) rows = rows.filter((m) => m.sku.toLowerCase().includes(skuQ));
      if (sourceQ) rows = rows.filter((m) => m.source === sourceQ);
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) rows = rows.filter((m) => ymdSp(m.createdAt) >= dateFrom);
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) rows = rows.filter((m) => ymdSp(m.createdAt) <= dateTo);
      const total = rows.length;
      const data = rows.slice(Math.max(0, offset), Math.max(0, offset) + Math.max(1, movLimit));
      return jsonResponse({ data, total });
    }

    if (path === "/inventory/mandate-adjust" && method === "POST") {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse((init?.body as string) ?? "{}");
      } catch {
        /* ignore */
      }
      const sku = typeof body.sku === "string" ? body.sku.trim() : "";
      const operation = body.operation;
      const amount = typeof body.amount === "number" ? body.amount : -1;
      if (!sku) {
        return jsonResponse({ error: { code: "BAD_REQUEST", message: "sku é obrigatório" } }, 400);
      }
      if (operation !== "add" && operation !== "subtract" && operation !== "set") {
        return jsonResponse({ error: { code: "BAD_REQUEST", message: "operation inválida" } }, 400);
      }
      if (!Number.isInteger(amount) || amount < 0) {
        return jsonResponse({ error: { code: "BAD_REQUEST", message: "amount inválido" } }, 400);
      }
      if ((operation === "add" || operation === "subtract") && amount === 0) {
        return jsonResponse({ error: { code: "BAD_REQUEST", message: "amount deve ser > 0" } }, 400);
      }
      const targets = _mockProducts.filter((p) => p.sku === sku && !p.isFull);
      if (targets.length === 0) {
        return jsonResponse({ error: { code: "NOT_FOUND", message: "SKU não encontrado" } }, 404);
      }
      const baseline =
        _mockMandateQty[sku] !== undefined
          ? _mockMandateQty[sku]
          : Math.min(...targets.map((p) => p.availableQuantity ?? 0));
      let mandateQty: number;
      if (operation === "set") mandateQty = amount;
      else if (operation === "add") mandateQty = baseline + amount;
      else mandateQty = Math.max(0, baseline - amount);
      _mockMandateQty[sku] = mandateQty;
      if (mandateQty !== baseline) {
        _mockInventoryMovements = [
          {
            id: `mov-demo-${Date.now()}`,
            sku,
            source: "manual",
            operation,
            quantityBefore: baseline,
            quantityDelta: mandateQty - baseline,
            quantityAfter: mandateQty,
            actorUserId: DEMO_ME.id,
            relatedOrderId: null,
            relatedProductId: null,
            createdAt: new Date().toISOString(),
            listings: targets.map((product) => ({
              storeName: "Loja demo",
              mlItemId: product.mlItemId,
              quantity: mandateQty,
              success: true,
              reason: null,
            })),
          },
          ..._mockInventoryMovements,
        ];
      }
      const results: Array<{ productId: string; mlItemId: string; success: boolean; reason: string | null }> = [];
      let updated = 0;
      let failed = 0;
      _mockProducts = _mockProducts.map((p) => {
        if (p.sku !== sku || p.isFull) return p;
        updated++;
        results.push({ productId: p.id, mlItemId: p.mlItemId, success: true, reason: null });
        return { ...p, availableQuantity: mandateQty };
      });
      return jsonResponse({ sku, mandateQuantity: mandateQty, updated, failed, results });
    }

    if (path.match(/^\/inventory\/sku\/([^/]+)\/financials$/) && method === "PATCH") {
      const skuEnc = path.split("/")[3];
      let sku = skuEnc;
      try {
        sku = decodeURIComponent(skuEnc);
      } catch {
        sku = skuEnc;
      }
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse((init?.body as string) ?? "{}");
      } catch {
        /* ignore */
      }
      const prev = _mockSkuFinancials[sku] ?? { taxPercent: null as number | null, purchasePrice: null as number | null };
      let taxPercent = prev.taxPercent;
      let purchasePrice = prev.purchasePrice;
      if ("taxPercent" in body) {
        taxPercent = body.taxPercent === null ? null : typeof body.taxPercent === "number" ? body.taxPercent : taxPercent;
      }
      if ("purchasePrice" in body) {
        purchasePrice =
          body.purchasePrice === null
            ? null
            : typeof body.purchasePrice === "number"
              ? body.purchasePrice
              : purchasePrice;
      }
      _mockSkuFinancials[sku] = { taxPercent, purchasePrice };
      return jsonResponse({ sku, taxPercent, purchasePrice });
    }

    if (path.match(/^\/products\/categories\/[^/]+\/attributes$/)) {
      return jsonResponse({ data: [] });
    }

    if (path === "/listing-templates" && method === "GET") {
      const rows = DEMO_LISTING_TEMPLATES.map((template) => {
        const { payload: _payload, ...summary } = template;
        return summary;
      });
      const search = (params.get("search") ?? "").trim().toLowerCase();
      const filtered = search
        ? rows.filter((row) => `${row.name} ${row.sourceMlItemId} ${row.sku ?? ""}`.toLowerCase().includes(search))
        : rows;
      return jsonResponse(paginate(filtered, page, limit));
    }

    const familyMatch = path.match(/^\/listing-templates\/([^/]+)\/family$/);
    if (familyMatch && method === "GET") {
      const current = DEMO_LISTING_TEMPLATES.find((template) => template.id === familyMatch[1]);
      if (!current) return jsonResponse({ error: { code: "NOT_FOUND", message: "Modelo não encontrado" } }, 404);
      const members = DEMO_LISTING_TEMPLATES.filter(
        (template) => template.payload.familyId === current.payload.familyId,
      ).map((template) => ({
        templateId: template.id,
        productId: template.sourceProductId,
        mlItemId: template.sourceMlItemId,
        name: template.name,
        sku: template.sku,
        thumbnail: template.thumbnail,
        isCurrent: template.id === current.id,
        isCatalog: template.isCatalog,
        isFull: template.isFull,
      }));
      return jsonResponse({
        data: {
          familyId: current.payload.familyId ?? null,
          familyName: current.payload.familyName ?? null,
          members,
        },
      });
    }

    const publishMatch = path.match(/^\/listing-templates\/([^/]+)\/publish$/);
    if (publishMatch && method === "POST") {
      const current = DEMO_LISTING_TEMPLATES.find((template) => template.id === publishMatch[1]);
      if (!current) return jsonResponse({ error: { code: "NOT_FOUND", message: "Modelo não encontrado" } }, 404);
      return jsonResponse(
        { data: { productId: `demo-pub-${current.id}`, mlItemId: `MLB9${current.sourceMlItemId.slice(-6)}` } },
        201,
      );
    }

    const templateMatch = path.match(/^\/listing-templates\/([^/]+)$/);
    if (templateMatch && method === "GET") {
      const current = DEMO_LISTING_TEMPLATES.find((template) => template.id === templateMatch[1]);
      if (!current) return jsonResponse({ error: { code: "NOT_FOUND", message: "Modelo não encontrado" } }, 404);
      return jsonResponse({
        data: {
          ...current,
          skuTargets: { total: 1, full: 0, traditional: 1, closed: 0 },
        },
      });
    }

    if (path === "/healthz") {
      return jsonResponse({ status: "ok" });
    }

    if (path === "/promotions/live-offers" && method === "GET") {
      const q = (params.get("search") ?? "").trim().toLowerCase();
      const offers = [
        {
          promotionId: "PRICE_DISCOUNT",
          promotionType: "PRICE_DISCOUNT",
          promotionTypeLabel: "Desconto individual",
          promotionName: "Desconto por porcentagem",
          accountId: DEMO_ACCOUNT.id,
          accountNickname: DEMO_ACCOUNT.mlNickname,
          deadlineDate: "2026-10-29T23:59:59",
          item: {
            itemId: "MLB4589522035",
            status: "started",
            title: "Azul-claro | Bolsa Mala De Mão Azul Claro",
            sku: "BolTraAzu",
            originalPrice: 99.9,
            price: 34.9,
            suggestedDiscountedPrice: 34.9,
            availableQuantity: 6,
            netProceeds: { amount: 21.36, currency: "BRL" },
            taxPercent: 0,
            purchasePrice: 20,
          },
        },
        {
          promotionId: "P-MLB-1111",
          promotionType: "DEAL",
          promotionTypeLabel: "Campanha tradicional",
          promotionName: "11.11",
          accountId: DEMO_ACCOUNT.id,
          accountNickname: DEMO_ACCOUNT.mlNickname,
          deadlineDate: "2026-11-12T23:59:59",
          item: {
            itemId: "MLB4589522035",
            status: "started",
            title: "Azul-claro | Bolsa Mala De Mão Azul Claro",
            sku: "BolTraAzu",
            originalPrice: 99.9,
            price: 86.91,
            suggestedDiscountedPrice: 86.91,
            availableQuantity: 6,
            netProceeds: { amount: 58.29, currency: "BRL" },
            taxPercent: 0,
            purchasePrice: 20,
          },
        },
      ];
      return jsonResponse({
        data: q
          ? offers.filter((offer) =>
              `${offer.item.title} ${offer.item.sku} ${offer.item.itemId}`.toLowerCase().includes(q),
            )
          : offers,
      });
    }

    if (path === "/promotions/price-discount/candidates" && method === "POST") {
      let body: { items?: Array<{ itemId?: string }> } = {};
      try {
        body = JSON.parse((init?.body as string) ?? "{}");
      } catch {
        body = {};
      }
      const sellerCandidates = new Set(
        _mockProducts
          .filter(
            (product) =>
              !!product.mlItemId &&
              (product.availableQuantity ?? 0) > 0 &&
              product.listingType !== "free" &&
              product.listingType !== "bronze" &&
              !product.mlItemId.endsWith("4") &&
              !product.mlItemId.endsWith("5"),
          )
          .map((product) => product.mlItemId as string),
      );
      const itemIds = (body.items ?? [])
        .map((item) => item.itemId)
        .filter((itemId): itemId is string => !!itemId && sellerCandidates.has(itemId));
      return jsonResponse({ itemIds });
    }

    if (path === "/promotions/summary" && method === "GET") {
      return jsonResponse({
        totalCampaigns: 1,
        activeCampaigns: 1,
        candidateItems: DEMO_PROMOTION_INBOX.length,
        expiringToday: 0,
        accounts: [],
      });
    }

    if (path === "/promotions" && method === "GET") {
      if (params.get("status") !== "started") {
        return jsonResponse(paginate([], getNum(params, "page", 1), getNum(params, "limit", 20)));
      }
      return jsonResponse(
        paginate(
          [
            {
              id: "PROMO-ML-DEMO",
              type: "DEAL",
              typeLabel: "Oferta do Mercado Livre",
              name: "Oferta do Mercado Livre",
              status: "started",
              accountId: DEMO_ACCOUNT.id,
              accountNickname: DEMO_ACCOUNT.mlNickname,
            },
            {
              id: "PROMO-SELLER-DEMO",
              type: "PRICE_DISCOUNT",
              typeLabel: "Desconto do seller",
              name: "Desconto do seller",
              status: "started",
              accountId: DEMO_ACCOUNT.id,
              accountNickname: DEMO_ACCOUNT.mlNickname,
            },
            {
              id: "PROMO-1111",
              type: "DEAL",
              typeLabel: "Campanha tradicional",
              name: "11.11",
              status: "started",
              startDate: "2026-10-19T00:00:00.000Z",
              finishDate: "2026-11-12T23:59:59.000Z",
              deadlineDate: "2026-10-19T02:59:59.000Z",
              accountId: DEMO_ACCOUNT.id,
              accountNickname: DEMO_ACCOUNT.mlNickname,
            },
          ],
          getNum(params, "page", 1),
          getNum(params, "limit", 20),
        ),
      );
    }

    const promotionItemDelete = path.match(/^\/promotions\/([^/]+)\/items\/([^/]+)$/);
    if (promotionItemDelete && method === "DELETE") {
      const promotionId = decodeURIComponent(promotionItemDelete[1]);
      const itemId = decodeURIComponent(promotionItemDelete[2]);
      _removedPromotionItems.add(`${promotionId}:${itemId}`);
      return jsonResponse({ ok: true });
    }

    const promotionItemsMatch = path.match(/^\/promotions\/([^/]+)\/items$/);
    if (promotionItemsMatch && method === "GET") {
      const promotionId = decodeURIComponent(promotionItemsMatch[1]);
      const status = params.get("status") ?? "";
      const rows = (
        promotionId === "PROMO-ML-DEMO"
          ? status === "started"
            ? [
                demoMlOffer("MLB2345678901", "Tênis Nike Air Max 270 Masculino Preto", "TNK-AIR-270-BLK", "started", 40),
                demoMlOffer("MLB2345678902", "Smartphone Samsung Galaxy A54 128GB Azul", "SMS-A54-128-AZL", "started", 18),
                demoMlOffer("MLB2345678909", "Mouse Logitech G203 LIGHTSYNC RGB 8000DPI", "LGT-G203-LSYNC", "started", 35),
                demoMlOffer("MLB2345678911", "Impressora HP DeskJet 2776 Multifuncional WiFi", "HP-DJ2776-WIFI", "started", 25),
                demoMlOffer("MLB2345678912", "Capa Silicone Premium Margem Baixa", "CAP-SIL-BAIXA", "started", 8),
                demoMlOffer("MLB2345678913", "Cabo USB-C 1m Nylon Reforçado", "CAB-USBC-1M", "started", 14),
              ]
            : status === "candidate"
              ? [
                  demoMlOffer("MLB5015715957", "Bolsa Academia Mala Mão Viagem Transversal Blogueira Grande Preto Alsa Transversal", "BolsaLofre", "candidate", 32),
                  demoMlOffer("MLB2345678903", "Fone de Ouvido Bluetooth JBL Tune 510BT", "JBL-T510BT-WHT", "candidate", 30),
                  demoMlOffer("MLB2345678907", "Câmera IP WiFi Intelbras Full HD 1080p", "ITB-CAM-IP1080W", "candidate", 10),
                  demoMlOffer("MLB2345678910", "SSD Kingston A400 480GB 2.5 SATA III", "KST-A400-480GB", "candidate", 26),
                ]
              : []
          : promotionId === "PROMO-SELLER-DEMO" && status === "started"
            ? [demoMlOffer("MLB2345678908", "Teclado Mecânico Redragon Kumara K552 RGB", "RD-K552-RGB-BRK", "started", 40)]
            : promotionId === "PROMO-1111" && status === "started"
              ? [
                  {
                    itemId: "MLB6555289558",
                    status: "started" as const,
                    title: "Rosa | Lisa",
                    sku: "BolBagRos",
                    originalPrice: 99.97,
                    price: 20.07,
                    suggestedDiscountedPrice: 67.8,
                    availableQuantity: 13,
                    netProceeds: { amount: 2.51, currency: "BRL" },
                    taxPercent: 0,
                    purchasePrice: 35,
                    accountId: DEMO_ACCOUNT.id,
                  },
                  {
                    itemId: "MLB7349588754",
                    status: "started" as const,
                    title: "Lilás | Lisa",
                    sku: "BolBagLil",
                    originalPrice: 69.9,
                    price: 67.8,
                    suggestedDiscountedPrice: 67.8,
                    availableQuantity: 10,
                    netProceeds: { amount: 49.66, currency: "BRL" },
                    taxPercent: 0,
                    purchasePrice: 20,
                    accountId: DEMO_ACCOUNT.id,
                  },
                ]
              : []
      ).filter((row) => !_removedPromotionItems.has(`${promotionId}:${row.itemId}`));
      return jsonResponse(paginate(rows, getNum(params, "page", 1), getNum(params, "limit", 200)));
    }

    if (path === "/full/overview" && method === "GET") {
      const settings = {
        coverageTargetDays: 25,
        leadTimeDays: 12,
        salesPeriodDays: 15,
        stuckMultiplier: 2,
        whatsappPhone: null,
        alertsEnabled: false,
        alertRuptura: true,
        alertCritico: true,
        alertParado: false,
        alertQuestions: true,
        alertCooldownHours: 24,
      };
      const items = [
        {
          sku: "SKU-FULL-ZERO",
          title: "Camiseta demo Full zerado",
          thumbnail: null,
          mlItemId: "MLB1000000001",
          productId: "demo-full-1",
          permalink: null,
          stockFull: 0,
          notAvailable: 2,
          unitsSoldPeriod: 6,
          salesPerDay: 0.4,
          daysWithoutSales: 1,
          coverageDays: 0,
          suggestedQty: 10,
          sendBy: null,
          status: "ruptura",
          lastSyncedAt: new Date().toISOString(),
          inTransitQty: 0,
          inboundScheduledDate: null,
          listingCount: 1,
          localSaleStatus: "refused",
          localSaleQuantity: 5,
          localSaleReason: "Anúncio sem estoque local habilitado.",
        },
        {
          sku: "SKU-FULL-LOCAL",
          title: "Tênis demo vendendo depósito",
          thumbnail: null,
          mlItemId: "MLB1000000002",
          productId: "demo-full-2",
          permalink: null,
          stockFull: 0,
          notAvailable: 0,
          unitsSoldPeriod: 3,
          salesPerDay: 0.2,
          daysWithoutSales: 2,
          coverageDays: 0,
          suggestedQty: 5,
          sendBy: null,
          status: "ruptura",
          lastSyncedAt: new Date().toISOString(),
          inTransitQty: 0,
          inboundScheduledDate: null,
          listingCount: 1,
          localSaleStatus: "selling",
          localSaleQuantity: 4,
          localSaleReason: null,
        },
        {
          sku: "SKU-FULL-OK",
          title: "Fone demo com estoque no Full",
          thumbnail: null,
          mlItemId: "MLB1000000003",
          productId: "demo-full-3",
          permalink: null,
          stockFull: 8,
          notAvailable: 0,
          unitsSoldPeriod: 4,
          salesPerDay: 0.27,
          daysWithoutSales: 0,
          coverageDays: 30,
          suggestedQty: 0,
          sendBy: null,
          status: "saudavel",
          lastSyncedAt: new Date().toISOString(),
          inTransitQty: 0,
          inboundScheduledDate: null,
          listingCount: 1,
          localSaleStatus: null,
          localSaleQuantity: null,
          localSaleReason: null,
        },
      ];
      const statusFilter = params.get("status");
      const search = (params.get("search") ?? "").trim().toLowerCase();
      const visible = items.filter((item) => {
        if (statusFilter && statusFilter !== "all" && item.status !== statusFilter) return false;
        if (!search) return true;
        return (
          item.sku.toLowerCase().includes(search) ||
          item.title.toLowerCase().includes(search) ||
          item.mlItemId.toLowerCase().includes(search)
        );
      });
      return jsonResponse({
        accountId: params.get("account_id") ?? DEMO_ACCOUNT.id,
        settings,
        kpis: {
          rupturaCount: visible.filter((item) => item.status === "ruptura").length,
          criticoCount: visible.filter((item) => item.status === "critico").length,
          saudavelCount: visible.filter((item) => item.status === "saudavel").length,
          paradoCount: visible.filter((item) => item.status === "parado").length,
          avgCoverageDays: 30,
        },
        items: visible,
        totalFullListings: items.length,
      });
    }

    if (path === "/promotions/inbox" && method === "GET") {
      const page = getNum(params, "page", 1);
      const limit = Math.min(100, Math.max(1, getNum(params, "limit", 20)));
      const q = (params.get("search") ?? "").trim().toLowerCase();
      const filtered = q
        ? DEMO_PROMOTION_INBOX.filter((entry) =>
            `${entry.title ?? ""} ${entry.sku ?? ""} ${entry.itemId}`.toLowerCase().includes(q),
          )
        : DEMO_PROMOTION_INBOX;
      return jsonResponse({
        ...paginate(filtered, page, limit),
        offeredItemIds: DEMO_PROMOTION_INBOX.map((entry) => entry.itemId),
        activeItemIds: [],
      });
    }

    return _originalFetch(input, init);
  };
}
