"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Building2, Minus, Plus } from "lucide-react";
import { Button } from "@/app/components/ui";
import AddCompaniesForm from "./AddCompaniesForm";

// Primeira etapa do cadastro (antes de escolher o plano e cadastrar o cartão):
// "Quantos CNPJs vão usar a NexusFi?". A conta principal é o 1º CNPJ; se houver
// mais, os outros são cadastrados aqui mesmo (POST /api/groups funciona sem
// assinatura ativa). Cada empresa extra contrata a própria assinatura depois,
// em Configurações > Empresas.
//
// A resposta grava users/{uid}/profile/groupPrompt — o mesmo doc do
// <GroupOnboardingPrompt>, que assim não repete a pergunta depois do pagamento.

const MAX_COMPANIES = 25; // espelha MAX_GROUP_COMPANIES (lib/groups.ts, só servidor)

interface Props {
  uid: string;
  /** Chamado quando a etapa termina (resposta gravada) e o paywall pode mostrar os planos. */
  onDone: () => void;
}

export default function GroupCountStep({ uid, onDone }: Props) {
  const t = useTranslations("grupos.countStep");
  const [count, setCount] = useState(1);
  const [step, setStep] = useState<"count" | "add">("count");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function record(choice: "single" | "add") {
    const { getFirebase } = await import("@/lib/firebase");
    const { doc, setDoc } = await import("firebase/firestore");
    const { db } = await getFirebase();
    await setDoc(doc(db, "users", uid, "profile", "groupPrompt"), {
      choice,
      companyCount: count,
      answeredAt: Date.now(),
      source: "signup",
    });
  }

  async function next() {
    setError(null);
    if (count > 1) return setStep("add");
    setSaving(true);
    try {
      await record("single");
      onDone();
    } catch {
      setError(t("saveError"));
    } finally {
      setSaving(false);
    }
  }

  const clamp = (n: number) => Math.max(1, Math.min(MAX_COMPANIES, Number.isFinite(n) ? Math.round(n) : 1));

  if (step === "add") {
    return (
      <div className="mt-6 space-y-4">
        <div>
          <p className="text-sm font-bold" style={{ color: "var(--db-text)" }}>
            {t("addTitle", { count: count - 1 })}
          </p>
          <p className="mt-1 text-xs" style={{ color: "var(--db-text-3)" }}>
            {t("addSub")}
          </p>
        </div>
        <AddCompaniesForm
          initialRows={count - 1}
          onCancel={() => setStep("count")}
          onCreated={async () => {
            await record("add").catch(() => undefined);
            onDone();
          }}
        />
      </div>
    );
  }

  return (
    <div className="mt-6 space-y-4">
      <div className="flex items-start gap-3">
        <span
          className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
          style={{ background: "rgba(21,101,192,0.12)", color: "var(--brand-500)" }}
        >
          <Building2 size={20} />
        </span>
        <div>
          <p className="text-sm font-bold" style={{ color: "var(--db-text)" }}>
            {t("question")}
          </p>
          <p className="mt-1 text-xs leading-relaxed" style={{ color: "var(--db-text-3)" }}>
            {t("hint")}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <div
          className="inline-flex items-center rounded-xl"
          style={{ background: "var(--db-card-alt)", border: "1px solid var(--db-border)" }}
        >
          <button
            type="button"
            onClick={() => setCount((c) => clamp(c - 1))}
            disabled={count <= 1}
            aria-label={t("less")}
            className="px-3 py-2.5 cursor-pointer disabled:opacity-40"
            style={{ color: "var(--db-text-2)" }}
          >
            <Minus size={16} />
          </button>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_COMPANIES}
            value={count}
            onChange={(e) => setCount(clamp(Number(e.target.value)))}
            aria-label={t("question")}
            className="w-14 bg-transparent text-center text-lg font-extrabold mono outline-none"
            style={{ color: "var(--db-text)" }}
          />
          <button
            type="button"
            onClick={() => setCount((c) => clamp(c + 1))}
            disabled={count >= MAX_COMPANIES}
            aria-label={t("more")}
            className="px-3 py-2.5 cursor-pointer disabled:opacity-40"
            style={{ color: "var(--db-text-2)" }}
          >
            <Plus size={16} />
          </button>
        </div>
        <span className="text-sm" style={{ color: "var(--db-text-3)" }}>
          {count === 1 ? t("onlyThis") : t("mainPlus", { extra: count - 1 })}
        </span>
      </div>

      {count > 1 && (
        <p className="text-xs rounded-lg px-3 py-2" style={{ background: "var(--db-card-alt)", color: "var(--db-text-2)" }}>
          {t("billingNote", { count })}
        </p>
      )}

      {error && (
        <p role="alert" className="text-xs font-semibold" style={{ color: "var(--danger)" }}>
          {error}
        </p>
      )}

      <div className="flex justify-end">
        <Button onClick={next} loading={saving}>
          {t("continue")}
        </Button>
      </div>
    </div>
  );
}
