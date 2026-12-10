"use client";

// app/configuracoes/page.tsx
export const dynamic = "force-dynamic";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { User as UserIcon, Palette, MessageSquarePlus, Inbox, BarChart3, MessageCircle, Plug, Building2 } from "lucide-react";
import Navbar from "@/app/components/Navbar";
import { PageLoader } from "@/app/components/ui";
import { useToast } from "@/app/components/useToast";
import { ToastContainer } from "@/app/components/ToastContainer";
import { useAccountScope } from "@/app/hooks/useAccountScope";
import { isSupremeAdminEmail } from "@/lib/compAccounts";
import { isProAccess } from "@/lib/billing";
import { useSubscription } from "@/app/hooks/useSubscription";
import PerfilTab from "./PerfilTab";
import AparenciaTab from "./AparenciaTab";
import FeedbackTab from "./FeedbackTab";
import FeedbackAdminTab from "./FeedbackAdminTab";
import AnalyticsAdminTab from "./AnalyticsAdminTab";
import WhatsAppTab from "./WhatsAppTab";
import IntegracoesTab from "./IntegracoesTab";
import EmpresasTab from "./EmpresasTab";
import AdminConectarCliente from "./AdminConectarCliente";

interface AuthUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
}

type TabId = "perfil" | "aparencia" | "whatsapp" | "integracoes" | "empresas" | "feedback" | "feedbackAdmin" | "analytics";

const BASE_TABS: { id: TabId; icon: React.ElementType }[] = [
  { id: "perfil", icon: UserIcon },
  { id: "aparencia", icon: Palette },
  { id: "whatsapp", icon: MessageCircle },
  { id: "feedback", icon: MessageSquarePlus },
];

// Integrações: só o dono da conta (membros nunca veem). Quem não é Pro vê o aviso de plano no cartão do banco.
const INTEGRACOES_TAB: { id: TabId; icon: React.ElementType } = { id: "integracoes", icon: Plug };

// Empresas (grupo econômico): só o titular da conta — membros convidados nunca veem.
const EMPRESAS_TAB: { id: TabId; icon: React.ElementType } = { id: "empresas", icon: Building2 };

const ADMIN_TABS: { id: TabId; icon: React.ElementType }[] = [
  { id: "feedbackAdmin", icon: Inbox },
  { id: "analytics", icon: BarChart3 },
];

export default function ConfiguracoesPage() {
  const tc = useTranslations("configuracoes");
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<TabId>("perfil");

  const scope = useAccountScope();
  const { toasts, show: showToast, remove: removeToast } = useToast();

  const isAdmin = isSupremeAdminEmail(user?.email, user?.emailVerified);
  const sub = useSubscription();
  const isPro = isProAccess(sub);
  // Só aparece depois que o escopo carregou e confirmou que é o dono.
  const showIntegracoes = !scope.loading && scope.isOwner && !!scope.ownerUid && !sub.loading;
  const tabs = useMemo(() => {
    const base = showIntegracoes ? [...BASE_TABS, INTEGRACOES_TAB, EMPRESAS_TAB] : BASE_TABS;
    return isAdmin ? [...base, ...ADMIN_TABS] : base;
  }, [isAdmin, showIntegracoes]);

  // Retorno do OAuth (?integration=...): abre a aba Integrações uma única vez, quando ela
  // estiver disponível. Os parâmetros da URL e o toast ficam com IntegracoesTab (hook no mount).
  const [returnHandled, setReturnHandled] = useState(false);
  useEffect(() => {
    if (returnHandled || !showIntegracoes) return;
    setReturnHandled(true);
    const params = new URLSearchParams(window.location.search);
    if (params.has("integration")) setTab("integracoes");
    else if (params.get("tab") === "empresas") setTab("empresas");
  }, [returnHandled, showIntegracoes]);

  // Aba some (ex.: escopo mudou): volta para o Perfil.
  useEffect(() => {
    if ((tab === "integracoes" || tab === "empresas") && !showIntegracoes) setTab("perfil");
  }, [tab, showIntegracoes]);

  const activePath = "/configuracoes";

  useEffect(() => {
    let unsub: (() => void) | undefined;
    (async () => {
      const { getFirebase } = await import("@/lib/firebase");
      const { onAuthStateChanged } = await import("firebase/auth");
      const { auth } = await getFirebase();
      unsub = onAuthStateChanged(auth, (u) => {
        if (!u) {
          window.location.href = "/login";
          return;
        }
        setUser({ uid: u.uid, email: u.email, emailVerified: u.emailVerified, displayName: u.displayName });
        setLoading(false);
      });
    })();
    return () => unsub?.();
  }, []);

  async function handleLogout() {
    const { getFirebase } = await import("@/lib/firebase");
    const { signOut } = await import("firebase/auth");
    const { auth } = await getFirebase();
    await signOut(auth);
    window.location.href = "/login";
  }

  if (loading || !user) return <PageLoader label={null} />;

  return (
    <div className="flex flex-col min-h-screen" style={{ background: "var(--db-bg)" }}>
      <Navbar
        user={{ displayName: user.displayName, email: user.email, uid: user.uid }}
        activePath={activePath}
        onLogout={handleLogout}
        hidePeriod
      />

      <main className="flex-1 p-4 md:p-6 lg:p-8 pb-20 lg:pb-8">
        <div className="max-w-3xl mx-auto space-y-5">
          <div>
            <h1 className="text-xl md:text-2xl font-extrabold" style={{ color: "var(--db-text)" }}>
              {tc("title")}
            </h1>
            <p className="text-sm mt-1" style={{ color: "var(--db-text-2)" }}>
              {tc("subtitle")}
            </p>
          </div>

          {/* ── Abas ── */}
          <div
            className="flex gap-1 overflow-x-auto rounded-xl p-1"
            style={{ background: "var(--cf-input)", border: "1.5px solid var(--cf-border)" }}
            role="tablist"
          >
            {tabs.map((tb) => {
              const active = tab === tb.id;
              return (
                <button
                  key={tb.id}
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(tb.id)}
                  className="flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-semibold whitespace-nowrap transition-all cursor-pointer"
                  style={{
                    background: active ? "var(--cf-card)" : "transparent",
                    color: active ? "var(--brand-500)" : "var(--cf-text-2)",
                    boxShadow: active ? "0 1px 4px rgba(0,0,0,0.08)" : "none",
                  }}
                >
                  <tb.icon size={15} />
                  {tc(`tabs.${tb.id}`)}
                </button>
              );
            })}
          </div>

          {tab === "perfil" && (
            <PerfilTab user={user} scope={scope} showToast={showToast} onUserChange={(updated) => {
              setUser((current) => current?.uid === updated.uid ? { ...current, displayName: updated.displayName } : current);
            }} />
          )}
          {tab === "aparencia" && <AparenciaTab showToast={showToast} />}
          {tab === "whatsapp" && <WhatsAppTab showToast={showToast} defaultName={user.displayName ?? ""} />}
          {tab === "integracoes" && showIntegracoes && (
            <IntegracoesTab ownerUid={scope.ownerUid} isPro={isPro} isAdmin={isAdmin}
              showToast={showToast}
              adminSlot={isAdmin ? <AdminConectarCliente showToast={showToast} /> : undefined}
            />
          )}
          {tab === "empresas" && showIntegracoes && (
            <EmpresasTab
              uid={scope.uid}
              currentCompanyId={scope.companyId ?? null}
              showToast={showToast}
              justCreated={typeof window !== "undefined" && new URLSearchParams(window.location.search).has("novas")}
            />
          )}
          {tab === "feedback" && <FeedbackTab showToast={showToast} />}
          {tab === "feedbackAdmin" && isAdmin && <FeedbackAdminTab showToast={showToast} />}
          {tab === "analytics" && isAdmin && <AnalyticsAdminTab />}
        </div>
      </main>

      <ToastContainer toasts={toasts} onRemove={removeToast} />
    </div>
  );
}
