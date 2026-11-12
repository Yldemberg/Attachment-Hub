import type {
  IhubUiCampo,
  N8nListingAttributeReview,
  N8nListingDraft,
} from "@workspace/api-client-react";

/** Atributos do ML que não ajudam na publicação e poluem a revisão. */
export const HIDDEN_LISTING_ATTRIBUTE_IDS = new Set([
  "HAZMAT_TRANSPORTABILITY",
  "EXCLUDED_PLATFORMS",
  "IS_FLAMMABLE",
  "WITH_POSITIVE_IMPACT",
  "HAS_COMPATIBILITIES",
  "IS_NEW_OFFER",
  "IS_SUITABLE_FOR_SHIPMENT",
  "WITH_EXPIRATION_DATE",
  "EXPIRATION_DATE",
  "ITEM_CONDITION",
]);

export const FACTORY_PACKAGE_ATTRIBUTE_IDS = [
  "PACKAGE_HEIGHT",
  "PACKAGE_WIDTH",
  "PACKAGE_LENGTH",
  "PACKAGE_WEIGHT",
] as const;

/** Campos prioritários para publicação (sempre editáveis quando aplicável). */
export const PRIORITY_ATTRIBUTE_IDS = [
  "SELLER_SKU",
  "GTIN",
  "BRAND",
  "MODEL",
  "GENDER",
  "NET_VOLUME",
  "NET_WEIGHT",
  "SALE_FORMAT",
  "UNITS_PER_PACK",
  "UNIT_VOLUME",
  "COLOR",
  "SIZE",
] as const;

export const WARRANTY_SALE_TERM_IDS = ["WARRANTY_TYPE", "WARRANTY_TIME"] as const;

export const ATTR_LABELS: Record<string, string> = {
  SELLER_SKU: "SKU",
  GTIN: "Código universal de produto (GTIN)",
  BRAND: "Marca",
  MODEL: "Modelo",
  GENDER: "Gênero",
  NET_VOLUME: "Volume líquido",
  NET_WEIGHT: "Peso líquido",
  SALE_FORMAT: "Formato de venda",
  UNITS_PER_PACK: "Unidades por kit",
  UNIT_VOLUME: "Volume da unidade",
  BOTTLES_CAPACITY: "Capacidade de garrafas",
  BOTTLE_CAPACITY: "Capacidade de garrafas",
  CANS_CAPACITY: "Capacidade de latas",
  CAN_CAPACITY: "Capacidade de latas",
  COLOR: "Cor",
  SIZE: "Tamanho",
  WARRANTY_TYPE: "Tipo de garantia",
  WARRANTY_TIME: "Tempo de garantia",
  PACKAGE_HEIGHT: "Altura da embalagem de fábrica",
  PACKAGE_WIDTH: "Largura da embalagem de fábrica",
  PACKAGE_LENGTH: "Comprimento da embalagem de fábrica",
  PACKAGE_WEIGHT: "Peso da embalagem de fábrica",
  SELLER_PACKAGE_HEIGHT: "Altura da embalagem de envio",
  SELLER_PACKAGE_WIDTH: "Largura da embalagem de envio",
  SELLER_PACKAGE_LENGTH: "Comprimento da embalagem de envio",
  SELLER_PACKAGE_WEIGHT: "Peso da embalagem de envio",
};

/** Opções de GENDER no MLB (ids oficiais da categoria). */
export const GENDER_OPTIONS = [
  { id: "339665", name: "Feminino" },
  { id: "339666", name: "Masculino" },
  { id: "110461", name: "Sem gênero" },
  { id: "339668", name: "Meninas" },
  { id: "339667", name: "Meninos" },
  { id: "19159491", name: "Sem gênero infantil" },
] as const;

export const WARRANTY_TYPE_OPTIONS = [
  { id: "2230279", name: "Garantia de fábrica" },
  { id: "2230280", name: "Garantia do vendedor" },
  { id: "6150835", name: "Sem garantia" },
] as const;

export type ReviewFieldGroup =
  | "essenciais"
  | "caracteristicas"
  | "embalagem_fabrica"
  | "embalagem_envio"
  | "outros";

export type ReviewEditableField = {
  id: string;
  label: string;
  group: ReviewFieldGroup;
  valueName: string;
  valueId?: string | null;
  required?: boolean;
  kind: "attribute" | "sale_term";
  inputType?: "text" | "number" | "select";
  options?: Array<{ id: string; name: string }>;
};

function labelFor(id: string, fallback?: string): string {
  return ATTR_LABELS[id] ?? fallback ?? id;
}

export function isHiddenListingAttribute(id: string): boolean {
  return HIDDEN_LISTING_ATTRIBUTE_IDS.has(id);
}

function groupForAttribute(id: string): ReviewFieldGroup {
  if (id === "SELLER_SKU" || id === "GTIN" || id === "BRAND" || id === "MODEL") {
    return "essenciais";
  }
  if ((FACTORY_PACKAGE_ATTRIBUTE_IDS as readonly string[]).includes(id)) {
    return "embalagem_fabrica";
  }
  if (id.startsWith("SELLER_PACKAGE_")) return "embalagem_envio";
  if (
    id === "GENDER" ||
    id === "NET_VOLUME" ||
    id === "NET_WEIGHT" ||
    id === "SALE_FORMAT" ||
    id === "UNITS_PER_PACK" ||
    id === "COLOR" ||
    id === "SIZE" ||
    id === "UNIT_VOLUME"
  ) {
    return "caracteristicas";
  }
  return "outros";
}

function collectNamedAttributes(draft: N8nListingDraft): Map<string, { name: string; value_name?: string; value_id?: string | null }> {
  const map = new Map<string, { name: string; value_name?: string; value_id?: string | null }>();

  const addReview = (items: N8nListingAttributeReview[] | undefined) => {
    for (const item of items ?? []) {
      if (!item?.id || isHiddenListingAttribute(item.id)) continue;
      const valor = item.valor;
      const valueName =
        typeof valor === "string"
          ? valor
          : valor && typeof valor === "object"
            ? (valor as { value_name?: string }).value_name
            : undefined;
      const valueId =
        valor && typeof valor === "object"
          ? (valor as { value_id?: string | null }).value_id
          : undefined;
      map.set(item.id, {
        name: item.name || labelFor(item.id),
        value_name: valueName,
        value_id: valueId,
      });
    }
  };

  addReview(draft._attributes_ficticios);
  addReview(draft._attributes_preenchidos_inteligente);

  for (const attr of draft.payload.attributes) {
    if (!attr.id || isHiddenListingAttribute(attr.id)) continue;
    const prev = map.get(attr.id);
    map.set(attr.id, {
      name: prev?.name ?? labelFor(attr.id),
      value_name: attr.value_name ?? prev?.value_name,
      value_id: attr.value_id ?? prev?.value_id,
    });
  }

  // Garante SKU mesmo se o N8N não enviou; demais prioritários só se já existirem no draft
  if (!map.has("SELLER_SKU")) {
    map.set("SELLER_SKU", { name: labelFor("SELLER_SKU"), value_name: "", value_id: null });
  }

  return map;
}

export function buildReviewEditableFields(
  draft: N8nListingDraft,
  requiredIds: string[] = [],
): ReviewEditableField[] {
  const required = new Set(requiredIds);
  const attrs = collectNamedAttributes(draft);
  // Inclui atributos exigidos pelo ML (ex.: UNITS_PER_PACK) mesmo se ainda não existirem
  for (const id of requiredIds) {
    if (isHiddenListingAttribute(id)) continue;
    if (!attrs.has(id)) {
      attrs.set(id, { name: labelFor(id), value_name: "", value_id: null });
    }
  }

  const fields: ReviewEditableField[] = [];

  for (const [id, meta] of attrs) {
    const field: ReviewEditableField = {
      id,
      label: labelFor(id, meta.name),
      group: groupForAttribute(id),
      valueName: meta.value_name ?? "",
      valueId: meta.value_id,
      required: required.has(id) || id === "SELLER_SKU",
      kind: "attribute",
      inputType: id === "UNITS_PER_PACK" ? "number" : id === "GENDER" ? "select" : "text",
    };
    if (id === "GENDER") {
      field.options = GENDER_OPTIONS.map((o) => ({ id: o.id, name: o.name }));
    }
    fields.push(field);
  }

  // Garantia (sale_terms)
  const saleTerms = draft.payload.sale_terms ?? [];
  const warrantyType = saleTerms.find((t) => t.id === "WARRANTY_TYPE");
  const warrantyTime = saleTerms.find((t) => t.id === "WARRANTY_TIME");

  fields.push({
    id: "WARRANTY_TYPE",
    label: "Tipo de garantia",
    group: "essenciais",
    valueName: warrantyType?.value_name ?? "",
    valueId: warrantyType?.value_id,
    required: true,
    kind: "sale_term",
    inputType: "select",
    options: WARRANTY_TYPE_OPTIONS.map((o) => ({ id: o.id, name: o.name })),
  });

  fields.push({
    id: "WARRANTY_TIME",
    label: "Tempo de garantia",
    group: "essenciais",
    valueName: warrantyTime?.value_name ?? "",
    valueId: warrantyTime?.value_id,
    required: warrantyType?.value_id !== "6150835" && warrantyType?.value_name !== "Sem garantia",
    kind: "sale_term",
    inputType: "text",
  });

  const order: ReviewFieldGroup[] = [
    "essenciais",
    "caracteristicas",
    "embalagem_fabrica",
    "embalagem_envio",
    "outros",
  ];
  const priorityIndex = new Map(PRIORITY_ATTRIBUTE_IDS.map((id, i) => [id, i]));

  return fields.sort((a, b) => {
    const g = order.indexOf(a.group) - order.indexOf(b.group);
    if (g !== 0) return g;
    const pa = priorityIndex.get(a.id as (typeof PRIORITY_ATTRIBUTE_IDS)[number]) ?? 999;
    const pb = priorityIndex.get(b.id as (typeof PRIORITY_ATTRIBUTE_IDS)[number]) ?? 999;
    if (pa !== pb) return pa - pb;
    return a.label.localeCompare(b.label, "pt-BR");
  });
}

export type ReviewFieldIssue = {
  hint: string;
};

function foldFieldName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/["“”']/g, "")
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function fieldIssueKey(field: Pick<ReviewEditableField, "kind" | "id">): string {
  return `${field.kind}:${field.id}`;
}

const COUNT_CAPACITY_IDS: Record<string, string[]> = {
  "capacidade de latas": ["CANS_CAPACITY", "CAN_CAPACITY"],
  "capacidade de garrafas": ["BOTTLES_CAPACITY", "BOTTLE_CAPACITY"],
};

function isCountCapacityId(id: string, label: string): boolean {
  const blob = foldFieldName(`${id} ${label}`);
  return (
    /^(BOTTLES_CAPACITY|BOTTLE_CAPACITY|CANS_CAPACITY|CAN_CAPACITY)$/.test(id.toUpperCase()) ||
    /capacidade de garrafas|capacidade de latas|bottles capacity|bottle capacity|cans capacity/.test(blob)
  );
}

function hintForIncorrectValue(id: string, label: string, current?: string): string {
  const blob = foldFieldName(`${id} ${label}`);
  if (isCountCapacityId(id, label)) {
    const amount = current?.match(/\d+/)?.[0] ?? "7";
    return `Troque por ${amount} un. Este campo é quantidade, não volume. Não use litros.`;
  }
  if (/peso/.test(blob) && /embalagem de envio|seller package weight/.test(blob)) {
    return "Escreva um número inteiro seguido de g. Ex.: 500 g.";
  }
  if (/embalagem de envio|seller package/.test(blob)) {
    return "Escreva um número inteiro seguido de cm. Ex.: 40 cm.";
  }
  return "O Mercado Livre não aceitou este valor. Troque por um número inteiro e a unidade do campo. Ex.: 6 un, 40 cm ou 500 g.";
}

/** Liga cada motivo do aviso ao campo da ficha e ao texto de como corrigir. */
export function getReviewFieldIssues(
  draft: N8nListingDraft,
  fields: ReviewEditableField[],
  reasons: string[],
): Map<string, ReviewFieldIssue> {
  const byName = new Map<string, string>();
  const register = (name: string | undefined, key: string) => {
    const folded = foldFieldName(name ?? "");
    if (!folded) return;
    byName.set(folded, key);
  };

  for (const field of fields) {
    register(field.label, fieldIssueKey(field));
    register(field.id, fieldIssueKey(field));
  }
  for (const item of [
    ...(draft._attributes_ficticios ?? []),
    ...(draft._attributes_preenchidos_inteligente ?? []),
  ]) {
    if (item?.id && item.name) register(item.name, `attribute:${item.id}`);
  }
  for (const secao of draft._ihub_ui?.secoes ?? []) {
    for (const campo of secao.campos ?? []) {
      const key = campo.destino_payload === "sale_terms" ? `sale_term:${campo.id}` : `attribute:${campo.id}`;
      register(campo.label, key);
    }
  }
  register("tipo de garantia", "sale_term:WARRANTY_TYPE");
  register("tempo de garantia", "sale_term:WARRANTY_TIME");
  register("sku", "attribute:SELLER_SKU");

  const issues = new Map<string, ReviewFieldIssue>();
  const add = (key: string | undefined, hint: string) => {
    if (!key || issues.has(key)) return;
    issues.set(key, { hint });
  };

  for (const reason of reasons) {
    const quoted = /inseriu em\s+["“'](.+?)["”']\s+est[aá] incorreto/i.exec(reason);
    if (quoted) {
      const folded = foldFieldName(quoted[1]);
      let key = byName.get(folded);
      if (!key) {
        const aliasId = (COUNT_CAPACITY_IDS[folded] ?? []).find((id) =>
          fields.some((field) => field.kind === "attribute" && field.id.toUpperCase() === id),
        );
        if (aliasId) {
          const field = fields.find(
            (item) => item.kind === "attribute" && item.id.toUpperCase() === aliasId,
          );
          key = field ? fieldIssueKey(field) : undefined;
        }
      }
      const field = fields.find((item) => fieldIssueKey(item) === key);
      add(key, hintForIncorrectValue(field?.id ?? "", quoted[1], field?.valueName));
      continue;
    }
    if (/tipo de garantia/i.test(reason)) {
      add(
        "sale_term:WARRANTY_TYPE",
        "Abra a lista e escolha Garantia do vendedor, Garantia de fábrica ou Sem garantia.",
      );
      continue;
    }
    if (/tempo de garantia/i.test(reason)) {
      add("sale_term:WARRANTY_TIME", "Escreva o prazo com número e unidade. Ex.: 3 meses.");
      continue;
    }
    if (/informe o sku|^sku\b/i.test(reason)) {
      add("attribute:SELLER_SKU", "Preencha o SKU do produto.");
    }
  }

  return issues;
}

export const REVIEW_GROUP_LABELS: Record<ReviewFieldGroup, string> = {
  essenciais: "Essenciais para publicação",
  caracteristicas: "Características principais e secundárias",
  embalagem_fabrica: "Embalagem de fábrica",
  embalagem_envio: "Embalagem de envio",
  outros: "Outros atributos",
};

/** Filtra seções/campos _ihub_ui ocultos e força edição (ignora somente_leitura). */
export function filterEditableIhubUiCampos(campos: IhubUiCampo[] | undefined): IhubUiCampo[] {
  return (campos ?? [])
    .filter((campo) => !isHiddenListingAttribute(campo.id))
    .map((campo) => ({
      ...campo,
      somente_leitura: false,
      label: labelFor(campo.id, campo.label),
    }));
}
