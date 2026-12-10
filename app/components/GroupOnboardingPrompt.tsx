"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Building2 } from "lucide-react";
import { Button, Modal } from "@/app/components/ui";
import AddCompaniesForm from "./AddCompaniesForm";
import { useAccountScope } from "@/app/hooks/useAccountScope";
import { useGroup } from "@/app/hooks/useGroup";

// "Você quer adicionar outras empresas?" — perguntado UMA vez ao titular da conta
// principal quando ele já pode usar o app (assinatura ativa). A resposta fica em
// users/{uid}/profile/groupPrompt, então não volta a aparecer em outro aparelho.
//   • "Adicionar empresas" → formulário de CNPJs; ao terminar vai pra Configurações > Empresas
//     (onde cada empresa contrata a própria assinatura).
//   • "Agora não" → segue no painel da principal; a opção continua em Configurações > Empresas.

interface Props {
  /** A assinatura da principal já libera o app (não interrompe o fluxo do cartão/paywall). */
  ready: boolean;
}

export default function GroupOnboardingPrompt({ ready }: Props) {
  const t = useTranslations("grupos.prompt");
  const scope = useAccountScope();
  const [answered, setAnswered] = useState<boolean | null>(null); // null = ainda lendo
  const [step, setStep] = useState<"ask" | "add">("ask");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Só o titular, na conta principal (nunca dentro de uma empresa do grupo nem como membro).
  const eligible = ready && !scope.loading && scope.isOwner && !scope.companyId && !!scope.uid;
  const { overview, loading: groupLoading } = useGroup(scope.uid, eligible);

  useEffect(() => {
    if (!eligible) return;
    let cancelled = false;
    (async () => {
      try {
        const { getFirebase } = await import("@/lib/firebase");
        const { doc, getDoc } = await import("firebase/firestore");
        const { db } = await getFirebase();
        const snap = await getDoc(doc(db, "users", scope.uid, "profile", "groupPrompt"));
        if (!cancelled) setAnswered(snap.exists());
      } catch {
        // Sem leitura: não incomoda (melhor deixar de perguntar do que perguntar sempre).
        if (!cancelled) setAnswered(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [eligible, scope.uid]);

  async function record(choice: "later" | "add") {
    const { getFirebase } = await import("@/lib/firebase");
    const { doc, setDoc } = await import("firebase/firestore");
    const { db } = await getFirebase();
    await setDoc(doc(db, "users", scope.uid, "profile", "groupPrompt"), {
      choice,
      answeredAt: Date.now(),
    });
  }

  // Quem já tem empresas no grupo não precisa da pergunta.
  const alreadyHasGroup = (overview?.companies.length ?? 0) + (overview?.archived.length ?? 0) > 0;
  const open = eligible && answered === false && !groupLoading && !alreadyHasGroup;
  if (!open) return null;

  async function later() {
    setSaving(true);
    setError(null);
    try {
      await record("later");
      setAnswered(true);
    } catch {
      setError(t("saveError"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open onClose={later} title={t("title")} size="md" closeDisabled={saving}>
      <div className="p-5 space-y-4">
        {step === "ask" ? (
          <>
            <div className="flex items-start gap-3">
              <span
                className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                style={{ background: "var(--brand-weak)", color: "var(--brand)" }}
              >
                <Building2 size={20} />
              </span>
              <p className="text-sm" style={{ color: "var(--text-muted)" }}>
                {t("body")}
              </p>
            </div>
            <p className="text-xs" style={{ color: "var(--text-muted)" }}>
              {t("laterHint")}
            </p>
            {error && (
              <p role="alert" className="text-xs font-semibold" style={{ color: "var(--neg)" }}>
                {error}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onClick={later} loading={saving}>
                {t("later")}
              </Button>
              <Button onClick={() => setStep("add")} disabled={saving}>
                {t("add")}
              </Button>
            </div>
          </>
        ) : (
          <AddCompaniesForm
            onCancel={() => setStep("ask")}
            onCreated={async () => {
              await record("add").catch(() => undefined);
              // Cada empresa precisa da própria assinatura: leva pra tela onde ela é contratada.
              window.location.assign("/configuracoes?tab=empresas&novas=1");
            }}
          />
        )}
      </div>
    </Modal>
  );
}
