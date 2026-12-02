const SENSITIVE_KEY = /token|secret|password|authorization|cookie|client_id|client_secret/i;

export function redactSensitive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => redactSensitive(entry));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY.test(key) ? "[redacted]" : redactSensitive(entry);
    }
    return out;
  }
  if (typeof value === "string") {
    const stripped = value
      .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
      .replace(
        /(access_token|refresh_token|client_secret|client_id)=([^&\s]+)/gi,
        "$1=[redacted]",
      );
    try {
      const parsed = JSON.parse(stripped) as unknown;
      if (parsed && typeof parsed === "object") return JSON.stringify(redactSensitive(parsed));
    } catch {
      // texto comum
    }
    return stripped;
  }
  return value;
}

export function parseMlError(err: unknown): { httpStatus: number | null; responseBody: string } {
  const message = err instanceof Error ? err.message : String(err);
  const match = message.match(/^(?:ML API|Amazon SP-API) (\d+):\s*([\s\S]*)$/);
  if (!match) return { httpStatus: null, responseBody: message };
  const status = Number(match[1]);
  return {
    httpStatus: Number.isFinite(status) ? status : null,
    responseBody: match[2],
  };
}

const MARKETPLACE_ERROR =
  /^(?:ML API \d+:|Amazon SP-API \d+:|Rate limited by Mercado Livre|Rate limited by Amazon|ML API request timed out|Amazon SP-API request timed out)/;

export function isMarketplaceApiError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return MARKETPLACE_ERROR.test(message);
}

export type IhubErrorArea =
  | "estoque"
  | "pergunta"
  | "pedido"
  | "anuncio"
  | "full"
  | "promocao"
  | "conta"
  | "outro";

/** Classifica a chamada pela rota e, no estoque, pelo corpo com quantidade. */
export function areaFromCall(path: string, body?: unknown): IhubErrorArea {
  const route = path.toLowerCase();
  const bodyText = typeof body === "string" ? body.toLowerCase() : "";
  if (route.includes("/answers") || route.includes("/questions") || route.includes("received_questions")) {
    return "pergunta";
  }
  if (route.includes("/orders") || route.includes("/shipments") || route.includes("/packs")) {
    return "pedido";
  }
  if (route.includes("seller-promotions") || route.includes("/promotions")) return "promocao";
  if (
    route.includes("/stock") ||
    bodyText.includes("available_quantity") ||
    bodyText.includes("fulfillment_availability") ||
    (route.includes("/listings/") && bodyText.includes("quantity"))
  ) {
    return "estoque";
  }
  if (route.includes("fulfillment") || route.includes("/fba/") || route.includes("/inventories")) {
    return "full";
  }
  if (
    route.includes("/items") ||
    route.includes("/user-products") ||
    route.includes("/pictures") ||
    route.includes("/listings/")
  ) {
    return "anuncio";
  }
  if (route.includes("/users/") || route.includes("oauth") || route.includes("/applications")) {
    return "conta";
  }
  return "outro";
}

export function resourceIdFromPath(path: string): string | null {
  const mlb = path.match(/MLB\d+/i);
  if (mlb) return mlb[0].toUpperCase();
  const named = path.match(/\/(?:orders|questions|shipments|packs|items|user-products)\/([^/?]+)/i);
  if (!named?.[1]) return null;
  try {
    return decodeURIComponent(named[1]);
  } catch {
    return named[1];
  }
}

export type ItemPromotionSnapshot = {
  id: string | null;
  type: string | null;
  status: string | null;
  name: string | null;
  startDate: string | null;
  endDate: string | null;
  price: number | null;
  originalPrice: number | null;
};

export function snapshotItemPromotions(
  contexts: ReadonlyArray<{
    id?: unknown;
    type?: unknown;
    status?: unknown;
    name?: unknown;
    start_date?: unknown;
    finish_date?: unknown;
    end_date?: unknown;
    price?: unknown;
    original_price?: unknown;
  }>,
): ItemPromotionSnapshot[] {
  return contexts.map((context) => ({
    id: textOrNull(context.id),
    type: textOrNull(context.type),
    status: textOrNull(context.status),
    name: textOrNull(context.name),
    startDate: textOrNull(context.start_date),
    endDate: textOrNull(context.finish_date) ?? textOrNull(context.end_date),
    price: numberOrNull(context.price),
    originalPrice: numberOrNull(context.original_price),
  }));
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
