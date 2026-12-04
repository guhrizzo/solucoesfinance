"use client";

import { Fragment, useId, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowDown, ArrowUp, CalendarDays, ChevronRight } from "lucide-react";
import { MonthPickerModal } from "@/app/components/MonthPickerModal";
import { Select, Sensitive, type SelectOption } from "@/app/components/ui";
import { categoryLabel } from "@/lib/cashflowCategories";
import {
  calculateDre, dreComparisonDate, dreVariation, filterReportTransactions,
  type DreComparison, type DreData, type ReportPeriod, type ReportTransaction,
} from "@/lib/dreReport";
import { formatMoney } from "@/lib/format";
import { DreSummary } from "./DreSummary";

const rows = [
  { key: "receita", label: "grossRevenue", categories: "receitaCats" },
  { key: "cmv", label: "cmv", categories: "cmvCats", deduction: true },
  { key: "lucroBruto", label: "grossProfit", subtotal: true },
  { key: "despesas", label: "opExpenses", categories: "despesasCats", deduction: true },
  { key: "lair", label: "lair", subtotal: true },
  { key: "impostos", label: "taxes", categories: "impostosCats", deduction: true },
  { key: "lucroLiquido", label: "netProfit", subtotal: true },
] as const;

type DreTableProps = {
  data: DreData;
  transactions: ReportTransaction[];
  period: ReportPeriod;
  date: Date;
  onDateChange: (date: Date) => void;
  searchQuery: string;
  hideValues: boolean;
};

export function DreTable({ data, transactions, period, date, onDateChange, searchQuery, hideValues }: DreTableProps) {
  const t = useTranslations("relatorios.dre");
  const tCat = useTranslations("categories");
  const locale = useLocale();
  const [comparison, setComparison] = useState<DreComparison>("none");
  const [customMonth, setCustomMonth] = useState("");
  const [monthPicker, setMonthPicker] = useState<"main" | "comparison" | null>(null);
  const [mode, setMode] = useState<"percent" | "currency">("percent");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const controlsId = useId();
  const activeComparison = period === "ano" && comparison !== "none" ? "previous" : comparison;
  const previousDate = useMemo(() => dreComparisonDate(date, period, activeComparison, customMonth), [date, period, activeComparison, customMonth]);
  const invalidMonth = activeComparison === "custom" && customMonth !== "" && !previousDate;
  const noCategory = t("noCategory");
  const previous = useMemo(() => previousDate
    ? calculateDre(filterReportTransactions(transactions, previousDate, period, searchQuery), noCategory)
    : null, [transactions, previousDate, period, searchQuery, noCategory]);

  const periodFormat = new Intl.DateTimeFormat(locale, period === "ano" ? { year: "numeric" } : { month: "short", year: "numeric" });
  const previousOptionDate = dreComparisonDate(date, period, "previous");
  const lastYearOptionDate = dreComparisonDate(date, period, "lastYear");
  const selectedCustomDate = customMonth ? new Date(`${customMonth}-01T00:00:00`) : null;
  const comparisonOptions: SelectOption<DreComparison>[] = [{ value: "none", label: t("comparison.none") }];
  if (previousOptionDate) comparisonOptions.push({
    value: "previous",
    label: t(period === "ano" ? "comparison.previousYear" : "comparison.previousMonth", { period: periodFormat.format(previousOptionDate) }),
  });
  if (period === "mes" && lastYearOptionDate) comparisonOptions.push(
    { value: "lastYear", label: t("comparison.sameMonthLastYear", { period: periodFormat.format(lastYearOptionDate) }) },
    { value: "custom", label: selectedCustomDate ? periodFormat.format(selectedCustomDate) : t("comparison.customMonth") },
  );
  const percentFormat = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" });
  const money = (amount: number) => <Sensitive hidden={hideValues}>{formatMoney(amount || 0, locale)}</Sensitive>;
  const amountClass = "whitespace-nowrap px-3 py-3 text-right font-mono tabular-nums sm:px-5";

  function toggleRow(key: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function renderVariation(current: number, base: number) {
    if (hideValues) return <span aria-hidden="true">••••</span>;
    const { amount, ratio } = dreVariation(current, base);
    if (mode === "percent" && ratio === null) return <span title={t("comparison.zeroBase")}><span aria-hidden="true">—</span><span className="sr-only">{t("comparison.zeroBase")}</span></span>;
    const value = mode === "percent" ? percentFormat.format(ratio ?? 0) : `${amount > 0 ? "+" : ""}${formatMoney(amount, locale)}`;
    const Icon = amount > 0 ? ArrowUp : ArrowDown;
    return (
      <span className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-semibold"
        style={{ color: amount > 0 ? "var(--success)" : amount < 0 ? "var(--danger)" : "var(--db-text-3)", background: "var(--db-bg-alt)" }}>
        {amount !== 0 && <Icon size={12} aria-hidden="true" />}
        {value}
      </span>
    );
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-2.5">
        {period === "mes" && (
          <div className="grid gap-1.5">
            <label htmlFor={`${controlsId}-period`} className="text-xs font-semibold" style={{ color: "var(--db-text-2)" }}>{t("comparison.mainMonth")}</label>
            <button id={`${controlsId}-period`} type="button" onClick={() => setMonthPicker("main")} aria-haspopup="dialog"
              className="inline-flex min-h-[42px] cursor-pointer items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-sm"
              style={{ borderColor: "var(--db-border)", background: "var(--db-card-alt)", color: "var(--db-text)" }}>
              {periodFormat.format(date)}
              <CalendarDays size={16} aria-hidden="true" style={{ color: "var(--db-text-3)" }} />
            </button>
          </div>
        )}
        <div className="grid w-full max-w-xs gap-1.5 sm:w-80">
          <label htmlFor={`${controlsId}-comparison`} className="text-xs font-semibold" style={{ color: "var(--db-text-2)" }}>{t("comparison.label")}</label>
          <Select id={`${controlsId}-comparison`} value={activeComparison} options={comparisonOptions}
            invalid={invalidMonth}
            onChange={(value) => {
              if (value === "custom") setMonthPicker("comparison");
              else setComparison(value);
            }} />
        </div>
        {previous && (
          <div role="group" aria-label={t("comparison.variation")} className="flex rounded-lg border p-0.5" style={{ borderColor: "var(--db-border)" }}>
            {(["percent", "currency"] as const).map((option) => (
              <button key={option} type="button" aria-pressed={mode === option} onClick={() => setMode(option)}
                className="cursor-pointer rounded-md px-3 py-2 text-xs font-semibold"
                style={{ background: mode === option ? "var(--primary)" : "transparent", color: mode === option ? "var(--brand-on)" : "var(--db-text-2)" }}>
                {t(`comparison.${option}`)}
              </button>
            ))}
          </div>
        )}
        {invalidMonth && <p role="status" className="w-full text-xs" style={{ color: "var(--danger)" }}>{t("comparison.differentMonth")}</p>}
      </div>
      <MonthPickerModal open={period === "mes" && monthPicker !== null} onClose={() => setMonthPicker(null)}
        value={monthPicker === "comparison" ? selectedCustomDate ?? previousDate ?? previousOptionDate ?? date : date}
        onSelect={(month) => {
          if (monthPicker === "main") onDateChange(month);
          else {
            setCustomMonth(`${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}`);
            setComparison("custom");
          }
        }} />

      <div className="overflow-x-auto rounded-xl border" style={{ borderColor: "var(--db-border)" }}>
        <table aria-label={t("title")} className={`w-full text-sm ${previous ? "min-w-[35rem]" : ""}`} style={{ color: "var(--db-text)" }}>
          <thead className="text-xs uppercase" style={{ background: "var(--db-bg-alt)", color: "var(--db-text-2)" }}>
            <tr>
              <th scope="col" className="px-3 py-3 text-left sm:px-5">{t("comparison.line")}</th>
              <th scope="col" className="whitespace-nowrap px-3 py-3 text-right sm:px-5">{periodFormat.format(date)}</th>
              {previousDate && <th scope="col" className="whitespace-nowrap px-3 py-3 text-right sm:px-5">{periodFormat.format(previousDate)}</th>}
              {previous && <th scope="col" className="px-3 py-3 text-right sm:px-5">{t("comparison.variation")}</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const deduction = "deduction" in row;
              const subtotal = "subtotal" in row;
              const multiplier = deduction ? -1 : 1;
              const current = data[row.key] * multiplier;
              const base = (previous?.[row.key] ?? 0) * multiplier;
              const currentCategories = new Map("categories" in row ? data[row.categories].map(({ name, total }) => [name, total]) : []);
              const previousCategories = new Map("categories" in row ? previous?.[row.categories].map(({ name, total }) => [name, total]) : []);
              const names = [...new Set([...currentCategories.keys(), ...previousCategories.keys()])];
              const open = expanded.has(row.key);
              const label = `${deduction ? "(-) " : ""}${t(row.label)}`;
              const rowBorder = { borderTop: "1px solid var(--db-border)" };

              return (
                <Fragment key={row.key}>
                  <tr style={{ ...rowBorder, background: subtotal ? "var(--db-bg-alt)" : undefined }} className={row.key === "lucroLiquido" ? "font-extrabold" : subtotal ? "font-semibold" : undefined}>
                    <th scope="row" className="px-3 py-3 text-left [font-weight:inherit] sm:px-5">
                      {names.length > 0 ? (
                        <button type="button" aria-expanded={open} onClick={() => toggleRow(row.key)} className="flex cursor-pointer items-center gap-2 text-left">
                          <ChevronRight size={14} aria-hidden="true" className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`} />
                          {label}
                        </button>
                      ) : <span className="pl-[22px]">{label}</span>}
                    </th>
                    <td className={amountClass} style={{ color: !hideValues && current < 0 ? "var(--danger)" : undefined }}>{money(current)}</td>
                    {previous && <td className={amountClass} style={{ color: !hideValues && base < 0 ? "var(--danger)" : undefined }}>{money(base)}</td>}
                    {previous && <td className={amountClass}>{renderVariation(current, base)}</td>}
                  </tr>
                  {open && names.map((name) => {
                    const currentTotal = (currentCategories.get(name) ?? 0) * multiplier;
                    const previousTotal = (previousCategories.get(name) ?? 0) * multiplier;
                    return (
                      <tr key={name} className="text-xs" style={{ background: "var(--db-bg-alt)", color: "var(--db-text-2)" }}>
                        <th scope="row" className="py-2 pl-9 pr-3 text-left font-normal sm:pl-11">{categoryLabel(name, tCat)}</th>
                        <td className={amountClass}>{money(currentTotal)}</td>
                        {previous && <td className={amountClass}>{money(previousTotal)}</td>}
                        {previous && <td className={amountClass}>{renderVariation(currentTotal, previousTotal)}</td>}
                      </tr>
                    );
                  })}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {!hideValues && (
        <div className="mt-4 rounded-xl border px-4 py-3.5" style={{ borderColor: "var(--db-border)" }}>
          <DreSummary {...data} />
          <p className="mt-2 text-xs font-semibold" style={{ color: "var(--db-text-2)" }}>
            {t("margin", { value: new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(data.margemLiquida) })}
          </p>
        </div>
      )}
    </>
  );
}
