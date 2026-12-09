"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Building2, Pencil, Plus, RotateCcw, Archive, ArrowRightLeft, CreditCard } from "lucide-react";
import { Button, Card, Field, Input, Pill, type PillTone } from "@/app/components/ui";
import AddCompaniesForm from "@/app/components/AddCompaniesForm";
import { companyLabel, subscriptionKind } from "@/app/components/CompanySwitcher";
import { useGroup } from "@/app/hooks/useGroup";
import { authedFetch } from "@/lib/authedFetch";
import { switchToCompany } from "@/lib/activeCompany";
import { maskCnpj } from "@/lib/contract";
import { getPlan } from "@/lib/billingPlans";
import { formatDate } from "@/lib/format";
import type { GroupCompanyDoc, GroupCompanyView } from "@/lib/groups";

// Configurações > Empresas: painel do grupo econômico. Faturamento centralizado na
// conta principal: aqui ela vê TODAS as empresas, cada uma com a própria
// assinatura, e contrata/gerencia cada uma (o botão leva ao fluxo de assinatura
// existente já no CNPJ certo). CRUD completo: cadastrar, ver, editar nome,
// arquivar (sem apagar dados) e reativar.

type Toast = (msg: string, type?: "success" | "error" | "info") => void;
type Sub = GroupCompanyView["subscription"];

interface Props {
  uid: string;
  /** Empresa em que esta aba está trabalhando (null = conta principal). */
  currentCompanyId: string | null;
  showToast: Toast;
  /** Chegou do cadastro inicial (?novas=1): destaca o próximo passo (assinar). */
  justCreated?: boolean;
}

export default function EmpresasTab({ uid, currentCompanyId, showToast, justCreated }: Props) {
  const t = useTranslations("grupos.tab");
  const { overview, loading, error, refresh } = useGroup(uid, true);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  if (loading) {
    return (
      <Card>
        <p className="text-sm" style={{ color: "var(--text-muted)" }}>
          {t("loading")}
        </p>
      </Card>
    );
  }
  if (error || !overview) {
    return (
      <Card className="space-y-3">
        <p className="text-sm" style={{ color: "var(--neg)" }}>
          {t("loadError")}
        </p>
        <Button variant="secondary" size="sm" onClick={() => void refresh()}>
          {t("retry")}
        </Button>
      </Card>
    );
  }

  const all = [overview.main.subscription, ...overview.companies.map((c) => c.subscription)];
  const activeCount = all.filter((s) => s.isActive).length;
  const remaining = overview.maxCompanies - overview.companies.length;

  return (
    <div className="space-y-5">
      <Card className="space-y-1">
        <div className="flex items-center gap-2">
          <Building2 size={18} style={{ color: "var(--brand)" }} />
          <h2 className="text-base font-bold" style={{ color: "var(--text)" }}>
            {t("title")}
          </h2>
        </div>
        <p className="text-sm" style={{ color: "var(--text-muted)" }}>
          {t("subtitle")}
        </p>
        <p className="text-xs font-semibold pt-1" style={{ color: "var(--text-muted)" }}>
          {t("summary", { active: activeCount, total: all.length })}
        </p>
        {justCreated && (
          <p className="text-xs font-semibold pt-1" style={{ color: "var(--brand)" }}>
            {t("createdPay")}
          </p>
        )}
      </Card>

      <div className="space-y-3">
        <CompanyRow
          uid={uid}
          isMain
          current={currentCompanyId === null}
          item={{
            companyId: "",
            cnpj: overview.main.cnpj ?? "",
            razaoSocial: overview.main.razaoSocial,
            nomeFantasia: overview.main.nomeFantasia,
            subscription: overview.main.subscription,
          }}
        />
        {overview.companies.length === 0 && (
          <p className="text-sm px-1" style={{ color: "var(--text-muted)" }}>
            {t("noCompanies")}
          </p>
        )}
        {overview.companies.map((c) => (
          <CompanyRow
            key={c.companyId}
            uid={uid}
            item={c}
            current={currentCompanyId === c.companyId}
            editing={editing === c.companyId}
            onEdit={() => setEditing(c.companyId)}
            onCancelEdit={() => setEditing(null)}
            onChanged={async (msg) => {
              setEditing(null);
              await refresh();
              showToast(msg, "success");
            }}
            showToast={showToast}
            highlightSubscribe={!!justCreated}
          />
        ))}
      </div>

      <Card className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-bold" style={{ color: "var(--text)" }}>
            {t("addTitle")}
          </h3>
          {!adding && remaining > 0 && (
            <Button size="sm" icon={Plus} onClick={() => setAdding(true)}>
              {t("addTitle")}
            </Button>
          )}
        </div>
        {remaining <= 0 && (
          <p className="text-xs" style={{ color: "var(--text-muted)" }}>
            {t("limit", { max: overview.maxCompanies })}
          </p>
        )}
        {adding && (
          <AddCompaniesForm
            remaining={remaining}
            onCancel={() => setAdding(false)}
            onCreated={async (count) => {
              await refresh();
              showToast(t("created", { count }), "success");
              setAdding(false);
            }}
          />
        )}
      </Card>

      {overview.archived.length > 0 && (
        <Card className="space-y-3">
          <h3 className="text-sm font-bold" style={{ color: "var(--text)" }}>
            {t("archivedTitle")}
          </h3>
          {overview.archived.map((c) => (
            <ArchivedRow
              key={c.companyId}
              item={c}
              onRestored={async () => {
                await refresh();
                showToast(t("restored"), "success");
              }}
              showToast={showToast}
            />
          ))}
        </Card>
      )}
    </div>
  );
}

function statusPill(s: Sub, t: ReturnType<typeof useTranslations>): { tone: PillTone; text: string } {
  if (s.comped) return { tone: "pos", text: t("status.comped") };
  const kind = subscriptionKind(s);
  if (kind === "pending") return { tone: "warn", text: t("status.pending") };
  if (kind === "expired") return { tone: "neg", text: t("status.expired") };
  if (s.cancelled) return { tone: "warn", text: t("status.cancelled") };
  if (s.inTrial) return { tone: "info", text: t("status.trialing") };
  return { tone: "pos", text: t("status.active") };
}

function CompanyRow({
  uid,
  item,
  isMain = false,
  current,
  editing = false,
  onEdit,
  onCancelEdit,
  onChanged,
  showToast,
  highlightSubscribe = false,
}: {
  uid: string;
  item: Omit<GroupCompanyView, "status" | "createdAt" | "updatedAt"> & Partial<GroupCompanyView>;
  isMain?: boolean;
  current: boolean;
  editing?: boolean;
  onEdit?: () => void;
  onCancelEdit?: () => void;
  onChanged?: (message: string) => Promise<void>;
  showToast?: Toast;
  highlightSubscribe?: boolean;
}) {
  const t = useTranslations("grupos.tab");
  const tSw = useTranslations("grupos.switcher");
  const tPlans = useTranslations("plans");
  const locale = useLocale();
  const [razao, setRazao] = useState(item.razaoSocial);
  const [fantasia, setFantasia] = useState(item.nomeFantasia);
  const [busy, setBusy] = useState(false);

  const sub = item.subscription;
  const pill = statusPill(sub, t);
  const kind = subscriptionKind(sub);
  const tier = sub.plan ? getPlan(sub.plan)?.tier : undefined;
  const name = companyLabel(item, isMain ? tSw("main") : tSw("unnamed"));

  async function save() {
    setBusy(true);
    try {
      const res = await authedFetch("/api/groups", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ companyId: item.companyId, razaoSocial: razao, nomeFantasia: fantasia }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || t("errors.generic"));
      await onChanged?.(t("saved"));
    } catch (e) {
      showToast?.(e instanceof Error ? e.message : t("errors.generic"), "error");
    } finally {
      setBusy(false);
    }
  }

  async function archive() {
    if (!window.confirm(t("archiveConfirm", { name }))) return;
    setBusy(true);
    try {
      const res = await authedFetch(`/api/groups?companyId=${encodeURIComponent(item.companyId)}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || t("errors.generic"));
      // Arquivou a empresa em que esta aba estava: volta pra principal.
      if (current) switchToCompany(uid, null);
      else await onChanged?.(t("archived"));
    } catch (e) {
      showToast?.(e instanceof Error ? e.message : t("errors.generic"), "error");
    } finally {
      setBusy(false);
    }
  }

  // Contratar/gerir a assinatura de ESTE CNPJ: entra nele e abre o fluxo de assinatura existente.
  const goBilling = () => switchToCompany(uid, isMain ? null : item.companyId, "/assinatura");
  const open = () => switchToCompany(uid, isMain ? null : item.companyId, "/dashboard");

  return (
    <Card padding="sm" className="space-y-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold truncate" style={{ color: "var(--text)" }}>
              {name}
            </span>
            {isMain && <Pill tone="info">{t("mainBadge")}</Pill>}
            {current && <Pill tone="muted">{t("currentBadge")}</Pill>}
            <Pill tone={pill.tone} dot>
              {pill.text}
            </Pill>
          </div>
          <p className="text-xs mt-0.5" style={{ color: "var(--text-muted)" }}>
            {item.cnpj ? `CNPJ ${maskCnpj(item.cnpj)}` : "—"}
            {tier ? ` · ${t("plan", { plan: tPlans(`tier.${tier}.label`) })}` : ""}
            {kind === "active" && !sub.comped && sub.accessUntil
              ? ` · ${t("until", { date: formatDate(sub.accessUntil, locale) })}`
              : ""}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {kind === "active" && !current && (
            <Button size="sm" variant="secondary" icon={ArrowRightLeft} onClick={open}>
              {t("open")}
            </Button>
          )}
          {!sub.comped && (
            <Button
              size="sm"
              variant={kind !== "active" && highlightSubscribe ? "primary" : "secondary"}
              icon={CreditCard}
              onClick={goBilling}
            >
              {kind === "active" ? t("manageSubscription") : t("subscribe")}
            </Button>
          )}
          {!isMain && !editing && (
            <>
              <Button size="sm" variant="ghost" icon={Pencil} onClick={onEdit} disabled={busy}>
                {t("edit")}
              </Button>
              <Button size="sm" variant="danger" icon={Archive} onClick={archive} loading={busy}>
                {t("archive")}
              </Button>
            </>
          )}
        </div>
      </div>

      {editing && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("razaoSocial")}>
            <Input value={razao} maxLength={120} onChange={(e) => setRazao(e.target.value)} />
          </Field>
          <Field label={t("nomeFantasia")}>
            <Input value={fantasia} maxLength={120} onChange={(e) => setFantasia(e.target.value)} />
          </Field>
          <div className="sm:col-span-2 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onCancelEdit} disabled={busy}>
              {t("cancel")}
            </Button>
            <Button size="sm" onClick={save} loading={busy}>
              {t("save")}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function ArchivedRow({
  item,
  onRestored,
  showToast,
}: {
  item: GroupCompanyDoc;
  onRestored: () => Promise<void>;
  showToast: Toast;
}) {
  const t = useTranslations("grupos.tab");
  const [busy, setBusy] = useState(false);

  async function restore() {
    setBusy(true);
    try {
      // Reativar = cadastrar de novo o mesmo CNPJ: o servidor reconhece o arquivado do próprio grupo.
      const res = await authedFetch("/api/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companies: [{ cnpj: item.cnpj, razaoSocial: item.razaoSocial, nomeFantasia: item.nomeFantasia }],
        }),
      });
      const data = await res.json().catch(() => ({}));
      const r = data?.results?.[0];
      if (!res.ok || !r?.ok) throw new Error(r?.error || data?.error || t("errors.generic"));
      await onRestored();
    } catch (e) {
      showToast(e instanceof Error ? e.message : t("errors.generic"), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold truncate" style={{ color: "var(--text)" }}>
          {companyLabel(item, "—")}
        </p>
        <p className="text-xs" style={{ color: "var(--text-muted)" }}>
          CNPJ {maskCnpj(item.cnpj)}
        </p>
      </div>
      <Button size="sm" variant="secondary" icon={RotateCcw} onClick={restore} loading={busy}>
        {t("restore")}
      </Button>
    </div>
  );
}
