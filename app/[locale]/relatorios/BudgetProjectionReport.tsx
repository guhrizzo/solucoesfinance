"use client";

import { useEffect, useMemo, useState } from "react";
import BudgetProjection from "@/app/components/BudgetProjection";
import type { ProjectionSources } from "@/lib/budgetProjection";
import { todayISO } from "@/lib/dashboardInsights";

export type ProjectionTransactions = ProjectionSources["txs"];

type ReportsSources = Pick<ProjectionSources, "bills" | "taxes" | "centers" | "expenses">;
type SourceSnapshot = { ownerUid: string; data: ReportsSources | null };

const emptySources: ReportsSources = { bills: [], taxes: [], centers: [], expenses: [] };

export default function BudgetProjectionReport({ ownerUid, viewerUid, transactions, transactionsFailed, hideValues }: {
  ownerUid: string;
  viewerUid: string;
  transactions: ProjectionTransactions;
  transactionsFailed?: boolean;
  hideValues: boolean;
}) {
  const [snapshot, setSnapshot] = useState<SourceSnapshot | null>(null);
  const current = snapshot?.ownerUid === ownerUid ? snapshot : null;
  const state = transactionsFailed || (current && !current.data) ? "error" : current ? "ready" : "loading";
  const today = todayISO();
  const sources = useMemo<ProjectionSources>(() => ({
    ...(current?.data ?? emptySources),
    today,
    txs: transactions,
  }), [current, today, transactions]);

  useEffect(() => {
    let disposed = false;
    let failed = false;
    const unsubscribers: (() => void)[] = [];
    const pending = new Set<keyof ReportsSources>(["bills", "taxes", "centers", "expenses"]);
    const data: ReportsSources = { ...emptySources };

    function receive<K extends keyof ReportsSources>(key: K, rows: ReportsSources[K]) {
      if (disposed || failed) return;
      data[key] = rows;
      pending.delete(key);
      if (pending.size === 0) setSnapshot({ ownerUid, data: { ...data } });
    }

    function handleError() {
      if (disposed || failed) return;
      failed = true;
      setSnapshot({ ownerUid, data: null });
    }

    async function listen() {
      const [{ getFirebase }, { collection, onSnapshot, query, where }] = await Promise.all([
        import("@/lib/firebase"),
        import("firebase/firestore"),
      ]);
      const { db } = await getFirebase();
      if (disposed) return;

      unsubscribers.push(onSnapshot(collection(db, "users", ownerUid, "bills"), (result) => {
        receive("bills", result.docs.map((doc) => {
          const item = doc.data();
          return {
            id: doc.id,
            title: item.title || item.description || "",
            amount: Number(item.amount) || 0,
            amountPaid: Number(item.amountPaid) || 0,
            dueDate: item.dueDate || "",
            status: String(item.status || ""),
            category: item.category,
            recurrence: item.recurrence,
          };
        }));
      }, handleError));

      unsubscribers.push(onSnapshot(collection(db, "users", ownerUid, "taxes"), (result) => {
        receive("taxes", result.docs.map((doc) => {
          const item = doc.data();
          return {
            id: doc.id,
            name: item.name || "",
            type: item.type || "outro",
            amount: Number(item.amount) || 0,
            amountPaid: Number(item.amountPaid) || 0,
            dueDate: item.dueDate || "",
            status: String(item.status || ""),
            frequency: item.frequency,
          };
        }));
      }, handleError));

      unsubscribers.push(onSnapshot(query(collection(db, "costCenters"), where("userId", "==", ownerUid)), (result) => {
        receive("centers", result.docs.map((doc) => {
          const item = doc.data();
          return { id: doc.id, name: item.name, budget: item.budget, budgetsByMonth: item.budgetsByMonth };
        }));
      }, handleError));

      unsubscribers.push(onSnapshot(query(collection(db, "expenses"), where("userId", "==", ownerUid)), (result) => {
        receive("expenses", result.docs.map((doc) => {
          const item = doc.data();
          return {
            id: doc.id,
            center: item.center || "",
            date: item.date || "",
            amount: Number(item.amount) || 0,
            status: String(item.status || ""),
          };
        }));
      }, handleError));
    }

    void listen().catch(handleError);
    return () => {
      disposed = true;
      for (const unsubscribe of unsubscribers) unsubscribe();
    };
  }, [ownerUid]);

  return <BudgetProjection sources={sources} state={state}
    storageKey={`nexusfi:budget-projection:${ownerUid}:${viewerUid}`} hidden={hideValues} />;
}
