"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Search } from "lucide-react";
import { Button, Card, Field, Input, Table } from "@/app/components/ui";
import { authedFetch } from "@/lib/authedFetch";
import { formatDate, formatMoneyFromCents, formatNumber } from "@/lib/format";
import type { StoneReconciliationReport } from "@/lib/stoneReconciliation";

const MAX_VISIBLE_ROWS = 50;
const EVENT_TYPES = ["cancellations", "chargebacks", "financial", "settledTransactions", "settledEvents"] as const;
const API_PATH = "/api/stone/reconciliation";

const ERROR_MESSAGES = {
  invalid_date: "invalidDate",
  invalid_report: "invalidReport",
  not_configured: "notConfigured",
  rate_limited: "rateLimited",
  report_missing: "reportMissing",
  stone_auth: "stoneAuth",
  stone_unavailable: "loadError",
} as const;

type Issue = (typeof ERROR_MESSAGES)[keyof typeof ERROR_MESSAGES];

export default function StoneReconciliationCard() {
  const t = useTranslations("configuracoes.integracoes.stoneReconciliation");
  const locale = useLocale();
  const [latestDate, setLatestDate] = useState("");
  const [date, setDate] = useState("");
  const [report, setReport] = useState<StoneReconciliationReport | null>(null);
  const [issue, setIssue] = useState<Issue | null>(null);
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async (referenceDate?: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const query = referenceDate ? `?${new URLSearchParams({ date: referenceDate })}` : "";

    try {
      const response = await authedFetch(API_PATH + query, { cache: "no-store", signal });
      if (signal.aborted) return;

      if (response.status === 404 || response.status === 401 || response.status === 403) {
        const body = await response.json().catch(() => null);
        if (signal.aborted) return;
        if (referenceDate && body?.code === "report_missing") {
          setIssue("reportMissing");
          return;
        }
        setLatestDate("");
        setDate("");
        setReport(null);
        setIssue(null);
        return;
      }

      if (!response.ok) {
        const body = await response.json().catch(() => null);
        if (signal.aborted) return;
        const code = body?.code;
        setIssue(typeof code === "string" && Object.hasOwn(ERROR_MESSAGES, code)
          ? ERROR_MESSAGES[code as keyof typeof ERROR_MESSAGES]
          : "loadError");
        return;
      }

      if (referenceDate) {
        const data = await response.json() as StoneReconciliationReport;
        if (!signal.aborted) setReport(data);
      } else {
        const { latestDate: available } = await response.json() as { latestDate: string };
        if (signal.aborted) return;
        setLatestDate(available);
        setDate(available);
      }
    } catch {
      if (!signal.aborted) setIssue("loadError");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  function consultar(referenceDate?: string) {
    setReport(null);
    setIssue(null);
    setLoading(true);
    void load(referenceDate);
  }

  if (!latestDate && !issue && !loading) return null;

  function renderSection(kind: "captures" | "payments", data: StoneReconciliationReport["captures"]) {
    const rows = data.rows.slice(0, MAX_VISIBLE_ROWS);
    return (
      <section className="min-w-0 space-y-3 rounded-xl border border-[var(--border)] p-3 sm:p-4">
        <header className="flex flex-wrap items-baseline justify-between gap-2">
          <h4 className="text-sm font-semibold">{t(kind)}</h4>
          <strong className="text-sm tabular-nums">{formatMoneyFromCents(data.totalCents, locale)}</strong>
        </header>
        <Table
          columns={[
            { key: "id", header: t("id") },
            { key: "amount", header: t("amount"), align: "right" },
          ]}
          rows={rows}
          renderCell={(row, key) => key === "id"
            ? <span className="break-all">{row.id}</span>
            : <span className="whitespace-nowrap">{formatMoneyFromCents(row.amountCents, locale)}</span>}
          empty={<p className="text-xs text-[var(--text-subtle)]">{t("empty")}</p>}
        />
        {data.count > rows.length && (
          <p className="text-xs text-[var(--text-subtle)]">
            {t("showing", { shown: rows.length, total: data.count })}
          </p>
        )}
      </section>
    );
  }

  return (
    <Card padding="lg" className="space-y-4" aria-busy={loading}>
      <header>
        <h3 className="text-sm font-bold text-[var(--text)]">{t("name")}</h3>
        <p className="mt-1 text-xs text-[var(--text-muted)]">{t("description")}</p>
      </header>

      {latestDate && issue !== "notConfigured" && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (date && !loading) consultar(date);
          }}
        >
          <Field label={t("date")}>
            <Input
              type="date"
              value={date}
              max={latestDate}
              required
              disabled={loading}
              onChange={(event) => setDate(event.target.value)}
            />
          </Field>
          <Button type="submit" icon={Search} loading={loading} disabled={!date}>
            {t(loading ? "checking" : "query")}
          </Button>
        </form>
      )}

      {!latestDate && loading && <p role="status" className="text-xs text-[var(--text-muted)]">{t("checking")}</p>}
      {issue && (
        <p role="status" className="rounded-xl bg-[var(--warn-weak)] px-3 py-2 text-xs text-[var(--warn)]">
          {t(issue)}
        </p>
      )}
      {!latestDate && issue && issue !== "notConfigured" && (
        <Button type="button" icon={Search} variant="secondary" onClick={() => consultar()}>
          {t("query")}
        </Button>
      )}

      {report && (
        <div className="space-y-3" aria-live="polite">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-muted)]">
            <time dateTime={report.date}>{formatDate(`${report.date}T12:00:00`, locale)}</time>
            <span>{t("layout", { version: report.layout })}</span>
          </p>
          <div className="grid gap-3 lg:grid-cols-2">
            {renderSection("captures", report.captures)}
            {renderSection("payments", report.payments)}
          </div>
          <section className="space-y-2 rounded-xl border border-[var(--border)] p-3 sm:p-4">
            <h4 className="text-sm font-semibold">{t("events")}</h4>
            <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
              {EVENT_TYPES.map((type) => (
                <div key={type}>
                  <dt className="text-xs text-[var(--text-muted)]">{t(type)}</dt>
                  <dd className="mt-0.5 text-sm font-semibold tabular-nums">{formatNumber(report.events[type], locale)}</dd>
                </div>
              ))}
            </dl>
          </section>
        </div>
      )}
    </Card>
  );
}
