"use client";

import { useCallback, useEffect, useState } from "react";
import type { GroupOverview } from "@/lib/groups";

// Visão do grupo econômico (principal + empresas, cada uma com a sua assinatura),
// vinda de GET /api/groups. Cache de módulo: o seletor da Navbar e a aba
// "Empresas" compartilham a mesma resposta e se atualizam juntos após um refresh().
// Só o login titular consegue ler (membros recebem 403 → overview null).

interface Cache {
  uid: string;
  overview: GroupOverview | null;
  error: boolean;
  inflight: Promise<void> | null;
}

let cache: Cache | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

async function load(uid: string): Promise<void> {
  if (cache?.uid === uid && cache.inflight) return cache.inflight;
  const entry: Cache = { uid, overview: cache?.uid === uid ? cache.overview : null, error: false, inflight: null };
  cache = entry;
  entry.inflight = (async () => {
    try {
      const { authedFetch } = await import("@/lib/authedFetch");
      const res = await authedFetch("/api/groups");
      if (res.ok) {
        entry.overview = (await res.json()) as GroupOverview;
      } else {
        entry.overview = null;
        entry.error = res.status !== 403; // 403 = não é titular: normal, sem erro
      }
    } catch {
      entry.error = true;
    } finally {
      entry.inflight = null;
      notify();
    }
  })();
  return entry.inflight;
}

export function useGroup(uid: string, enabled: boolean) {
  const [, force] = useState(0);

  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);

  useEffect(() => {
    if (!enabled || !uid) return;
    if (!cache || cache.uid !== uid) void load(uid);
  }, [uid, enabled]);

  const refresh = useCallback(async () => {
    if (uid) await load(uid);
  }, [uid]);

  const mine = enabled && cache?.uid === uid ? cache : null;
  return {
    overview: mine?.overview ?? null,
    loading: enabled && !!uid && (!mine || !!mine.inflight) && !mine?.overview && !mine?.error,
    error: !!mine?.error,
    refresh,
  };
}
