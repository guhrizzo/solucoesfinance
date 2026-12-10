"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { Building2, Check, ChevronDown, Lock, Settings2 } from "lucide-react";
import { useAccountScope } from "@/app/hooks/useAccountScope";
import { useGroup } from "@/app/hooks/useGroup";
import { switchToCompany } from "@/lib/activeCompany";
import { maskCnpj } from "@/lib/contract";
import type { GroupCompanyView, GroupOverview } from "@/lib/groups";

// Seletor de empresa (CNPJ) do grupo econômico. Aparece só pro login titular que
// já tem ao menos uma empresa adicional. Lista a conta principal + as empresas;
// só entram direto as de assinatura ativa (as demais aparecem travadas, com o
// motivo, e o caminho de regularização fica em Configurações > Empresas).
// Trocar recarrega a página: dados e permissões são relidos do zero pro CNPJ.

type Sub = GroupCompanyView["subscription"];

/** Empresa que nunca pagou ("aguardando pagamento") vs. que já teve acesso e venceu. */
export function subscriptionKind(s: Sub): "active" | "pending" | "expired" {
  if (s.isActive) return "active";
  return !s.plan && !s.autoRenews && !s.comped ? "pending" : "expired";
}

export function companyLabel(c: { nomeFantasia?: string; razaoSocial?: string }, fallback: string): string {
  return c.nomeFantasia?.trim() || c.razaoSocial?.trim() || fallback;
}

interface Props {
  /** "block" ocupa a largura (sidebar/drawer); "inline" é compacto (barra horizontal). */
  variant?: "block" | "inline";
}

export default function CompanySwitcher({ variant = "block" }: Props) {
  const t = useTranslations("grupos.switcher");
  const scope = useAccountScope();
  const { overview } = useGroup(scope.uid, !scope.loading && scope.isOwner && !!scope.uid);
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!overview || overview.companies.length === 0) return null;

  const currentId = scope.companyId ?? null;
  const current = currentId ? overview.companies.find((c) => c.companyId === currentId) : null;
  const mainName = companyLabel(overview.main, t("main"));
  const currentName = current ? companyLabel(current, t("unnamed")) : mainName;

  const go = (companyId: string | null) => {
    if (companyId === currentId) return setOpen(false);
    setSwitching(true);
    switchToCompany(scope.uid, companyId);
  };

  const statusText = (s: Sub, isMain: boolean) => {
    const k = subscriptionKind(s);
    if (k === "active") return null;
    if (isMain) return t("inactiveMain");
    return k === "pending" ? t("pending") : t("expired");
  };

  return (
    <div ref={ref} className="relative" style={{ minWidth: 0 }}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={switching}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t("aria")}
        data-tour-target="company-switcher"
        className="flex items-center gap-2 w-full rounded-lg px-2.5 py-1.5 text-left cursor-pointer disabled:opacity-60"
        style={{
          background: "var(--sunken)",
          border: "1px solid var(--border)",
          color: "var(--text)",
          maxWidth: variant === "inline" ? 220 : undefined,
        }}
      >
        <Building2 size={15} className="shrink-0" style={{ color: "var(--text-muted)" }} />
        <span className="min-w-0 flex-1">
          <span className="block text-[10px] uppercase tracking-wide leading-none" style={{ color: "var(--text-muted)" }}>
            {switching ? t("switching") : t("label")}
          </span>
          <span className="block text-xs font-semibold truncate">{currentName}</span>
        </span>
        <ChevronDown size={13} className="shrink-0" style={{ color: "var(--text-muted)" }} />
      </button>

      {open && (
        <div
          role="listbox"
          className="absolute left-0 right-0 z-50 mt-1 rounded-xl py-1 overflow-y-auto"
          style={{
            minWidth: 240,
            maxHeight: 340,
            background: "var(--surface)",
            border: "1px solid var(--border)",
            boxShadow: "var(--shadow-pop)",
          }}
        >
          <Option
            name={mainName}
            sub={overview.main.cnpj ? t("cnpj", { cnpj: maskCnpj(overview.main.cnpj) }) : t("main")}
            selected={!currentId}
            locked={!overview.main.subscription.isActive}
            note={statusText(overview.main.subscription, true)}
            onPick={() => go(null)}
          />
          {overview.companies.map((c) => {
            const note = statusText(c.subscription, false);
            return (
              <Option
                key={c.companyId}
                name={companyLabel(c, t("unnamed"))}
                sub={t("cnpj", { cnpj: maskCnpj(c.cnpj) })}
                selected={currentId === c.companyId}
                locked={!c.subscription.isActive}
                note={note}
                onPick={() => go(c.companyId)}
              />
            );
          })}
          <div className="my-1" style={{ borderTop: "1px solid var(--border)" }} />
          <Link
            href="/configuracoes?tab=empresas"
            className="flex items-center gap-2 px-3 py-2 text-xs font-semibold"
            style={{ color: "var(--brand)" }}
          >
            <Settings2 size={13} />
            {t("manage")}
          </Link>
        </div>
      )}
    </div>
  );
}

function Option({
  name,
  sub,
  selected,
  locked,
  note,
  onPick,
}: {
  name: string;
  sub: string;
  selected: boolean;
  locked: boolean;
  note: string | null;
  onPick: () => void;
}) {
  // Empresa/conta com assinatura inativa não abre por aqui: o paywall dela já é o
  // caminho de pagamento, acessado por Configurações > Empresas > "Assinar agora".
  // A conta principal inativa também fica travada, mas o usuário que JÁ está nela
  // (paywall) precisa conseguir sair pra uma empresa ativa — por isso só trava a
  // opção quando não é a selecionada.
  const disabled = locked && !selected;
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      aria-disabled={disabled}
      disabled={disabled}
      onClick={onPick}
      className="flex w-full items-center gap-2 px-3 py-2 text-left cursor-pointer disabled:cursor-not-allowed"
      style={{ opacity: disabled ? 0.55 : 1, color: "var(--text)" }}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold truncate">{name}</span>
        <span className="block text-xs truncate" style={{ color: "var(--text-muted)" }}>
          {sub}
        </span>
        {note && (
          <span className="block text-[11px] font-semibold" style={{ color: "var(--warn)" }}>
            {note}
          </span>
        )}
      </span>
      {selected ? <Check size={14} style={{ color: "var(--brand)" }} /> : disabled ? <Lock size={13} /> : null}
    </button>
  );
}

export type { GroupOverview };
