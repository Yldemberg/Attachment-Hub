import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import {
  publishListingTemplate,
  saveListingTemplateFromProduct,
} from "@workspace/api-client-react";
import { Loader2, Package } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { getStoredToken } from "@/lib/api-client";
import type { EditableTemplateForm } from "./TemplatePayloadEditor";
import { formToPublishOverrides } from "./TemplatePayloadEditor";

type AccountOption = {
  id: string;
  mlNickname?: string | null;
  mlUserId?: string | null;
};

export type FamilyMember = {
  templateId: string | null;
  productId: string | null;
  mlItemId: string;
  name: string;
  sku: string | null;
  thumbnail: string | null;
  isCurrent: boolean;
  isCatalog: boolean;
  isFull: boolean;
};

type FamilyPayload = {
  familyId: string | null;
  familyName: string | null;
  members: FamilyMember[];
};

type PublishResult = {
  key: string;
  name: string;
  ok: boolean;
  mlItemId?: string;
  productId?: string;
  message?: string;
};

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templateId: string;
  accounts: AccountOption[];
  sourceAccountId?: string | null;
  defaultAccountId: string;
  form: EditableTemplateForm | null;
  onPublished: () => void;
};

function errorText(err: unknown): string {
  if (err && typeof err === "object" && "data" in err) {
    const data = (err as { data?: { error?: { message?: string } } }).data;
    if (data?.error?.message) return data.error.message;
  }
  if (err instanceof Error && err.message.trim()) return err.message;
  return "Não foi possível publicar esta variação.";
}

async function fetchFamily(templateId: string): Promise<FamilyPayload> {
  const token = getStoredToken();
  const res = await fetch(`/api/listing-templates/${encodeURIComponent(templateId)}/family`, {
    credentials: "include",
    headers: {
      Accept: "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const body = (await res.json().catch(() => null)) as
    | { data?: FamilyPayload; error?: { message?: string } }
    | null;
  if (!res.ok || !body?.data) {
    throw new Error(body?.error?.message ?? "Não foi possível carregar a família.");
  }
  return body.data;
}

export function PublishFamilyDialog({
  open,
  onOpenChange,
  templateId,
  accounts,
  sourceAccountId,
  defaultAccountId,
  form,
  onPublished,
}: Props) {
  const [accountId, setAccountId] = useState(defaultAccountId);
  const [family, setFamily] = useState<FamilyPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [publishing, setPublishing] = useState(false);
  const [results, setResults] = useState<PublishResult[] | null>(null);

  useEffect(() => {
    if (!open) return;
    setAccountId(defaultAccountId);
    setFamily(null);
    setLoadError(null);
    setResults(null);
    setSelected(new Set());
    let cancelled = false;
    setLoading(true);
    fetchFamily(templateId)
      .then((data) => {
        if (cancelled) return;
        setFamily(data);
        const initial = data.members.filter((member) => !member.isCatalog).map((member) => member.mlItemId);
        setSelected(new Set(initial));
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(errorText(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, templateId, defaultAccountId]);

  const members = family?.members ?? [];
  const publishable = members.filter((member) => !member.isCatalog);
  const selectedMembers = publishable.filter((member) => selected.has(member.mlItemId));
  const allChecked = publishable.length > 0 && selectedMembers.length === publishable.length;
  const familyOnlyHasCurrent = publishable.length < 2;

  const familyLabel = useMemo(() => {
    if (!family) return null;
    const code = family.familyId?.trim();
    const name = family.familyName?.trim();
    if (code && name) return `${name} · #${code.replace(/^#/, "")}`;
    if (code) return `#${code.replace(/^#/, "")}`;
    return name || null;
  }, [family]);

  const toggle = (mlItemId: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(mlItemId);
      else next.delete(mlItemId);
      return next;
    });
  };

  const toggleAll = (checked: boolean) => {
    setSelected(checked ? new Set(publishable.map((member) => member.mlItemId)) : new Set());
  };

  const publishSelected = async () => {
    if (!accountId || selectedMembers.length === 0 || publishing) return;
    setPublishing(true);
    const next: PublishResult[] = [];
    for (const member of selectedMembers) {
      try {
        let templateToPublish = member.templateId;
        if (!templateToPublish) {
          if (!member.productId) throw new Error("Esta variação ainda não tem modelo salvo.");
          const saved = await saveListingTemplateFromProduct(member.productId);
          templateToPublish = saved.data.id;
        }
        const overrides = member.isCurrent && form ? formToPublishOverrides(form) : undefined;
        const created = await publishListingTemplate(templateToPublish, {
          targetAccountId: accountId,
          ...(overrides ? { overrides } : {}),
        });
        next.push({
          key: member.mlItemId,
          name: member.name,
          ok: true,
          mlItemId: created.data.mlItemId,
          productId: created.data.productId,
        });
      } catch (err) {
        next.push({ key: member.mlItemId, name: member.name, ok: false, message: errorText(err) });
      }
    }
    setResults(next);
    setPublishing(false);
    if (next.some((row) => row.ok)) onPublished();
  };

  return (
    <Dialog open={open} onOpenChange={(value) => !publishing && onOpenChange(value)}>
      <DialogContent className="flex max-h-[min(90vh,40rem)] w-[min(calc(100%-2rem),32rem)] max-w-lg flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 space-y-1.5 px-6 pb-2 pt-6 text-left">
          <DialogTitle className="pr-6">Publicar família</DialogTitle>
          <DialogDescription className="text-left">
            Marque as variações que devem virar anúncios novos. O botão Publicar esta variação, no
            rodapé, continua criando só o anúncio aberto.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto px-6 py-2">
          <div className="space-y-1.5">
            <Label className="text-xs">Conta de destino</Label>
            <select
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              disabled={publishing || accounts.length === 0}
              className="h-9 w-full rounded-lg border border-border bg-input px-3 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-60"
            >
              {accounts.length === 0 ? (
                <option value="">Nenhuma conta conectada</option>
              ) : (
                accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.mlNickname ?? account.mlUserId ?? account.id}
                    {account.id === sourceAccountId ? " (mesma conta)" : ""}
                  </option>
                ))
              )}
            </select>
          </div>

          {loading ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Buscando variações da família…
            </p>
          ) : null}

          {loadError ? (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800">
              {loadError}
            </p>
          ) : null}

          {family && !loading ? (
            <div className="space-y-2">
              {familyLabel ? (
                <p className="min-w-0 truncate font-mono text-[11px] text-muted-foreground" title={familyLabel}>
                  {familyLabel}
                </p>
              ) : null}
              {familyOnlyHasCurrent ? (
                <p className="rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
                  Esta família só tem esta variação. Use <strong>Publicar esta variação</strong> no
                  rodapé.
                </p>
              ) : (
                <label className="flex items-center gap-2 text-xs font-medium text-foreground">
                  <Checkbox
                    checked={allChecked}
                    onCheckedChange={(checked) => toggleAll(checked === true)}
                    disabled={publishing}
                    aria-label="Marcar todas as variações"
                  />
                  {selectedMembers.length} de {publishable.length} variações
                </label>
              )}
              <div className="max-h-64 min-w-0 space-y-1 overflow-y-auto rounded-lg border border-border p-1">
                {members.map((member) => {
                  const disabled = member.isCatalog || publishing || !!results;
                  return (
                    <label
                      key={member.mlItemId}
                      className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted/50"
                    >
                      <Checkbox
                        checked={selected.has(member.mlItemId)}
                        disabled={disabled}
                        onCheckedChange={(checked) => toggle(member.mlItemId, checked === true)}
                        aria-label={`Publicar ${member.name}`}
                      />
                      {member.thumbnail ? (
                        <img src={member.thumbnail} alt="" className="size-9 shrink-0 rounded-md bg-muted object-cover" />
                      ) : (
                        <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted">
                          <Package className="size-4 text-muted-foreground/40" />
                        </div>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-foreground">
                          {member.name}
                          {member.isCurrent ? " · esta" : ""}
                        </span>
                        <span className="block truncate font-mono text-[10px] text-muted-foreground">
                          {member.mlItemId}
                          {member.sku ? ` · ${member.sku}` : ""}
                          {member.isCatalog ? " · catálogo" : ""}
                          {member.isFull ? " · Full" : ""}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
              <p className="text-[11px] text-muted-foreground">
                Os ajustes desta tela valem só para a variação aberta. As outras saem com o modelo já
                salvo. Anúncio Full vira anúncio tradicional.
              </p>
            </div>
          ) : null}

          {results ? (
            <div className="space-y-1">
              {results.map((row) => (
                <div
                  key={row.key}
                  className={
                    row.ok
                      ? "rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs text-emerald-800"
                      : "rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-800"
                  }
                >
                  <p className="font-medium">{row.name}</p>
                  {row.ok && row.mlItemId ? (
                    <p className="mt-0.5 font-mono">
                      {row.mlItemId}
                      {row.productId ? (
                        <>
                          {" "}
                          · <Link href={`/products/${row.productId}`} className="underline">abrir</Link>
                        </>
                      ) : null}
                    </p>
                  ) : (
                    <p className="mt-0.5">{row.message}</p>
                  )}
                </div>
              ))}
            </div>
          ) : null}
        </div>

        <DialogFooter className="shrink-0 gap-2 border-t px-6 py-4 sm:space-x-0">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={publishing}>
            Fechar
          </Button>
          <Button
            onClick={publishSelected}
            disabled={
              publishing ||
              loading ||
              !!loadError ||
              !accountId ||
              familyOnlyHasCurrent ||
              selectedMembers.length === 0 ||
              !!results
            }
          >
            {publishing ? <Loader2 className="size-4 animate-spin" /> : null}
            Publicar seleção
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
