import { cn } from "@/lib/utils";

const LOGISTIC_BADGES: Record<string, { label: string; cls: string }> = {
  fulfillment: { label: "Full", cls: "bg-sky-50 text-sky-700 border-sky-200" },
  cross_docking: { label: "Coleta", cls: "bg-amber-50 text-amber-700 border-amber-200" },
  xd_drop_off: { label: "Places", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  drop_off: { label: "Padrão", cls: "bg-slate-100 text-slate-600 border-slate-200" },
  self_service: { label: "Flex", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  self_service_in: { label: "Flex", cls: "bg-orange-50 text-orange-700 border-orange-200" },
  turbo: { label: "Turbo", cls: "bg-violet-50 text-violet-700 border-violet-200" },
  default: { label: "Padrão", cls: "bg-slate-100 text-slate-600 border-slate-200" },
  custom: { label: "Custom", cls: "bg-slate-100 text-slate-600 border-slate-200" },
  not_specified: { label: "N/D", cls: "bg-slate-100 text-slate-600 border-slate-200" },
};

export function LogisticForms({
  logisticType,
  isFull,
  isFlex,
}: {
  logisticType?: string | null;
  isFull?: boolean | null;
  isFlex?: boolean | null;
}) {
  const forms: { key: string; label: string; cls: string }[] = [];
  const seen = new Set<string>();
  const add = (key: string, label: string, cls: string) => {
    if (seen.has(label)) return;
    seen.add(label);
    forms.push({ key, label, cls });
  };

  for (const raw of (logisticType ?? "").split(",")) {
    const key = raw.trim();
    if (!key) continue;
    const badge = LOGISTIC_BADGES[key] ?? {
      label: key,
      cls: "bg-slate-100 text-slate-600 border-slate-200",
    };
    add(key, badge.label, badge.cls);
  }
  if (isFull) add("fulfillment", LOGISTIC_BADGES.fulfillment.label, LOGISTIC_BADGES.fulfillment.cls);
  if (isFlex) add("self_service_in", LOGISTIC_BADGES.self_service_in.label, LOGISTIC_BADGES.self_service_in.cls);

  if (forms.length === 0) return null;
  return (
    <>
      {forms.map((form) => (
        <span
          key={form.key}
          className={cn("inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-md border", form.cls)}
        >
          {form.label}
        </span>
      ))}
    </>
  );
}
