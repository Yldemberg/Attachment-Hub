/** Rótulos curtos que o vendedor reconhece no diagnóstico do anúncio. */
export const SEM_PROMOCAO = "Sem Promoção";
export const SEM_CLIPS = "Sem Clips";
export const THUMBNAIL_SEM_QUALIDADE = "Thumbnail sem qualidade";

const MIN_THUMBNAIL_PX = 1200;

type PictureSize = {
  size?: string | null;
  max_size?: string | null;
};

export function collectProblemLines(value: unknown, depth = 0): string[] {
  if (depth > 5 || value == null) return [];
  if (typeof value === "string") {
    const text = value.trim();
    if (!text || text === "[object Object]") return [];
    if (depth === 0 && (text.startsWith("{") || text.startsWith("["))) {
      try {
        return dedupeLines(collectProblemLines(JSON.parse(text), depth + 1));
      } catch {
        // Texto comum, não JSON.
      }
    }
    return text.split("\n").map((line) => line.trim()).filter(Boolean);
  }
  if (typeof value === "number" || typeof value === "boolean") return [];
  if (Array.isArray(value)) {
    return dedupeLines(value.flatMap((entry) => collectProblemLines(entry, depth + 1)));
  }
  if (typeof value !== "object") return [];

  const record = value as Record<string, unknown>;
  const lines: string[] = [];
  for (const [key, entry] of Object.entries(record)) {
    if (entry === false || entry == null || entry === "") continue;
    if (entry === true) {
      lines.push(key);
      continue;
    }
    lines.push(...collectProblemLines(entry, depth + 1));
  }
  return dedupeLines(lines);
}

export function formatProblemText(value: unknown): string | null {
  const lines = collectProblemLines(value);
  return lines.length > 0 ? lines.join("\n") : null;
}

export function joinProblemLines(...parts: Array<string | null | undefined>): string | null {
  return formatProblemText(parts.filter((part) => part != null && part !== ""));
}

/** Preço local já mostra desconto (regular ou original acima do preço de venda). */
export function priceShowsPromotion(sale: number | null, listPrice: number | null, regularPrice: number | null): boolean {
  if (sale == null || !Number.isFinite(sale) || sale <= 0) return false;
  if (listPrice != null && Number.isFinite(listPrice) && listPrice > sale) return true;
  if (regularPrice != null && Number.isFinite(regularPrice) && regularPrice > sale) return true;
  return false;
}

/** Oferta que o vendedor já entrou: ativa, programada ou em sincronização. Candidato não conta. */
const PARTICIPATING_PROMOTION_STATUSES = new Set(["started", "active", "pending", "sync_requested"]);

export function hasParticipatingPromotion(statuses: Array<string | null | undefined>): boolean {
  return statuses.some((status) => PARTICIPATING_PROMOTION_STATUSES.has((status ?? "").trim().toLowerCase()));
}

export function withoutPromotionLabel(text: string | null): string | null {
  if (!text) return text;
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.toLowerCase() !== SEM_PROMOCAO.toLowerCase());
  return lines.length > 0 ? lines.join("\n") : null;
}

export function moneyAmount(value: string | number | null | undefined): number | null {
  if (value == null || value === "") return null;
  const amount = typeof value === "number" ? value : Number(value);
  return Number.isFinite(amount) ? amount : null;
}

/** Maior lado da foto abaixo de 1200 px, ou anúncio sem foto. Desconhecido não vira problema. */
export function thumbnailNeedsQuality(pictures: PictureSize[] | null | undefined): boolean | null {
  if (pictures == null) return null;
  if (pictures.length === 0) return true;
  const cover = pictures[0];
  const raw = cover?.max_size || cover?.size;
  if (!raw) return null;
  const match = raw.match(/(\d+)\s*x\s*(\d+)/i);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  return Math.max(width, height) < MIN_THUMBNAIL_PX;
}

export function listingQualityLines(input: {
  videoId?: string | null;
  pictures?: PictureSize[] | null;
  /** Quando a foto não traz tamanho, preserva o rótulo que já estava no diagnóstico. */
  keepThumbnailWhenUnknown?: boolean;
}): string[] {
  const lines: string[] = [];
  if (!input.videoId?.trim()) lines.push(SEM_CLIPS);
  const thumbnail = thumbnailNeedsQuality(input.pictures);
  if (thumbnail === true || (thumbnail === null && input.keepThumbnailWhenUnknown)) {
    lines.push(THUMBNAIL_SEM_QUALIDADE);
  }
  return lines;
}

function dedupeLines(lines: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of lines) {
    const key = line.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(line.trim());
  }
  return out;
}
