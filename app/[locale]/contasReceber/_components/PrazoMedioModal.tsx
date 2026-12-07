"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Modal } from "@/app/components/ui";
import { formatMoney } from "@/lib/format";
import type { ReceivingTerms } from "@/lib/receivableTerms";

type Scope = "period" | "all";

export function PrazoMedioModal({ open, onClose, periodLabel, period, all }: {
  open: boolean; onClose: () => void; periodLabel: string; period: ReceivingTerms; all: ReceivingTerms;
}) {
  const t = useTranslations("contasReceber.terms");
  const locale = useLocale();
  const [scope, setScope] = useState<Scope>("period");
  const data = scope === "period" ? period : all;
  const days = (n: number) => t("days", { count: n, value: n.toLocaleString(locale, { maximumFractionDigits: 1 }) });
  const delayColor = data.avgDelayDays > 0 ? "var(--neg)" : "var(--pos)";
  const delayText = data.avgDelayDays === 0 ? t("onDay")
    : data.avgDelayDays > 0 ? t("lateBy", { days: days(data.avgDelayDays) }) : t("earlyBy", { days: days(Math.abs(data.avgDelayDays)) });

  return (
    <Modal open={open} onClose={onClose} title={t("title")} size="md">
      <div className="space-y-4 p-5">
        <div className="flex rounded-lg p-1" style={{ background: "var(--cf-input)" }} role="group" aria-label={t("scope")}>
          {(["period", "all"] as const).map((key) => (
            <button key={key} type="button" onClick={() => setScope(key)} aria-pressed={scope === key}
              className="flex-1 cursor-pointer rounded-md px-3 py-1.5 text-xs font-semibold transition-all"
              style={scope === key
                ? { background: "var(--cf-card)", color: "var(--pos)", boxShadow: "0 1px 4px rgba(0,0,0,0.08)" }
                : { background: "transparent", color: "var(--cf-text-2)" }}>
              {key === "period" ? periodLabel : t("allTime")}
            </button>
          ))}
        </div>

        {data.count === 0 ? (
          <p className="rounded-xl p-4 text-sm" style={{ background: "var(--cf-input)", color: "var(--cf-text-2)" }}>{t("empty")}</p>
        ) : (<>
          <div className="rounded-xl p-4" style={{ background: "var(--pos-weak)" }}>
            <p className="text-xs font-semibold" style={{ color: "var(--cf-text-2)" }}>{t("average")}</p>
            <p className="font-heading text-3xl font-bold mono" style={{ color: "var(--pos)" }}>{days(data.avgReceiveDays)}</p>
            <p className="mt-1 text-xs" style={{ color: "var(--cf-text-2)" }}>{t("averageHint", { count: data.count })}</p>
          </div>

          <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {[
              { label: t("contracted"), value: days(data.avgContractedDays), color: "var(--cf-text)" },
              { label: t("delay"), value: delayText, color: delayColor },
              { label: t("onTime"), value: `${data.onTimePct}%`, color: data.onTimePct >= 70 ? "var(--pos)" : "var(--warn)" },
            ].map(({ label, value, color }) => (
              <div key={label} className="rounded-xl border p-3" style={{ borderColor: "var(--cf-border)", background: "var(--cf-input)" }}>
                <dt className="text-xs" style={{ color: "var(--cf-text-2)" }}>{label}</dt>
                <dd className="mt-1 text-sm font-bold" style={{ color }}>{value}</dd>
              </div>
            ))}
          </dl>
        </>)}

        {data.overdue.count > 0 && (
          <p className="rounded-xl p-3 text-xs" style={{ background: "var(--neg-weak)", color: "var(--neg)" }}>
            {t("overdueOpen", { count: data.overdue.count, amount: formatMoney(data.overdue.amount, locale), days: days(data.overdue.avgDaysLate) })}
          </p>
        )}

        {data.clients.length > 0 && (
          <div>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--cf-text-2)" }}>{t("slowest")}</h3>
            <ul className="space-y-1.5">
              {data.clients.slice(0, 5).map((client) => (
                <li key={client.name} className="flex items-center justify-between gap-3 rounded-lg px-3 py-2 text-xs" style={{ background: "var(--cf-input)" }}>
                  <span className="min-w-0 truncate font-semibold" style={{ color: "var(--cf-text)" }}>{client.name}</span>
                  <span className="shrink-0 mono" style={{ color: client.avgDelayDays > 0 ? "var(--neg)" : "var(--pos)" }}>
                    {days(client.avgReceiveDays)} · {t("billCount", { count: client.count })}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <p className="text-xs leading-relaxed" style={{ color: "var(--cf-text-3)" }}>{t("note")}</p>
      </div>
    </Modal>
  );
}
