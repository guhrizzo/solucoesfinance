"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Plus, Trash2 } from "lucide-react";
import { Button, Field, Input } from "@/app/components/ui";
import { isValidCnpj, maskCnpj } from "@/lib/contract";
import { authedFetch } from "@/lib/authedFetch";

// Cadastro de um ou vários CNPJs adicionais do grupo (POST /api/groups).
// Cada linha é validada e criada de forma independente: as que dão certo saem da
// lista, as que falham ficam com o motivo ao lado pra corrigir.

interface Row {
  key: number;
  cnpj: string;
  razaoSocial: string;
  nomeFantasia: string;
  error: string | null;
}

let rowKey = 0;
const emptyRow = (): Row => ({ key: ++rowKey, cnpj: "", razaoSocial: "", nomeFantasia: "", error: null });

interface Props {
  /** Chamado quando ao menos uma empresa foi cadastrada (ou reativada). */
  onCreated: (count: number) => void;
  onCancel?: () => void;
  /** Quantas empresas ainda cabem no grupo (limite − ativas). */
  remaining?: number;
  /** Quantas linhas em branco abrir já de início (padrão 1, máx. 10). */
  initialRows?: number;
}

export default function AddCompaniesForm({ onCreated, onCancel, remaining, initialRows = 1 }: Props) {
  const t = useTranslations("grupos.tab");
  const [rows, setRows] = useState<Row[]>(() =>
    Array.from({ length: Math.max(1, Math.min(10, initialRows)) }, emptyRow)
  );
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const patch = (key: number, p: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p, error: null } : r)));

  const canAddRow = remaining === undefined || rows.length < Math.min(10, remaining);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);

    // Validação local primeiro (o servidor revalida tudo).
    let invalid = false;
    const checked = rows.map((r) => {
      const error = !isValidCnpj(r.cnpj)
        ? t("errors.cnpjInvalid")
        : r.razaoSocial.trim().length < 2
          ? t("errors.nameRequired")
          : null;
      if (error) invalid = true;
      return { ...r, error };
    });
    if (invalid) return setRows(checked);

    setSubmitting(true);
    try {
      const res = await authedFetch("/api/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companies: rows.map((r) => ({
            cnpj: r.cnpj,
            razaoSocial: r.razaoSocial,
            nomeFantasia: r.nomeFantasia,
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFormError(data?.error || t("errors.generic"));
        return;
      }
      const results = (data.results ?? []) as Array<{ ok: boolean; cnpj: string; error?: string }>;
      const okCount = results.filter((r) => r.ok).length;
      // Linhas que falharam ficam (na mesma ordem do envio) com o motivo.
      setRows(
        results.length === rows.length
          ? rows.flatMap((r, i) => (results[i].ok ? [] : [{ ...r, error: results[i].error ?? t("errors.generic") }]))
          : rows
      );
      if (okCount > 0) onCreated(okCount);
      if (okCount === results.length) setRows([emptyRow()]);
    } catch {
      setFormError(t("errors.generic"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <p className="text-xs" style={{ color: "var(--text-muted)" }}>
        {t("addHint")}
      </p>

      {rows.map((r, idx) => (
        <fieldset
          key={r.key}
          className="rounded-xl p-3 space-y-3"
          style={{ border: "1px solid var(--border)" }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("cnpj")} error={r.error && (!isValidCnpj(r.cnpj) || !r.razaoSocial) ? r.error : undefined}>
              <Input
                inputMode="numeric"
                autoComplete="off"
                placeholder="00.000.000/0000-00"
                value={r.cnpj}
                onChange={(e) => patch(r.key, { cnpj: maskCnpj(e.target.value) })}
              />
            </Field>
            <Field label={t("razaoSocial")}>
              <Input
                autoComplete="off"
                maxLength={120}
                value={r.razaoSocial}
                onChange={(e) => patch(r.key, { razaoSocial: e.target.value })}
              />
            </Field>
          </div>
          <Field label={t("nomeFantasia")}>
            <Input
              autoComplete="off"
              maxLength={120}
              value={r.nomeFantasia}
              onChange={(e) => patch(r.key, { nomeFantasia: e.target.value })}
            />
          </Field>
          {r.error && isValidCnpj(r.cnpj) && r.razaoSocial && (
            <p role="alert" className="text-xs font-semibold" style={{ color: "var(--neg)" }}>
              {t("errors.rowPrefix", { cnpj: r.cnpj, message: r.error })}
            </p>
          )}
          {rows.length > 1 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon={Trash2}
              onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
              aria-label={`${t("removeRow")} ${idx + 1}`}
            >
              {t("removeRow")}
            </Button>
          )}
        </fieldset>
      ))}

      {formError && (
        <p role="alert" className="text-xs font-semibold" style={{ color: "var(--neg)" }}>
          {formError}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {canAddRow && (
          <Button type="button" variant="secondary" size="sm" icon={Plus} onClick={() => setRows((rs) => [...rs, emptyRow()])}>
            {t("addRow")}
          </Button>
        )}
        <div className="flex-1" />
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel} disabled={submitting}>
            {t("cancel")}
          </Button>
        )}
        <Button type="submit" loading={submitting}>
          {submitting ? t("submitting") : t("submit")}
        </Button>
      </div>
    </form>
  );
}
