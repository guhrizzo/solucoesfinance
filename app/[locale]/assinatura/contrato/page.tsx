"use client";

export const dynamic = "force-dynamic";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useRouter } from "@/i18n/navigation";
import { Loader2, ShieldCheck, FileText, ArrowRight, ArrowLeft } from "lucide-react";
import { useAuth } from "@/app/hooks/useAuth";
import { useSubscription } from "@/app/hooks/useSubscription";
import { PageLoader, Select } from "@/app/components/ui";
import SecurePaymentSeal from "@/app/components/SecurePaymentSeal";
import { getPlan, formatBRLFromCents, TRIAL_DAYS } from "@/lib/billingPlans";
import { isPlanId, startCheckout, type CheckoutMethod } from "@/lib/startCheckout";
import {
  TAX_REGIMES,
  REGIME_LABEL,
  EMAIL_RE,
  isValidCnpj,
  isValidCpf,
  maskCnpj,
  maskCpf,
  maskCep,
  maskPhone,
  isValidPhone,
  isUf,
  formatEnderecoLinha,
  CONTRACT_LIMITS,
  type ContractEnderecoDetalhado,
  type TaxRegime,
} from "@/lib/contract";
import { UFS } from "@/lib/compras/types";
import { renderContractText, nexusfiEnderecoLinha, NEXUSFI_PARTY } from "@/lib/contractText";

interface Company {
  razaoSocial: string;
  cnpj: string;
  endereco: string;
  telefone: string;
}

const EMPTY: Company = { razaoSocial: "", cnpj: "", endereco: "", telefone: "" };

const EMPTY_ADDR: ContractEnderecoDetalhado = {
  cep: "",
  logradouro: "",
  numero: "",
  complemento: "",
  bairro: "",
  cidade: "",
  uf: "",
};

type CepLookup = "idle" | "loading" | "found" | "notFound" | "error";

export default function ContratoPage() {
  return (
    <Suspense fallback={<PageLoader />}>
      <Contrato />
    </Suspense>
  );
}

function Contrato() {
  const t = useTranslations("assinatura.contrato");
  const router = useRouter();
  const params = useSearchParams();
  const { user, loading: authLoading } = useAuth();
  const sub = useSubscription();

  const plano = params.get("plano");
  const plan = plano && isPlanId(plano) ? getPlan(plano)! : null;
  // Caminho do teste grátis com cartão (CTA do Midas). Só vale se a conta é
  // elegível — o servidor confere de novo no contrato e no checkout.
  const trialRequested = params.get("trial") === "cartao";
  const trialMode = trialRequested && sub.cardTrialEligible;

  // ── Formulário ──
  const [razaoSocial, setRazaoSocial] = useState("");
  const [cnpj, setCnpj] = useState("");
  const [regime, setRegime] = useState<TaxRegime | "">("");
  const [addr, setAddr] = useState<ContractEnderecoDetalhado>(EMPTY_ADDR);
  const [telefone, setTelefone] = useState("");
  const [cepLookup, setCepLookup] = useState<CepLookup>("idle");
  const [nome, setNome] = useState("");
  const [cpf, setCpf] = useState("");
  const [email, setEmail] = useState("");
  const [aceito, setAceito] = useState(false);
  const [method, setMethod] = useState<CheckoutMethod>("card");

  const [prefillDone, setPrefillDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const redirected = useRef(false);
  const lastCepLookup = useRef("");

  const setAddrField = (k: keyof ContractEnderecoDetalhado, v: string) =>
    setAddr((a) => ({ ...a, [k]: v }));

  // Plano inválido → volta pra assinatura.
  useEffect(() => {
    if (redirected.current) return;
    if (!plano || !isPlanId(plano)) {
      redirected.current = true;
      console.warn("[contrato] redirecionando → /assinatura: plano ausente ou inválido:", plano);
      router.replace("/assinatura");
    }
  }, [plano, router]);

  // Só o dono, e só se ainda não está ativo.
  useEffect(() => {
    if (authLoading || sub.loading) return;
    if (redirected.current) return;
    if (!sub.isOwner) {
      redirected.current = true;
      console.warn("[contrato] redirecionando → /assinatura: conta não é titular (membro de equipe)");
      router.replace("/assinatura");
      return;
    }
    if (sub.comped) {
      redirected.current = true;
      console.warn("[contrato] redirecionando → /assinatura: conta cortesia (não contrata)");
      router.replace("/assinatura");
      return;
    }
    if (sub.status === "active") {
      redirected.current = true;
      console.warn("[contrato] redirecionando → /dashboard: assinatura já ativa");
      router.replace("/dashboard");
    }
  }, [authLoading, sub.loading, sub.isOwner, sub.comped, sub.status, router]);

  // Prefill: profile/company + dados do login.
  useEffect(() => {
    if (prefillDone || authLoading || sub.loading || !user) return;
    let cancelled = false;
    (async () => {
      let company: Company = EMPTY;
      let lastAddr: ContractEnderecoDetalhado | null = null;
      let lastPhone = "";
      try {
        const { getFirebase } = await import("@/lib/firebase");
        const { doc, getDoc } = await import("firebase/firestore");
        const { db } = await getFirebase();
        // O dono lê o próprio ninho; ownerUid == uid aqui (guarda acima).
        const snap = await getDoc(doc(db, "users", user.uid, "profile", "company"));
        if (snap.exists()) {
          const d = snap.data();
          company = {
            razaoSocial: d.razaoSocial ?? d.nomeFantasia ?? "",
            cnpj: d.cnpj ?? "",
            endereco: d.endereco ?? "",
            telefone: d.telefone ?? d.whatsapp ?? "",
          };
        }
      } catch {
        /* prefill é best-effort */
      }
      // Contrato anterior com endereço estruturado (ex.: nova tentativa após
      // falha no pagamento) — reaproveita endereço e telefone.
      try {
        const { getFirebase } = await import("@/lib/firebase");
        const { collection, getDocs, orderBy, query, limit } = await import("firebase/firestore");
        const { db } = await getFirebase();
        const snaps = await getDocs(
          query(collection(db, "users", user.uid, "contracts"), orderBy("createdAt", "desc"), limit(5))
        );
        for (const s of snaps.docs) {
          const c = s.data()?.contratante;
          if (c?.enderecoDetalhado) {
            lastAddr = { ...EMPTY_ADDR, ...c.enderecoDetalhado };
            lastPhone = c.telefone ?? "";
            break;
          }
        }
      } catch {
        /* prefill é best-effort */
      }
      if (cancelled) return;
      setRazaoSocial((v) => v || company.razaoSocial);
      // Configurações aceita CPF ou CNPJ; o contrato só pré-preenche CNPJ.
      setCnpj((v) => v || (company.cnpj.replace(/\D/g, "").length === 14 ? maskCnpj(company.cnpj) : ""));
      if (lastAddr) {
        lastCepLookup.current = lastAddr.cep.replace(/\D/g, "");
        setAddr((a) => (a.cep ? a : lastAddr!));
      } else {
        // Endereço da empresa é texto livre: só dá pra aproveitar o CEP (a busca
        // automática completa rua/bairro/cidade/UF).
        const cepMatch = company.endereco.match(/\b(\d{5})-?(\d{3})\b/);
        if (cepMatch) setAddr((a) => (a.cep ? a : { ...a, cep: maskCep(cepMatch[1] + cepMatch[2]) }));
      }
      setTelefone((v) => v || maskPhone(lastPhone || company.telefone));
      setNome((v) => v || user.displayName || "");
      setEmail((v) => v || user.email || "");
      setPrefillDone(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [prefillDone, authLoading, sub.loading, user]);

  // CEP completo → busca rua/bairro/cidade/UF no ViaCEP. Se falhar, a pessoa
  // digita à mão (os campos continuam editáveis).
  const cepDigits = addr.cep.replace(/\D/g, "");
  useEffect(() => {
    if (cepDigits.length !== 8) {
      setCepLookup("idle");
      lastCepLookup.current = "";
      return;
    }
    if (lastCepLookup.current === cepDigits) return;
    lastCepLookup.current = cepDigits;
    const ctrl = new AbortController();
    setCepLookup("loading");
    (async () => {
      try {
        const res = await fetch(`https://viacep.com.br/ws/${cepDigits}/json/`, { signal: ctrl.signal });
        const d = await res.json();
        if (!res.ok || d?.erro) {
          setCepLookup("notFound");
          return;
        }
        setAddr((a) => ({
          ...a,
          logradouro: d.logradouro || a.logradouro,
          bairro: d.bairro || a.bairro,
          cidade: d.localidade || a.cidade,
          uf: d.uf || a.uf,
        }));
        setCepLookup("found");
      } catch {
        if (!ctrl.signal.aborted) setCepLookup("error");
      }
    })();
    return () => ctrl.abort();
  }, [cepDigits]);

  const addrValido =
    cepDigits.length === 8 &&
    addr.logradouro.trim().length > 1 &&
    !!addr.numero.trim() &&
    addr.bairro.trim().length > 1 &&
    addr.cidade.trim().length > 1 &&
    isUf(addr.uf);
  const endereco = addrValido ? formatEnderecoLinha(addr) : "";

  const rendered = useMemo(() => {
    if (!plan) return null;
    return renderContractText({
      contratante: {
        razaoSocial: razaoSocial.trim() || "[RAZÃO SOCIAL DA CONTRATANTE]",
        cnpj: cnpj.trim() || "[CNPJ]",
        regimeTributario: (regime || "simples_nacional") as TaxRegime,
        endereco: endereco.trim() || "[ENDEREÇO DA CONTRATANTE]",
      },
      signatario: {
        nome: nome.trim() || "[RESPONSÁVEL]",
        cpf: cpf.trim() || "[CPF]",
        email: email.trim() || "[E-MAIL]",
      },
      planId: plan.id,
      planLabel: plan.label,
      priceCents: plan.priceCents,
      trialDays: trialMode ? TRIAL_DAYS : null,
    });
  }, [plan, razaoSocial, cnpj, regime, endereco, nome, cpf, email, trialMode]);

  const formValido =
    !!plan &&
    razaoSocial.trim().length > 1 &&
    isValidCnpj(cnpj) &&
    !!regime &&
    addrValido &&
    isValidPhone(telefone) &&
    nome.trim().length > 2 &&
    isValidCpf(cpf) &&
    EMAIL_RE.test(email.trim().toLowerCase()) &&
    aceito;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!formValido || !plan || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const { authedFetch } = await import("@/lib/authedFetch");
      const res = await authedFetch("/api/billing/contract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          planId: plan.id,
          razaoSocial: razaoSocial.trim(),
          cnpj,
          regimeTributario: regime,
          enderecoDetalhado: addr,
          telefone,
          nome: nome.trim(),
          cpf,
          email: email.trim().toLowerCase(),
          ...(trialMode ? { trial: true } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.contractId) {
        throw new Error(data?.error || t("registerFailed"));
      }
      // Aceito → segue direto pro pagamento seguro (no teste: cadastro do cartão no Asaas).
      await startCheckout(plan.id, data.contractId, trialMode ? "card" : method, trialMode);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("processError"));
      setSubmitting(false);
    }
  }

  if (authLoading || sub.loading || !plan) return <PageLoader />;

  const labelCls = "block text-xs font-semibold mb-1.5";
  const labelStyle = { color: "var(--db-text-2)" } as const;
  const fieldStyle = {
    background: "var(--db-card-alt)",
    border: "1px solid var(--db-border)",
    color: "var(--db-text)",
  } as const;
  const fieldCls = "w-full rounded-xl px-3.5 py-2.5 text-sm outline-none";

  return (
    <div className="min-h-screen px-5 py-10" style={{ background: "var(--db-bg)" }}>
      <div className="mx-auto w-full max-w-5xl">
        <button
          onClick={() => router.push(trialMode ? "/assinatura?trial=cartao" : "/assinatura")}
          className="inline-flex items-center gap-1.5 text-xs font-semibold mb-5 cursor-pointer"
          style={{ color: "var(--db-text-3)" }}
        >
          <ArrowLeft size={13} /> {t("back")}
        </button>

        <div className="flex items-center gap-2 mb-1">
          <FileText size={17} style={{ color: "var(--brand-500)" }} />
          <h1 className="text-xl font-bold" style={{ color: "var(--db-text)" }}>
            {t("title")}
          </h1>
        </div>
        <p className="text-sm mb-6" style={{ color: "var(--db-text-3)" }}>
          {t.rich(trialMode ? "introTrial" : "intro", {
            plan: plan.label,
            price: formatBRLFromCents(plan.priceCents),
            days: TRIAL_DAYS,
            b: (c) => <strong>{c}</strong>,
          })}
        </p>
        {trialRequested && !trialMode && (
          <p
            className="text-xs mb-5 rounded-lg px-3 py-2"
            style={{ background: "var(--db-sub)", color: "var(--db-text-2)" }}
          >
            {t("trialNotEligible")}
          </p>
        )}

        <div className="grid lg:grid-cols-2 gap-5">
          {/* ── Formulário ── */}
          <form onSubmit={handleSubmit}>
            <div
              className="rounded-2xl p-6 space-y-4"
              style={{
                background: "var(--db-card)",
                border: "1px solid var(--db-border)",
                boxShadow: "var(--db-shadow-lg)",
              }}
            >
              <h2 className="text-sm font-bold" style={{ color: "var(--db-text)" }}>
                {t("contractingParty")}
              </h2>

              <div>
                <label className={labelCls} style={labelStyle}>{t("legalName")}</label>
                <input
                  className={fieldCls}
                  style={fieldStyle}
                  value={razaoSocial}
                  onChange={(e) => setRazaoSocial(e.target.value)}
                  placeholder={t("legalNamePlaceholder")}
                  maxLength={160}
                />
              </div>

              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label className={labelCls} style={labelStyle}>{t("cnpj")}</label>
                  <input
                    className={`${fieldCls} mono`}
                    style={{
                      ...fieldStyle,
                      borderColor: cnpj && !isValidCnpj(cnpj) ? "var(--danger)" : "var(--db-border)",
                    }}
                    value={cnpj}
                    onChange={(e) => setCnpj(maskCnpj(e.target.value))}
                    placeholder="00.000.000/0000-00"
                    inputMode="numeric"
                  />
                </div>
                <div>
                  <label className={labelCls} style={labelStyle}>{t("taxRegime")}</label>
                  <Select<TaxRegime>
                    value={regime}
                    onChange={setRegime}
                    placeholder={t("selectPlaceholder")}
                    aria-label={t("taxRegime")}
                    options={TAX_REGIMES.map((r) => ({ value: r, label: REGIME_LABEL[r] }))}
                  />
                </div>
              </div>

              <div className="pt-1">
                <h3 className="text-xs font-bold" style={{ color: "var(--db-text)" }}>
                  {t("companyAddress")}
                </h3>
                <p className="text-[11px] mt-0.5" style={{ color: "var(--db-text-3)" }}>
                  {t("addressHint")}
                </p>
              </div>

              <div className="grid sm:grid-cols-3 gap-4">
                <div>
                  <label className={labelCls} style={labelStyle}>{t("cep")}</label>
                  <div className="relative">
                    <input
                      className={`${fieldCls} mono`}
                      style={{
                        ...fieldStyle,
                        borderColor:
                          addr.cep && cepDigits.length !== 8 ? "var(--danger)" : "var(--db-border)",
                      }}
                      value={addr.cep}
                      onChange={(e) => setAddrField("cep", maskCep(e.target.value))}
                      placeholder="00000-000"
                      inputMode="numeric"
                      autoComplete="postal-code"
                    />
                    {cepLookup === "loading" && (
                      <Loader2
                        size={14}
                        className="animate-spin absolute right-3 top-1/2 -translate-y-1/2"
                        style={{ color: "var(--db-text-3)" }}
                        aria-label={t("cepSearching")}
                      />
                    )}
                  </div>
                  {(cepLookup === "notFound" || cepLookup === "error") && (
                    <p className="text-[11px] mt-1" style={{ color: "var(--db-text-3)" }}>
                      {t(cepLookup === "notFound" ? "cepNotFound" : "cepLookupFailed")}
                    </p>
                  )}
                </div>
                <div className="sm:col-span-2">
                  <label className={labelCls} style={labelStyle}>{t("street")}</label>
                  <input
                    className={fieldCls}
                    style={fieldStyle}
                    value={addr.logradouro}
                    onChange={(e) => setAddrField("logradouro", e.target.value)}
                    placeholder={t("streetPlaceholder")}
                    maxLength={CONTRACT_LIMITS.logradouro}
                    autoComplete="address-line1"
                  />
                </div>
              </div>

              <div className="grid sm:grid-cols-3 gap-4">
                <div>
                  <label className={labelCls} style={labelStyle}>{t("number")}</label>
                  <input
                    className={fieldCls}
                    style={fieldStyle}
                    value={addr.numero}
                    onChange={(e) => setAddrField("numero", e.target.value)}
                    placeholder={t("numberPlaceholder")}
                    maxLength={CONTRACT_LIMITS.numero}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelCls} style={labelStyle}>{t("complement")}</label>
                  <input
                    className={fieldCls}
                    style={fieldStyle}
                    value={addr.complemento}
                    onChange={(e) => setAddrField("complemento", e.target.value)}
                    placeholder={t("complementPlaceholder")}
                    maxLength={CONTRACT_LIMITS.complemento}
                    autoComplete="address-line2"
                  />
                </div>
              </div>

              <div className="grid sm:grid-cols-3 gap-4">
                <div>
                  <label className={labelCls} style={labelStyle}>{t("district")}</label>
                  <input
                    className={fieldCls}
                    style={fieldStyle}
                    value={addr.bairro}
                    onChange={(e) => setAddrField("bairro", e.target.value)}
                    maxLength={CONTRACT_LIMITS.bairro}
                  />
                </div>
                <div>
                  <label className={labelCls} style={labelStyle}>{t("city")}</label>
                  <input
                    className={fieldCls}
                    style={fieldStyle}
                    value={addr.cidade}
                    onChange={(e) => setAddrField("cidade", e.target.value)}
                    maxLength={CONTRACT_LIMITS.cidade}
                    autoComplete="address-level2"
                  />
                </div>
                <div>
                  <label className={labelCls} style={labelStyle}>{t("state")}</label>
                  <Select<string>
                    value={addr.uf}
                    onChange={(v) => setAddrField("uf", v)}
                    placeholder={t("selectPlaceholder")}
                    aria-label={t("state")}
                    options={UFS.map((u) => ({ value: u, label: u }))}
                  />
                </div>
              </div>

              <div>
                <label className={labelCls} style={labelStyle}>{t("phone")}</label>
                <input
                  className={`${fieldCls} mono`}
                  style={{
                    ...fieldStyle,
                    borderColor: telefone && !isValidPhone(telefone) ? "var(--danger)" : "var(--db-border)",
                  }}
                  value={telefone}
                  onChange={(e) => setTelefone(maskPhone(e.target.value))}
                  placeholder="(00) 00000-0000"
                  inputMode="tel"
                  autoComplete="tel"
                />
                <p className="text-[11px] mt-1" style={{ color: "var(--db-text-3)" }}>
                  {t("phoneHint")}
                </p>
              </div>

              <div className="pt-1">
                <h2 className="text-sm font-bold" style={{ color: "var(--db-text)" }}>
                  {t("signer")}
                </h2>
              </div>

              <div>
                <label className={labelCls} style={labelStyle}>{t("fullName")}</label>
                <input
                  className={fieldCls}
                  style={fieldStyle}
                  value={nome}
                  onChange={(e) => setNome(e.target.value)}
                  placeholder={t("fullNamePlaceholder")}
                  maxLength={120}
                />
              </div>

              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label className={labelCls} style={labelStyle}>{t("cpf")}</label>
                  <input
                    className={`${fieldCls} mono`}
                    style={{
                      ...fieldStyle,
                      borderColor: cpf && !isValidCpf(cpf) ? "var(--danger)" : "var(--db-border)",
                    }}
                    value={cpf}
                    onChange={(e) => setCpf(maskCpf(e.target.value))}
                    placeholder="000.000.000-00"
                    inputMode="numeric"
                  />
                </div>
                <div>
                  <label className={labelCls} style={labelStyle}>{t("email")}</label>
                  <input
                    className={fieldCls}
                    style={fieldStyle}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={t("emailPlaceholder")}
                    type="email"
                  />
                </div>
              </div>

              {trialMode ? (
                <div
                  className="rounded-xl px-3.5 py-3 text-xs leading-relaxed"
                  style={{ background: "var(--db-sub)", border: "1px solid var(--brand-500)", color: "var(--db-text-2)" }}
                >
                  <span className="block text-sm font-semibold mb-0.5" style={{ color: "var(--db-text)" }}>
                    {t("trialCardTitle", { days: TRIAL_DAYS })}
                  </span>
                  {t("trialCardNote", { days: TRIAL_DAYS, price: formatBRLFromCents(plan.priceCents) })}
                </div>
              ) : (
              <div className="pt-1">
                <h2 className="text-sm font-bold mb-2" style={{ color: "var(--db-text)" }}>
                  {t("paymentMethod")}
                </h2>
                <div className="grid sm:grid-cols-2 gap-3" role="radiogroup" aria-label={t("paymentMethod")}>
                  {(["card", "boleto"] as const).map((m) => {
                    const selected = method === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setMethod(m)}
                        className="text-left rounded-xl px-3.5 py-3 cursor-pointer transition-all"
                        style={{
                          background: selected ? "var(--db-sub)" : "var(--db-card-alt)",
                          border: `1px solid ${selected ? "var(--brand-500)" : "var(--db-border)"}`,
                        }}
                      >
                        <span className="block text-sm font-semibold" style={{ color: "var(--db-text)" }}>
                          {t(m === "card" ? "methodCard" : "methodBoleto")}
                        </span>
                        <span className="block text-[11px] mt-0.5" style={{ color: "var(--db-text-3)" }}>
                          {t(m === "card" ? "methodCardHint" : "methodBoletoHint")}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              )}

              <label
                className="flex items-start gap-2.5 pt-2 cursor-pointer select-none"
                style={{ color: "var(--db-text-2)" }}
              >
                <input
                  type="checkbox"
                  checked={aceito}
                  onChange={(e) => setAceito(e.target.checked)}
                  className="mt-0.5"
                />
                <span className="text-xs leading-relaxed">
                  {t("acceptTerms")}
                </span>
              </label>

              {error && (
                <div
                  className="text-sm rounded-lg px-3 py-2"
                  style={{ background: "rgba(239,68,68,0.1)", color: "var(--danger)" }}
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={!formValido || submitting}
                className="w-full inline-flex items-center justify-center gap-2 font-semibold text-sm px-4 py-3 rounded-xl cursor-pointer transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                style={{
                  background: "linear-gradient(135deg, var(--brand-500), var(--brand-600))",
                  color: "#fff",
                }}
              >
                {submitting ? (
                  <>
                    <Loader2 size={15} className="animate-spin" /> {t("submitting")}
                  </>
                ) : (
                  <>
                    {t(trialMode ? "submitTrial" : "submit")} <ArrowRight size={15} />
                  </>
                )}
              </button>

              <SecurePaymentSeal />

              <p
                className="flex items-center gap-1.5 text-xs"
                style={{ color: "var(--db-text-4)" }}
              >
                <ShieldCheck size={12} /> {t("paymentNote")}
              </p>
            </div>
          </form>

          {/* ── Prévia do contrato ── */}
          <div
            className="rounded-2xl p-6"
            style={{
              background: "var(--db-card)",
              border: "1px solid var(--db-border)",
              boxShadow: "var(--db-shadow-lg)",
            }}
          >
            <h2 className="text-sm font-bold mb-3" style={{ color: "var(--db-text)" }}>
              {rendered?.title}
            </h2>
            <p className="text-[11px] mb-2 rounded-lg px-3 py-2" style={{ background: "var(--db-sub)", color: "var(--db-text-3)" }}>
              {t("ptOnlyNotice")}
            </p>
            <div
              className="rounded-xl p-4 text-xs leading-relaxed overflow-y-auto"
              style={{
                background: "var(--db-card-alt)",
                border: "1px solid var(--db-border)",
                color: "var(--db-text-2)",
                maxHeight: "70vh",
              }}
            >
              <p className="mb-1" style={{ color: "var(--db-text-3)" }}>
                <strong>{t("contractedParty")}</strong> {NEXUSFI_PARTY.razaoSocial} · CNPJ {NEXUSFI_PARTY.cnpj} ·{" "}
                {nexusfiEnderecoLinha()}
              </p>
              {rendered?.preamble.map((p, i) => (
                <p key={`pre-${i}`} className="mb-2">
                  {p}
                </p>
              ))}
              {rendered?.clauses.map((c) => (
                <div key={c.heading} className="mb-3">
                  <p className="font-bold mb-1" style={{ color: "var(--db-text)" }}>
                    {c.heading}
                  </p>
                  {c.body.map((b, i) => (
                    <p key={i} className="mb-1">
                      {b}
                    </p>
                  ))}
                </div>
              ))}
              <p className="mt-3 pt-3" style={{ borderTop: "1px solid var(--db-border)", color: "var(--db-text-3)" }}>
                {rendered?.legalBasis}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
