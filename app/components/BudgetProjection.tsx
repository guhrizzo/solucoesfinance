"use client";

import { Fragment, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, CalendarRange, ChevronDown, Pencil } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Button, Input, Modal, MoneyInput, Select, Sensitive, parseAmount } from "./ui";
import {
  budgetGroups, buildBudgetProjection, type BudgetGroup, type ProjectionMonth, type ProjectionOverrides, type ProjectionSources,
} from "@/lib/budgetProjection";
import { formatMoney } from "@/lib/format";

const scenarios = { conservative: "0", base: "2", optimistic: "5" };
type Scenario = keyof typeof scenarios;
type Horizon = "3" | "6" | "12";

function rate(value: string) {
  return Math.max(-100, Math.min(100, Number(value.replace(",", ".")) || 0));
}

function readOverrides(key: string): ProjectionOverrides {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
    return Object.fromEntries(Object.entries(stored).flatMap(([month, values]) => {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !values || typeof values !== "object" || Array.isArray(values)) return [];
      const amounts = Object.entries(values).filter((entry): entry is [string, number] => {
        const [, value] = entry;
        return typeof value === "number" && Number.isFinite(value) && value >= 0;
      });
      return [[month, Object.fromEntries(amounts)]];
    }));
  } catch {
    return {};
  }
}

function MonthEditor({ month, caption, overrides, onSave, onClose }: {
  month: ProjectionMonth; caption: string; overrides: ProjectionOverrides;
  onSave: (item: string, amount: number | undefined) => void; onClose: () => void;
}) {
  const t = useTranslations("fluxoCaixa.projection");
  const itemId = useId();
  const amountId = useId();
  const [key, setKey] = useState("income");
  const [draft, setDraft] = useState<string | null>(null);
  const options = [{ value: "income", label: t("income") }, ...month.items.map((item) => ({
    value: item.key, label: item.baseline ? t("baselineItem") : item.label || t(item.group), hint: t(item.group),
  }))];
  const current = key === "income" ? month.income : month.items.find((item) => item.key === key)?.amount ?? 0;
  const changed = Object.hasOwn(overrides[month.month] ?? {}, key);
  const parsed = draft === null ? current : parseAmount(draft.includes(",") ? draft : draft.replaceAll(".", ""));
  const valid = draft === null || /^(\d+|\d{1,3}(\.\d{3})+)(,\d{0,2})?$/.test(draft) && Number.isFinite(parsed);

  return (
    <Modal open onClose={onClose} title={t("editMonth", { month: caption })} size="sm">
      <form className="space-y-4 p-5" onSubmit={(event) => {
        event.preventDefault();
        if (valid) onSave(key, parsed);
      }}>
        <div className="grid gap-1.5 text-sm">
          <label htmlFor={itemId}>{t("editItem")}</label>
          <Select id={itemId} options={options} value={key} onChange={(item) => { setKey(item); setDraft(null); }} />
        </div>
        <div className="grid gap-1.5 text-sm">
          <label htmlFor={amountId}>{t("editValue")}</label>
          <MoneyInput id={amountId} value={draft ?? current.toFixed(2).replace(".", ",")} onValueChange={setDraft} aria-invalid={!valid} />
        </div>
        <p className="text-xs" style={{ color: "var(--cf-text-2)" }}>{t("editNote")}</p>
        <div className="flex flex-wrap justify-end gap-2">
          {changed && <Button type="button" variant="secondary" onClick={() => onSave(key, undefined)}>{t("resetValue")}</Button>}
          <Button type="submit" disabled={!valid}>{t("saveValue")}</Button>
        </div>
      </form>
    </Modal>
  );
}

export default function BudgetProjection({ sources, state, storageKey, hidden }: {
  sources: ProjectionSources; state: "loading" | "ready" | "error"; storageKey: string; hidden: boolean;
}) {
  const t = useTranslations("fluxoCaixa.projection");
  const locale = useLocale();
  const [horizon, setHorizon] = useState<Horizon>("3");
  const [history, setHistory] = useState<"3" | "6">("6");
  const [scenario, setScenario] = useState<Scenario>("base");
  const [rates, setRates] = useState(scenarios);
  const [adjustment, setAdjustment] = useState("0");
  const [overrides, setOverrides] = useState<ProjectionOverrides>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [expanded, setExpanded] = useState<Partial<Record<BudgetGroup, boolean>>>({});
  const controlsId = useId();

  useEffect(() => {
    setOverrides(readOverrides(storageKey));
  }, [storageKey]);

  const projection = useMemo(() => state === "ready" ? buildBudgetProjection({
    ...sources, horizon: Number(horizon) as 3 | 6 | 12, historyMonths: Number(history) as 3 | 6,
    growth: rate(rates[scenario]), adjustment: rate(adjustment), overrides,
  }) : null, [state, sources, horizon, history, rates, scenario, adjustment, overrides]);
  const editedMonth = projection?.future.find((month) => month.month === editing);
  const months = projection ? [...projection.actual, ...projection.future] : [];
  const caption = (month: string) => new Intl.DateTimeFormat(locale, { month: "short", year: "2-digit", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));
  const money = (value: number) => <Sensitive hidden={hidden}>{formatMoney(value, locale)}</Sensitive>;
  const metricColor = (value: number) => hidden ? undefined : value < 0 ? "var(--neg)" : "var(--pos)";
  const fieldLabel = "text-xs font-semibold text-[var(--cf-text-2)]";
  const rowLabel = "sticky left-0 z-10 border-t border-[var(--cf-border)] bg-[var(--cf-card)] px-3 py-2.5 text-left";
  const cell = "min-w-28 whitespace-nowrap border-t border-[var(--cf-border)] px-3 py-2.5 text-right mono";

  function saveOverride(item: string, amount: number | undefined) {
    if (!editing) return;
    const month = { ...overrides[editing] };
    if (amount === undefined) delete month[item];
    else month[item] = amount;
    const next = { ...overrides, [editing]: month };
    if (Object.keys(month).length === 0) delete next[editing];
    setOverrides(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* mantém a simulação em memória */ }
    setEditing(null);
  }

  function numericRow(label: ReactNode, value: (month: ProjectionMonth) => number | undefined, color = false, emphasis = false) {
    return <tr className={emphasis ? "font-bold" : undefined}>
      <th scope="row" className={`${rowLabel} ${emphasis ? "font-bold" : "font-medium"}`}>{label}</th>
      {months.map((month, index) => {
        const amount = value(month);
        return <td key={month.month} className={cell} style={{
          color: amount !== undefined && color ? metricColor(amount) : undefined,
          background: index < 4 ? "var(--cf-input)" : undefined,
        }}>{amount === undefined ? "—" : money(amount)}</td>;
      })}
    </tr>;
  }

  return (
    <section className="cf-card p-3 sm:p-5" aria-labelledby={`${controlsId}-heading`}>
      <h2 id={`${controlsId}-heading`} className="flex items-center gap-2.5 font-heading text-lg font-bold" style={{ color: "var(--cf-text)" }}>
        <CalendarRange size={19} aria-hidden="true" style={{ color: "var(--brand)" }} />
        {t("title")}
      </h2>
      <div className="mt-4 space-y-4">
        {state !== "ready" && <p role="status" className="text-sm" style={{ color: "var(--cf-text-2)" }}>{t(state)}</p>}
        {projection && <>
          <p className="text-sm" style={{ color: "var(--cf-text-2)" }}>{t("subtitle", { month: caption(sources.today.slice(0, 7)) })}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 xl:grid-cols-5">
            <div className="grid gap-1.5">
              <label className={fieldLabel} htmlFor={`${controlsId}-horizon`}>{t("horizon")}</label>
              <Select id={`${controlsId}-horizon`} value={horizon} onChange={setHorizon} options={(["3", "6", "12"] as const).map((value) => ({ value, label: t("months", { count: Number(value) }) }))} />
            </div>
            <div className="grid gap-1.5">
              <label className={fieldLabel} htmlFor={`${controlsId}-scenario`}>{t("scenario")}</label>
              <Select id={`${controlsId}-scenario`} value={scenario} onChange={setScenario} options={(Object.keys(scenarios) as Scenario[]).map((value) => ({ value, label: t(value) }))} />
            </div>
            <div className="grid gap-1.5">
              <label className={fieldLabel} htmlFor={`${controlsId}-history`}>{t("incomeHistory")}</label>
              <Select id={`${controlsId}-history`} value={history} onChange={setHistory} options={(["3", "6"] as const).map((value) => ({ value, label: t("months", { count: Number(value) }) }))} />
            </div>
            <div className="grid gap-1.5">
              <label className={fieldLabel} htmlFor={`${controlsId}-growth`}>{t("growth")}</label>
              <Input id={`${controlsId}-growth`} type="number" min={-100} max={100} step="0.01" value={rates[scenario]}
                onChange={(event) => setRates({ ...rates, [scenario]: event.target.value })} onBlur={() => setRates({ ...rates, [scenario]: String(rate(rates[scenario])) })} />
            </div>
            <div className="grid gap-1.5">
              <label className={fieldLabel} htmlFor={`${controlsId}-adjustment`}>{t("adjustment")}</label>
              <Input id={`${controlsId}-adjustment`} type="number" min={-100} max={100} step="0.01" value={adjustment}
                onChange={(event) => setAdjustment(event.target.value)} onBlur={() => setAdjustment(String(rate(adjustment)))} />
            </div>
          </div>
          <p className="text-xs" style={{ color: "var(--cf-text-2)" }}>
            {projection.observedMonths ? <>{t("baseIncome", { count: projection.observedMonths })} <b>{money(projection.incomeBase)}</b></> : t("noIncomeHistory")}
          </p>
          <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {([
              [t("budgetProjected"), projection.totals.budget, false],
              [t("incomeProjected"), projection.totals.income, false],
              [t("periodResult"), projection.totals.result, true],
              [t("endingBalance"), projection.totals.balance, true],
            ] as const).map(([label, value, signed]) => (
              <div key={label} className="rounded-xl border border-[var(--cf-border)] p-3" style={{ background: "var(--cf-input)" }}>
                <dt className="text-xs" style={{ color: "var(--cf-text-2)" }}>{label}</dt>
                <dd className="mt-1 break-words font-heading font-bold mono" style={{ color: signed ? metricColor(value) : undefined }}>{money(value)}</dd>
              </div>
            ))}
          </dl>
          <div className="max-w-full overflow-x-auto rounded-xl border border-[var(--cf-border)]" tabIndex={0} role="region" aria-label={t("table")}>
            <table className="w-full text-xs" style={{ color: "var(--cf-text)" }}>
              <thead>
                <tr>
                  <th scope="col" className="sticky left-0 z-10 min-w-40 bg-[var(--cf-card)] p-3 text-left">{t("line")}</th>
                  {months.map((month, index) => {
                    const actual = index < projection.actual.length;
                    return <th key={month.month} scope="col" className="min-w-28 p-2 text-right align-top" style={{ background: actual ? "var(--cf-input)" : "var(--brand-weak)" }}>
                      <span className="flex items-center justify-end gap-1.5">
                        {!actual && !hidden && month.balance < 0 && <span title={t("negativeMonth")}>
                          <AlertTriangle size={13} aria-hidden="true" style={{ color: "var(--neg)" }} />
                          <span className="sr-only">{t("negativeMonth")}</span>
                        </span>}
                        {caption(month.month)}
                      </span>
                      <span className="block pt-0.5 font-normal" style={{ color: actual ? "var(--cf-text-2)" : "var(--brand)" }}>{t(actual ? "actual" : "projected")}</span>
                      {!actual && !hidden && <Button type="button" size="sm" variant="ghost" icon={Pencil} className="mt-1"
                        aria-label={t("editMonth", { month: caption(month.month) })} onClick={() => setEditing(month.month)}>{t("edit")}</Button>}
                    </th>;
                  })}
                </tr>
              </thead>
              <tbody>
                {numericRow(t("income"), (month) => month.income, false, true)}
                {numericRow(<button type="button" onClick={() => setBudgetOpen(!budgetOpen)} aria-expanded={budgetOpen} className="inline-flex cursor-pointer items-center gap-1.5 text-left"><ChevronDown size={13} className={budgetOpen ? "rotate-180" : undefined} aria-hidden="true" />{t("budget")}</button>, (month) => month.budget, false, true)}
                {budgetOpen && budgetGroups.map((group) => {
                  const items = new Map(projection.future.flatMap((month) => month.items.filter((item) => item.group === group).map((item) => [item.key, item.baseline ? t("baselineItem") : item.label] as const)));
                  return <Fragment key={group}>
                    {numericRow(items.size ? <button type="button" onClick={() => setExpanded({ ...expanded, [group]: !expanded[group] })}
                      aria-expanded={!!expanded[group]} className="inline-flex cursor-pointer items-center gap-1.5 pl-3 text-left"><ChevronDown size={12} className={expanded[group] ? "rotate-180" : undefined} aria-hidden="true" />{t(group)}</button>
                      : <span className="pl-3">{t(group)}</span>, (month) => month.groups[group])}
                    {expanded[group] && [...items].map(([key, label]) => <Fragment key={key}>
                      {numericRow(<span className="pl-6">{label || t(group)}</span>, (month) => month.items.find((item) => item.key === key)?.amount)}
                    </Fragment>)}
                  </Fragment>;
                })}
                {numericRow(t("result"), (month) => month.result, true, true)}
                {numericRow(t("balance"), (month) => month.balance, true, true)}
              </tbody>
            </table>
          </div>
          {!hidden && projection.firstNegative && <p role="status" className="flex items-center gap-2 rounded-lg border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-3 text-sm text-[var(--status-danger-text)]">
            <AlertTriangle size={17} className="shrink-0" aria-hidden="true" />{t("negative", { month: caption(projection.firstNegative) })}
          </p>}
          <p className="text-xs leading-relaxed" style={{ color: "var(--cf-text-2)" }}>{t("notes")}</p>
          {editedMonth && !hidden && <MonthEditor key={editedMonth.month} month={editedMonth} caption={caption(editedMonth.month)} overrides={overrides} onSave={saveOverride} onClose={() => setEditing(null)} />}
        </>}
      </div>
    </section>
  );
}
