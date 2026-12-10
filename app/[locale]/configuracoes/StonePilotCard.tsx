"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Landmark, RefreshCw } from "lucide-react";
import { Button, Card, Pill, Table } from "@/app/components/ui";
import { authedFetch } from "@/lib/authedFetch";
import { formatDateTime, formatMoneyFromCents } from "@/lib/format";
import type { StonePilotData } from "@/lib/stoneBanking";

type StoneIssue = "notConfigured" | "rateLimited" | "loadError";

export default function StonePilotCard({ fallback }: { fallback: ReactNode }) {
  const t = useTranslations("configuracoes.integracoes.stonePilot");
  const locale = useLocale();
  const [snapshot, setSnapshot] = useState<StonePilotData | null>(null);
  const [issue, setIssue] = useState<StoneIssue | null>(null);
  const [loading, setLoading] = useState(true);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async (after?: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const query = after ? "?" + new URLSearchParams({ after }).toString() : "";

    try {
      const response = await authedFetch("/api/stone/pilot" + query, { signal, cache: "no-store" });
      if (signal.aborted) return;

      if (response.status === 404 || response.status === 401 || response.status === 403) {
        setSnapshot(null);
        setIssue(null);
        return;
      }

      if (!response.ok) {
        const body = await response.json().catch(() => null);
        if (signal.aborted) return;
        if (response.status === 503 && body?.code === "not_configured") {
          setSnapshot(null);
          setIssue("notConfigured");
        } else {
          setIssue(response.status === 429 ? "rateLimited" : "loadError");
        }
        return;
      }

      const page = (await response.json()) as StonePilotData;
      if (signal.aborted) return;
      setSnapshot((previous) => {
        if (!after || !previous) return page;

        const entries = new Map(previous.statement.entries.map((entry) => [entry.id, entry]));
        for (const entry of page.statement.entries) entries.set(entry.id, entry);
        return { ...page, statement: { ...page.statement, entries: [...entries.values()] } };
      });
      setIssue(null);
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

  function reload(after?: string) {
    setLoading(true);
    void load(after);
  }

  if (!snapshot && !issue) return fallback;

  const money = (cents: number) => formatMoneyFromCents(cents, locale);
  const balances = snapshot
    ? [
        { label: t("available"), cents: snapshot.balance.availableCents },
        { label: t("blocked"), cents: snapshot.balance.blockedCents },
        { label: t("scheduled"), cents: snapshot.balance.scheduledCents },
      ]
    : [];
  const nextCursor = snapshot?.statement.nextCursor;

  return (
    <Card padding="lg" className="space-y-4 sm:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-[var(--db-text)]">
            <Landmark size={14} aria-hidden="true" /> {t("name")}
          </h3>
          <p className="mt-0.5 text-xs text-[var(--cf-text-3)]">{t("description")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {snapshot?.environment === "sandbox" && <Pill tone="info">{t("sandbox")}</Pill>}
          <Button type="button" size="sm" variant="secondary" icon={RefreshCw} disabled={loading} onClick={() => reload()}>
            {t("refresh")}
          </Button>
        </div>
      </div>

      {loading && <p role="status" className="text-xs text-[var(--cf-text-3)]">{t("loading")}</p>}
      {issue && !loading && (
        <p role="status" className="rounded-lg bg-[var(--warn-weak)] px-3 py-2 text-xs text-[var(--warn)]">
          {t(issue)}
        </p>
      )}

      {snapshot && (
        <>
          <dl className="grid gap-3 rounded-xl bg-[var(--sunken)] p-4 sm:grid-cols-3">
            {balances.map(({ label, cents }) => (
              <div key={label}>
                <dt className="text-xs text-[var(--cf-text-3)]">{label}</dt>
                <dd className="mt-1 text-sm font-semibold tabular-nums text-[var(--db-text)]">{money(cents)}</dd>
              </div>
            ))}
          </dl>

          <h4 className="text-sm font-semibold text-[var(--db-text)]">{t("statement")}</h4>
          <Table
            columns={[
              { key: "date", header: t("date") },
              { key: "movement", header: t("movement") },
              { key: "amount", header: t("amount"), align: "right" },
              { key: "balance", header: t("balanceAfter"), align: "right" },
            ]}
            rows={snapshot.statement.entries}
            rowKey={(entry) => entry.id}
            renderCell={(entry, key) => {
              switch (key) {
                case "date": return <time dateTime={entry.occurredAt} className="whitespace-nowrap">{formatDateTime(entry.occurredAt, locale)}</time>;
                case "movement": {
                  const typeKey = `transactionTypes.${entry.type}`;
                  return entry.description || (t.has(typeKey) ? t(typeKey) : t("movement"));
                }
                case "amount": return money(entry.amountCents);
                default: return money(entry.balanceAfterCents);
              }
            }}
            empty={<p className="text-xs text-[var(--cf-text-3)]">{t("empty")}</p>}
          />
          {nextCursor && (
            <Button type="button" size="sm" variant="secondary" disabled={loading} onClick={() => reload(nextCursor)}>
              {t("more")}
            </Button>
          )}
        </>
      )}
    </Card>
  );
}
