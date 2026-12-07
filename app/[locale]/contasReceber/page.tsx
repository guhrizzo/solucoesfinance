"use client";

export const dynamic = "force-dynamic";

import { useState, useEffect, useMemo, useCallback, useId, useRef } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
    Plus, X, Check, Trash2, Edit3, AlertTriangle,
    CalendarClock, Loader2, Search, Filter,
    CheckCircle2, CircleDollarSign, Repeat, Settings2,
    ArrowUpRight, Tag, Building2, Zap, Receipt,
    Bell, Image as ImageIcon, Trash, ChevronLeft, ChevronRight, type LucideIcon,
    ShieldCheck, Mail, Lock, Sparkles, Send, Barcode, Timer,
} from "lucide-react";
import Navbar from "@/app/components/Navbar";
import AccessDenied from "@/app/components/AccessDenied";
import { PageLoader, Pill } from "@/app/components/ui";
import PaymentMethodSelector, { PaymentMethodBadge } from "@/app/components/PaymentMethodSelector";
import PinModal from "@/app/components/PinModal";
import { CadastroManager, CadastroField, formatDoc, onlyDigits } from "@/app/components/CadastroPanel";
import type { PaymentMethod } from "@/app/types/payment";
import { verifyPin, loadPinHash, getPinLockStatus } from "@/app/hooks/usePin";
import { usePeriod } from "@/app/hooks/usePeriod";
import { formatMoney } from "@/lib/format";
import { stampCreate, stampUpdate, stampSettle } from "@/lib/audit";
import { syncReceivableCashflow, autoSettleReceivableFromCashflow } from "@/lib/receivableCashflowSync";
import { AuditTrail } from "@/app/components/AuditTrail";
import SeriesScopeDialog, { type SeriesScope } from "@/app/components/SeriesScopeDialog";
import { addMonthsClamped, monthLabel } from "@/lib/dateSeries";
import { useSubscription } from "@/app/hooks/useSubscription";
import { PIX_KEY_TYPES, normalizePixKey, formatPixKey, type PixKeyType } from "@/lib/pix";
import { isProAccess } from "@/lib/billing";
import { authedFetch } from "@/lib/authedFetch";
import { Link } from "@/i18n/navigation";
import type { PagadorEndereco } from "@/lib/pagadorEndereco";
import { podeEmitir, podeReenviarBoleto } from "@/lib/boletoTela";
import { BoletosTab } from "./_components/BoletosTab";
import { EmitirBoletoModal } from "./_components/EmitirBoletoModal";
import { PrazoMedioModal } from "./_components/PrazoMedioModal";
import { computeReceivingTerms } from "@/lib/receivableTerms";
import { useBoletos, useBoletosEstado } from "./_components/useBoletos";
import {
    FINE_PRESETS, INTEREST_PRESETS, MAX_FINE_RATE, MAX_INTEREST_RATE,
    clampRate, isValidEmail, formatPhone, chargeWithPenalties,
} from "@/lib/receivableCharge";

const FOCUSABLE_SELECTOR =
    'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// ─── Tipos ────────────────────────────────────────────────────────────────────

type ReceivableStatus = "pendente" | "recebido" | "atrasado" | "agendado";
// "unica" = 1 lançamento. "numeral" = série de N parcelas mensais (N documentos,
// um por mês, agrupados por seriesId). Valores antigos ("mensal"/"trimestral"/
// "anual") não existem mais na UI — são tratados como "unica".
type Recurrence = "unica" | "numeral";

interface Receivable {
    id: string;
    title: string;
    amount: number;
    dueDate: string;       // "YYYY-MM-DD"
    category: string;
    status: ReceivableStatus;
    recurrence: Recurrence;
    // Preenchidos só quando recurrence === "numeral":
    seriesId?: string;
    installmentIndex?: number;
    installmentCount?: number;
    notes: string;
    photos: string[];      // URLs de Storage
    receivedAt?: string;
    amountReceived?: number;           // soma das entradas do Fluxo de Caixa baixadas aqui (recebimento parcial) — ver CashFlow.tsx applySettle
    createdAt: number;
    userId: string;
    cashflowId?: string;
    paymentMethod?: PaymentMethod;
    paidPaymentMethod?: PaymentMethod;
    partyName?: string;                 // cliente vinculado (nome / razão social)
    partyDoc?: string;                  // cliente vinculado (CNPJ/CPF, só dígitos)
    // Cobrança por e-mail (plano Pro) — ver lib/receivableCharge.ts
    partyEmail?: string;
    partyPhone?: string;                // só dígitos
    partyAddress?: PagadorEndereco;     // endereço do cliente (boleto do Banco Inter pede; salvo ao emitir)
    fineRate?: number;                  // multa por atraso, % do valor
    interestRate?: number;              // juros por atraso, % ao mês (pró-rata dia)
    chargeEmailSentAt?: number;         // último aviso enviado (gravado pela API)
    chargeEmailLastTo?: string;
    chargeEmailCount?: number;
    chargeWhatsAppSentAt?: number;      // último WhatsApp (lembrete automático)
    chargeWhatsAppCount?: number;
    pixKeyType?: PixKeyType;            // chave Pix recebedora — ver lib/pix.ts
    pixKey?: string;                    // normalizada (CPF/CNPJ só dígitos, +55…)
    autoReminder?: boolean;             // lembretes 5 dias antes e no vencimento (cron)
    reminders?: Partial<Record<"d5" | "d0", { dueDate?: string; at?: number }>>;
    createdBy?: string;                 // uid de quem criou (auditoria via PIN)
    createdByName?: string;
    updatedBy?: string;                 // uid de quem editou por último
    updatedByName?: string;
    updatedAt?: number;
    settledBy?: string;                 // uid de quem deu baixa (marcou como recebido)
    settledByName?: string;
    settledAt?: number;
}

// ─── Constantes ───────────────────────────────────────────────────────────────

const TODAY = new Date().toISOString().split("T")[0];

// `label` é o VALOR gravado no Firestore (`receivable.category`) e casado por
// string em CAT_TO_CASHFLOW — NÃO traduzir. `key` indexa
// contasReceber.categories p/ exibição.
const CATEGORIES: { label: string; key: string; icon: LucideIcon; color: string }[] = [
    { label: "Clientes", key: "clientes", icon: Building2, color: "var(--pos)" },
    { label: "Serviços", key: "servicos", icon: Zap, color: "var(--brand)" },
    { label: "Produtos", key: "produtos", icon: Receipt, color: "var(--warn)" },
    { label: "Devoluções", key: "devolucoes", icon: ArrowUpRight, color: "var(--brand)" },
    { label: "Empréstimos", key: "emprestimos", icon: CircleDollarSign, color: "var(--brand)" },
    { label: "Outros", key: "outros", icon: Tag, color: "var(--text-subtle)" },
];

// Só tokens de cor por status — o rótulo vem de contasReceber.status.<key>.
const STATUS_META: Record<ReceivableStatus, { bg: string; color: string; border: string }> = {
    pendente: { bg: "var(--warn-weak)", color: "var(--warn)", border: "var(--warn-weak)" },
    recebido: { bg: "var(--pos-weak)", color: "var(--pos)", border: "var(--pos-weak)" },
    atrasado: { bg: "var(--neg-weak)", color: "var(--neg)", border: "var(--neg-weak)" },
    agendado: { bg: "var(--brand-weak)", color: "var(--brand)", border: "var(--brand-weak)" },
};

// Mapeamento de categoria (valor gravado) → categoria do Fluxo de Caixa vive em
// lib/receivableCashflowSync.ts (CAT_TO_CASHFLOW), compartilhado com a
// sincronização do espelho no cashflow.

// ─── Helpers ──────────────────────────────────────────────────────────────────

const toBRL = (n: number, locale: string) => formatMoney(n, locale);

const labelDate = (d: string, locale: string) =>
    new Date(d + "T12:00:00")
        .toLocaleDateString(locale, { day: "2-digit", month: "short", year: "numeric" })
        .replace(/\./g, "");

const daysUntil = (d: string): number => {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const due = new Date(d + "T00:00:00"); due.setHours(0, 0, 0, 0);
    return Math.round((due.getTime() - today.getTime()) / 86400000);
};

const computeStatus = (receivable: Receivable): ReceivableStatus => {
    if (receivable.status === ("recebido" as const)) return "recebido" as const;
    const days = daysUntil(receivable.dueDate);
    if (days < 0) return "atrasado" as const;
    if (days > 7) return "agendado" as const;
    return "pendente" as const;
};

const getCatMeta = (label: string) =>
    CATEGORIES.find(c => c.label === label) ?? CATEGORIES[CATEGORIES.length - 1];

function parseAmount(raw: string): number {
    const s = raw.trim().replace(/[^\d,.]/g, "");
    if (!s) return 0;
    if (s.includes(",")) return parseFloat(s.replace(/\./g, "").replace(",", ".")) || 0;
    return parseFloat(s) || 0;
}

// Formata número com separador de mil (.)
function formatAmount(raw: string): string {
    // Remove tudo que não é número, vírgula ou ponto
    let s = raw.replace(/[^\d,.]/g, "");

    // Se estiver vazio, retorna vazio
    if (!s) return "";

    // Se tem vírgula (formato brasileiro), separa inteiros e decimais
    if (s.includes(",")) {
        const [intPart, decPart] = s.split(",");
        const formatted = intPart.replace(/\./g, "").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
        return decPart !== undefined ? formatted + "," + decPart : formatted;
    }

    // Se não tem vírgula, retorna apenas os dígitos sem formatação de milhares
    // Isso permite o usuário digitar valores sem separadores
    return s;
}

if (typeof window !== "undefined") {
    import("@/lib/firebase");
    import("firebase/auth");
    import("firebase/firestore");
}

// ─── Toast ────────────────────────────────────────────────────────────────────

interface ToastItem { id: number; msg: string; type: "ok" | "err" | "warn" }

function useToast() {
    const [toasts, setToasts] = useState<ToastItem[]>([]);
    let counter = 0;

    const show = useCallback((msg: string, type: ToastItem["type"] = "ok") => {
        const id = Date.now() + counter++;
        setToasts(prev => [...prev, { id, msg, type }]);
        setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 4000);
    }, []);

    return { toasts, show };
}

// ─── Modal de conta a receber ─────────────────────────────────────────────────

type ReceivableInput = Omit<Receivable, "id" | "userId" | "createdAt" | "chargeEmailSentAt" | "chargeEmailLastTo" | "chargeEmailCount" | "chargeWhatsAppSentAt" | "chargeWhatsAppCount" | "reminders">;

interface ReceivableModalProps {
    open: boolean;
    editing: Receivable | null;
    uid: string | null;
    isPro: boolean;
    onClose: () => void;
    onSave: (data: ReceivableInput, opts: { sendChargeEmail: boolean }) => Promise<void>;
}

// ─── Escolha de % (multa / juros): atalhos + "Outro" ──────────────────────────

function RateChooser({ label, hint, presets, value, max, onChange }: {
    label: string; hint: string; presets: readonly number[]; value: number; max: number;
    onChange: (v: number) => void;
}) {
    const t = useTranslations("contasReceber.modal.charge");
    const isPreset = presets.includes(value);
    const [custom, setCustom] = useState(!isPreset);
    const [raw, setRaw] = useState(isPreset ? "" : String(value).replace(".", ","));
    const inputId = useId();
    const pct = (n: number) => `${String(n).replace(".", ",")}%`;
    return (
        <fieldset className="space-y-1.5 border-0 p-0 m-0 min-w-0">
            <legend className="text-[11px] font-semibold p-0" style={{ color: "var(--cf-text-2)" }}>{label}</legend>
            <div className="grid grid-cols-4 gap-1.5">
                {presets.map(v => {
                    const sel = !custom && value === v;
                    return (
                        <button key={v} type="button" onClick={() => { setCustom(false); onChange(v); }}
                            className="py-2 rounded-lg text-xs font-bold border-2 cursor-pointer transition-all"
                            style={sel
                                ? { borderColor: "var(--pos)", background: "var(--pos-weak)", color: "var(--pos)" }
                                : { borderColor: "var(--cf-border)", background: "transparent", color: "var(--cf-text-2)" }}>
                            {v === 0 ? t("none") : pct(v)}
                        </button>
                    );
                })}
                <button type="button" onClick={() => { setCustom(true); onChange(clampRate(parseAmount(raw), max)); }}
                    className="py-2 rounded-lg text-xs font-bold border-2 cursor-pointer transition-all"
                    style={custom
                        ? { borderColor: "var(--pos)", background: "var(--pos-weak)", color: "var(--pos)" }
                        : { borderColor: "var(--cf-border)", background: "transparent", color: "var(--cf-text-2)" }}>
                    {t("other")}
                </button>
            </div>
            {custom && (
                <div className="flex items-center gap-2">
                    <label htmlFor={inputId} className="sr-only">{label}</label>
                    <input id={inputId} inputMode="decimal" value={raw}
                        onChange={e => { const v = e.target.value.replace(/[^\d,.]/g, ""); setRaw(v); onChange(clampRate(parseAmount(v), max)); }}
                        placeholder="0,00"
                        className="w-24 rounded-lg px-3 py-2 text-sm outline-none font-mono"
                        style={{ background: "var(--cf-input)", border: "2px solid var(--cf-border)", color: "var(--cf-text)" }} />
                    <span className="text-xs" style={{ color: "var(--cf-text-3)" }}>{hint}</span>
                </div>
            )}
        </fieldset>
    );
}

function ReceivableModal({ open, editing, uid, isPro, onClose, onSave }: ReceivableModalProps) {
    const t = useTranslations("contasReceber.modal");
    const tCat = useTranslations("contasReceber.categories");
    const tStatus = useTranslations("contasReceber.status");
    const tPin = useTranslations("common.pin");
    const locale = useLocale();
    const [title, setTitle] = useState("");
    const [rawAmt, setRawAmt] = useState("");
    const [dueDate, setDueDate] = useState(TODAY);
    const [category, setCategory] = useState("Clientes");
    const [recurrence, setRecurrence] = useState<Recurrence>("unica");
    const [installments, setInstallments] = useState(2);
    const [notes, setNotes] = useState("");
    const [status, setStatus] = useState<ReceivableStatus>("pendente");
    const [photos, setPhotos] = useState<string[]>([]);
    const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | null>(null);
    const [partyName, setPartyName] = useState("");
    const [partyDoc, setPartyDoc] = useState("");
    const [partyEmail, setPartyEmail] = useState("");
    const [partyPhone, setPartyPhone] = useState("");
    const [fineRate, setFineRate] = useState(0);
    const [interestRate, setInterestRate] = useState(0);
    const [sendChargeEmail, setSendChargeEmail] = useState(false);
    const [pixKeyType, setPixKeyType] = useState<PixKeyType>("cpfcnpj");
    const [pixKey, setPixKey] = useState("");
    const [autoReminder, setAutoReminder] = useState(false);
    // Chave padrão da empresa (profile/company) — pré-preenche e é atualizada ao salvar.
    const [companyPix, setCompanyPix] = useState<{ type?: PixKeyType; key?: string } | null>(null);
    const [tab, setTab] = useState<"conta" | "cadastro">("conta");
    const [uploadingPhoto, setUploadingPhoto] = useState(false);
    const [saving, setSaving] = useState(false);
    const [err, setErr] = useState("");
    const [pinOpen, setPinOpen] = useState(false);
    const [pinErr, setPinErr] = useState("");
    const amtId = useId();
    const dueDateId = useId();
    const installmentsId = useId();
    const notesId = useId();
    const receivableTitleId = useId();
    const chargeNameId = useId();
    const chargeEmailId = useId();
    const chargePhoneId = useId();
    const chargeDocId = useId();
    const chargeSendId = useId();
    const chargePixId = useId();
    const chargeReminderId = useId();
    const receivableDialogRef = useRef<HTMLDivElement>(null);
    const receivablePreviouslyFocused = useRef<HTMLElement | null>(null);
    const receivablePrevOpen = useRef(open);
    // Captura quem tinha foco ANTES de abrir durante a própria renderização
    // (não num efeito) — o autoFocus nativo do primeiro campo dispara antes
    // de qualquer useEffect deste componente rodar.
    if (open && !receivablePrevOpen.current) {
        receivablePreviouslyFocused.current = document.activeElement as HTMLElement | null;
    }
    receivablePrevOpen.current = open;

    useEffect(() => {
        if (!open) return;
        setTitle(editing?.title ?? "");
        setRawAmt(editing ? editing.amount.toFixed(2).replace(".", ",") : "");
        setDueDate(editing?.dueDate ?? TODAY);
        setCategory(editing?.category ?? "Clientes");
        setRecurrence(editing?.recurrence === "numeral" ? "numeral" : "unica");
        setInstallments(editing?.installmentCount && editing.installmentCount >= 2 ? editing.installmentCount : 2);
        setNotes(editing?.notes ?? "");
        setStatus(editing?.status ?? "pendente");
        setPhotos(editing?.photos ?? []);
        setPaymentMethod((editing?.paymentMethod as PaymentMethod) ?? null);
        setPartyName(editing?.partyName ?? "");
        setPartyDoc(editing?.partyDoc ?? "");
        setPartyEmail(editing?.partyEmail ?? "");
        setPartyPhone(editing?.partyPhone ?? "");
        setFineRate(editing?.fineRate ?? 0);
        setInterestRate(editing?.interestRate ?? 0);
        setSendChargeEmail(false);
        setPixKeyType(editing?.pixKeyType ?? "cpfcnpj");
        setPixKey(editing?.pixKey ? formatPixKey(editing.pixKeyType, editing.pixKey) : "");
        setAutoReminder(editing?.autoReminder ?? false);
        setCompanyPix(null);
        setTab("conta");
        setSaving(false);
        setErr("");
        setPinOpen(false);
        setPinErr("");
    }, [open]);

    // Chave Pix padrão da empresa: pré-preenche quando a conta ainda não tem uma.
    useEffect(() => {
        if (!open || !uid || !isPro) return;
        let cancelled = false;
        (async () => {
            try {
                const [{ getFirebase }, { doc, getDoc }] = await Promise.all([
                    import("@/lib/firebase"),
                    import("firebase/firestore"),
                ]);
                const { db } = await getFirebase();
                const snap = await getDoc(doc(db, "users", uid, "profile", "company"));
                if (cancelled) return;
                const d = snap.exists() ? snap.data() : {};
                const def = { type: d.pixKeyType as PixKeyType | undefined, key: d.pixKey as string | undefined };
                setCompanyPix(def);
                if (!editing?.pixKey && def.key && def.type) {
                    setPixKeyType(def.type);
                    setPixKey(formatPixKey(def.type, def.key));
                }
            } catch { /* pré-preenchimento é best-effort */ }
        })();
        return () => { cancelled = true; };
    }, [open, uid, isPro]);

    // Série "numeral" nasce toda pendente — não se pré-baixa um parcelamento.
    useEffect(() => {
        if (recurrence === "numeral") setStatus("pendente");
    }, [recurrence]);

    // Esc fecha e devolve o foco; Tab fica preso no modal enquanto aberto.
    useEffect(() => {
        if (!open) return;

        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                if (!saving) onClose();
                return;
            }
            if (e.key !== "Tab") return;
            const node = receivableDialogRef.current;
            if (!node) return;
            const focusables = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
                (el) => el.offsetParent !== null
            );
            if (focusables.length === 0) return;
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
            }
        };
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("keydown", onKeyDown);
            receivablePreviouslyFocused.current?.focus?.();
        };
    }, [open, onClose, saving]);

    if (!open) return null;

    const amount = parseAmount(rawAmt);
    const isSeries = recurrence === "numeral";
    const numeralAllowed = !editing || !!editing.seriesId;
    const installmentsOk = !isSeries || (Number.isFinite(installments) && installments >= 2 && installments <= 60);
    const emailOk = !partyEmail.trim() || isValidEmail(partyEmail);
    const willSend = isPro && sendChargeEmail && status !== "recebido";
    const pixNormalized = normalizePixKey(pixKeyType, pixKey);
    const pixOk = !pixKey.trim() || pixNormalized !== null;
    const reminderHasContact = isValidEmail(partyEmail) || onlyDigits(partyPhone).length >= 10;
    const reminderOk = !isPro || !autoReminder || reminderHasContact;
    const chargeOk = emailOk && (!willSend || isValidEmail(partyEmail)) && (!isPro || pixOk) && reminderOk;
    const canSave =
        title.trim().length >= 2 && amount > 0 && dueDate !== "" && paymentMethod !== null && installmentsOk && chargeOk;

    async function handlePhotoUpload(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0];
        if (!file) return;

        setUploadingPhoto(true);
        try {
            const [{ getFirebase }, { ref, uploadBytes, getDownloadURL }] = await Promise.all([
                import("@/lib/firebase"),
                import("firebase/storage"),
            ]);
            const { storage } = await getFirebase();
            const timestamp = Date.now();
            const filename = `${timestamp}-${file.name}`;
            const storageRef = ref(storage, `receivables/${filename}`);

            await uploadBytes(storageRef, file);
            const url = await getDownloadURL(storageRef);

            setPhotos(prev => [...prev, url]);
            setErr("");
        } catch (e: any) {
            setErr(t("uploadError", { message: e.message }));
        } finally {
            setUploadingPhoto(false);
        }
    }

    function removePhoto(idx: number) {
        setPhotos(prev => prev.filter((_, i) => i !== idx));
    }

    async function submit() {
        if (!canSave || saving) return;
        if (!uid) { setErr(t("notAuthenticated")); return; }
        const pinHash = await loadPinHash(uid);
        if (!pinHash) {
            setErr(tPin("notConfigured"));
            return;
        }
        setPinErr("");
        setPinOpen(true);
    }

    async function handlePinSuccess(pin: string) {
        if (!uid) return;
        const result = await verifyPin(uid, pin);
        if (result === "ok") {
            setPinOpen(false);
            setSaving(true); setErr("");
            try {
                await onSave({
                    title: title.trim(), amount, dueDate, category,
                    recurrence, notes: notes.trim(),
                    status: isSeries ? "pendente" : status,
                    photos,
                    receivedAt: editing?.receivedAt,
                    paymentMethod: paymentMethod ?? undefined,
                    paidPaymentMethod: editing?.paidPaymentMethod,
                    partyName: partyName.trim() || "",
                    partyDoc: partyDoc ? onlyDigits(partyDoc) : "",
                    // Campos de cobrança só são gravados/alterados por quem é Pro.
                    ...(isPro ? {
                        partyEmail: partyEmail.trim(),
                        partyPhone: onlyDigits(partyPhone),
                        fineRate: clampRate(fineRate, MAX_FINE_RATE),
                        interestRate: clampRate(interestRate, MAX_INTEREST_RATE),
                        pixKeyType,
                        pixKey: pixNormalized ?? "",
                        autoReminder,
                    } : {}),
                    installmentCount: isSeries && !editing ? installments : undefined,
                }, { sendChargeEmail: willSend });
                // Chave nova vira a padrão da empresa pras próximas cobranças.
                if (isPro && pixNormalized && (companyPix?.key !== pixNormalized || companyPix?.type !== pixKeyType)) {
                    try {
                        const [{ getFirebase }, { doc, setDoc }] = await Promise.all([
                            import("@/lib/firebase"),
                            import("firebase/firestore"),
                        ]);
                        const { db } = await getFirebase();
                        await setDoc(doc(db, "users", uid, "profile", "company"),
                            { pixKeyType, pixKey: pixNormalized, updatedAt: Date.now() }, { merge: true });
                    } catch { /* a conta já foi salva com a chave; o padrão é conveniência */ }
                }
                onClose();
            } catch (e: any) {
                setErr(e?.message ?? t("saveError"));
                setSaving(false);
            }
        } else if (result === "locked") {
            setPinOpen(false);
            setErr(tPin("lockedRetry"));
        } else if (result === "wrong") {
            const { locked } = getPinLockStatus();
            if (locked) {
                setPinOpen(false);
                setErr(tPin("lockedRetry"));
            } else {
                (window as any).__pinModalShake?.(tPin("wrong"));
            }
        } else if (result === "no_pin") {
            setPinOpen(false);
            setErr(tPin("notConfigured"));
        }
    }

    return (
        <div className="fixed inset-0 z-[990] flex items-end sm:items-center justify-center"
            style={{ background: "var(--overlay)", backdropFilter: "blur(8px)" }}>
            <div
                ref={receivableDialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={receivableTitleId}
                tabIndex={-1}
                className="w-full sm:max-w-md sm:rounded-2xl rounded-t-3xl overflow-hidden"
                style={{ background: "var(--cf-card)", boxShadow: "0 25px 50px rgba(0,0,0,0.25)", animation: "slideUp .3s cubic-bezier(.34,.1,.64,.88)" }}>

                {/* drag handle mobile */}
                <div className="flex justify-center pt-3 pb-1 sm:hidden">
                    <div className="w-10 h-1.5 rounded-full" style={{ background: "var(--cf-border)" }} />
                </div>

                {/* Header */}
                <div className="flex items-center justify-between px-5 py-4">
                    <div>
                        <p id={receivableTitleId} className="font-heading text-base font-bold" style={{ color: "var(--cf-text)" }}>
                            {editing ? t("editTitle") : t("newTitle")}
                        </p>
                        <p className="text-xs mt-1 flex items-center gap-1" style={{ color: "var(--pos)" }}>
                            <Check size={11} /> {t("autoPost")}
                        </p>
                    </div>
                    <button onClick={() => !saving && onClose()}
                        aria-label={tPin("close")}
                        className="p-1.5 rounded-lg cursor-pointer"
                        style={{ background: "var(--cf-input)", color: "var(--cf-text-2)" }}>
                        <X size={16} />
                    </button>
                </div>

                {/* Abas */}
                <div className="flex gap-1 px-5" style={{ borderBottom: "1px solid var(--cf-border)" }}>
                    {([["conta", editing ? t("tabBillEditing") : t("tabBillNew")], ["cadastro", t("tabCadastro")]] as const).map(([tabKey, label]) => (
                        <button key={tabKey} onClick={() => setTab(tabKey)} type="button"
                            className="px-3 py-2.5 text-xs font-bold cursor-pointer -mb-px"
                            style={tab === tabKey
                                ? { color: "var(--pos)", borderBottom: "2px solid var(--pos)" }
                                : { color: "var(--cf-text-2)", borderBottom: "2px solid transparent" }}>
                            {label}
                        </button>
                    ))}
                </div>

                {/* Body */}
                <div className="px-5 pt-4 pb-6 space-y-4 overflow-y-auto" style={{ maxHeight: "82vh" }}>
                    {err && (
                        <div className="rounded-xl px-4 py-3 text-xs flex items-start gap-2"
                            style={{ background: "var(--neg-weak)", border: "1px solid var(--neg-weak)", color: "var(--neg)" }}>
                            <span>⚠</span> {err}
                        </div>
                    )}

                    {tab === "cadastro" ? (
                        <CadastroManager
                            uid={uid}
                            kind="cliente"
                            accent="var(--pos)"
                            onPick={c => {
                                setTitle(c.name);
                                setPartyName(c.name);
                                setPartyDoc(c.doc);
                                setTab("conta");
                            }}
                        />
                    ) : (
                    <>
                    {/* Descrição / cliente */}
                    <CadastroField
                        uid={uid}
                        kind="cliente"
                        accent="var(--pos)"
                        label={t("fieldTitle")}
                        placeholder={t("fieldTitlePlaceholder")}
                        title={title}
                        partyDoc={partyDoc}
                        onChange={v => { setTitle(v.title); setPartyName(v.partyName ?? ""); setPartyDoc(v.partyDoc ?? ""); }}
                        onNewCadastro={() => setTab("cadastro")}
                    />

                    {/* Cobrança ao cliente (Pro): dados de contato, multa/juros e envio por e-mail */}
                    {isPro ? (
                        <fieldset className="space-y-3 rounded-xl p-3.5 m-0 min-w-0" style={{ border: "1px solid var(--cf-border)", background: "var(--cf-input)" }}>
                            <legend className="text-xs font-semibold uppercase tracking-wider px-1 flex items-center gap-1.5" style={{ color: "var(--cf-text-2)" }}>
                                <Mail size={12} /> {t("charge.title")}
                            </legend>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                <div className="space-y-1">
                                    <label htmlFor={chargeNameId} className="text-[11px] font-semibold" style={{ color: "var(--cf-text-2)" }}>{t("charge.name")}</label>
                                    <input id={chargeNameId} value={partyName} onChange={e => setPartyName(e.target.value)}
                                        placeholder={t("charge.namePlaceholder")}
                                        className="w-full rounded-lg px-3 py-2.5 text-sm outline-none"
                                        style={{ background: "var(--cf-card)", border: "2px solid var(--cf-border)", color: "var(--cf-text)" }} />
                                </div>
                                <div className="space-y-1">
                                    <label htmlFor={chargeDocId} className="text-[11px] font-semibold" style={{ color: "var(--cf-text-2)" }}>{t("charge.doc")}</label>
                                    <input id={chargeDocId} inputMode="numeric" value={formatDoc(partyDoc)} onChange={e => setPartyDoc(onlyDigits(e.target.value).slice(0, 14))}
                                        placeholder="000.000.000-00"
                                        className="w-full rounded-lg px-3 py-2.5 text-sm outline-none font-mono"
                                        style={{ background: "var(--cf-card)", border: "2px solid var(--cf-border)", color: "var(--cf-text)" }} />
                                </div>
                                <div className="space-y-1">
                                    <label htmlFor={chargeEmailId} className="text-[11px] font-semibold" style={{ color: "var(--cf-text-2)" }}>{t("charge.email")}</label>
                                    <input id={chargeEmailId} type="email" inputMode="email" autoComplete="off" value={partyEmail} onChange={e => setPartyEmail(e.target.value)}
                                        placeholder="cliente@empresa.com.br"
                                        aria-invalid={!emailOk}
                                        className="w-full rounded-lg px-3 py-2.5 text-sm outline-none"
                                        style={{ background: "var(--cf-card)", border: `2px solid ${emailOk ? "var(--cf-border)" : "var(--neg)"}`, color: "var(--cf-text)" }} />
                                    {!emailOk && <p className="text-[11px]" style={{ color: "var(--neg)" }}>{t("charge.emailInvalid")}</p>}
                                </div>
                                <div className="space-y-1">
                                    <label htmlFor={chargePhoneId} className="text-[11px] font-semibold" style={{ color: "var(--cf-text-2)" }}>{t("charge.phone")}</label>
                                    <input id={chargePhoneId} type="tel" inputMode="tel" value={formatPhone(partyPhone)} onChange={e => setPartyPhone(onlyDigits(e.target.value).slice(0, 11))}
                                        placeholder="(11) 91234-5678"
                                        className="w-full rounded-lg px-3 py-2.5 text-sm outline-none font-mono"
                                        style={{ background: "var(--cf-card)", border: "2px solid var(--cf-border)", color: "var(--cf-text)" }} />
                                </div>
                            </div>

                            <div className="space-y-1.5">
                                <label htmlFor={chargePixId} className="text-[11px] font-semibold" style={{ color: "var(--cf-text-2)" }}>{t("charge.pixKey")}</label>
                                <div className="grid grid-cols-4 gap-1.5" role="group" aria-label={t("charge.pixKeyType")}>
                                    {PIX_KEY_TYPES.map(k => {
                                        const sel = pixKeyType === k;
                                        return (
                                            <button key={k} type="button" aria-pressed={sel}
                                                onClick={() => { if (k !== pixKeyType) { setPixKeyType(k); setPixKey(""); } }}
                                                className="py-1.5 rounded-lg text-[11px] font-bold border-2 cursor-pointer transition-all"
                                                style={sel
                                                    ? { borderColor: "var(--pos)", background: "var(--pos-weak)", color: "var(--pos)" }
                                                    : { borderColor: "var(--cf-border)", background: "transparent", color: "var(--cf-text-2)" }}>
                                                {t(`charge.pixTypes.${k}`)}
                                            </button>
                                        );
                                    })}
                                </div>
                                <input id={chargePixId} value={pixKey}
                                    inputMode={pixKeyType === "cpfcnpj" || pixKeyType === "phone" ? "numeric" : pixKeyType === "email" ? "email" : "text"}
                                    autoComplete="off"
                                    onChange={e => {
                                        const v = e.target.value;
                                        setPixKey(pixKeyType === "cpfcnpj" ? formatDoc(onlyDigits(v).slice(0, 14))
                                            : pixKeyType === "phone" ? formatPhone(onlyDigits(v).slice(0, 11))
                                            : v.trim());
                                    }}
                                    placeholder={t(`charge.pixPlaceholders.${pixKeyType}`)}
                                    aria-invalid={!pixOk}
                                    className="w-full rounded-lg px-3 py-2.5 text-sm outline-none font-mono"
                                    style={{ background: "var(--cf-card)", border: `2px solid ${pixOk ? "var(--cf-border)" : "var(--neg)"}`, color: "var(--cf-text)" }} />
                                <p className="text-[11px]" style={{ color: pixOk ? "var(--cf-text-3)" : "var(--neg)" }}>
                                    {pixOk ? t("charge.pixHint") : t("charge.pixInvalid")}
                                </p>
                            </div>

                            <RateChooser key={`fine-${open}`} label={t("charge.fine")} hint={t("charge.fineHint")}
                                presets={FINE_PRESETS} value={fineRate} max={MAX_FINE_RATE} onChange={setFineRate} />
                            <RateChooser key={`interest-${open}`} label={t("charge.interest")} hint={t("charge.interestHint")}
                                presets={INTEREST_PRESETS} value={interestRate} max={MAX_INTEREST_RATE} onChange={setInterestRate} />
                            {(fineRate > 0 || interestRate > 0) && amount > 0 && (
                                <p className="text-[11px]" style={{ color: "var(--cf-text-3)" }}>
                                    {t("charge.preview", {
                                        fine: toBRL(chargeWithPenalties(amount, fineRate, interestRate, 30).fine, locale),
                                        interest: toBRL(chargeWithPenalties(amount, fineRate, interestRate, 30).interest, locale),
                                    })}
                                </p>
                            )}

                            <label htmlFor={chargeSendId} aria-label={t("charge.send")}
                                className={`flex items-start gap-2.5 rounded-lg px-3 py-2.5 ${status === "recebido" ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
                                style={{ background: "var(--cf-card)", border: `1px solid ${willSend ? "var(--pos)" : "var(--cf-border)"}` }}>
                                <input id={chargeSendId} type="checkbox" checked={sendChargeEmail && status !== "recebido"}
                                    disabled={status === "recebido"}
                                    onChange={e => setSendChargeEmail(e.target.checked)}
                                    className="mt-0.5 cursor-pointer accent-[var(--pos)]" />
                                <span className="min-w-0">
                                    <span className="block text-xs font-bold" style={{ color: "var(--cf-text)" }}>{t("charge.send")}</span>
                                    <span className="block text-[11px] mt-0.5" style={{ color: willSend && !isValidEmail(partyEmail) ? "var(--neg)" : "var(--cf-text-3)" }}>
                                        {status === "recebido" ? t("charge.sendDisabledReceived")
                                            : willSend && !isValidEmail(partyEmail) ? t("charge.sendNeedsEmail")
                                            : isSeries && !editing ? t("charge.sendHintSeries") : t("charge.sendHint")}
                                    </span>
                                </span>
                            </label>
                            <label htmlFor={chargeReminderId}
                                className={`flex items-start gap-2.5 rounded-lg px-3 py-2.5 ${status === "recebido" ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
                                style={{ background: "var(--cf-card)", border: `1px solid ${autoReminder && status !== "recebido" ? "var(--pos)" : "var(--cf-border)"}` }}>
                                <input id={chargeReminderId} type="checkbox" checked={autoReminder && status !== "recebido"}
                                    disabled={status === "recebido"}
                                    onChange={e => setAutoReminder(e.target.checked)}
                                    className="mt-0.5 cursor-pointer accent-[var(--pos)]" />
                                <span className="min-w-0">
                                    <span className="block text-xs font-bold flex items-center gap-1.5" style={{ color: "var(--cf-text)" }}>
                                        <Bell size={12} /> {t("charge.reminder")}
                                    </span>
                                    <span className="block text-[11px] mt-0.5" style={{ color: autoReminder && !reminderHasContact ? "var(--neg)" : "var(--cf-text-3)" }}>
                                        {autoReminder && !reminderHasContact ? t("charge.reminderNeedsContact") : t("charge.reminderHint")}
                                    </span>
                                </span>
                            </label>
                        </fieldset>
                    ) : (
                        <Link href="/assinatura"
                            className="flex items-center gap-3 rounded-xl px-3.5 py-3 transition-all hover:opacity-90"
                            style={{ border: "1px dashed var(--cf-border)", background: "var(--cf-input)" }}>
                            <span className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{ background: "var(--brand-weak)" }}>
                                <Lock size={14} style={{ color: "var(--brand)" }} />
                            </span>
                            <span className="min-w-0 flex-1">
                                <span className="block text-xs font-bold" style={{ color: "var(--cf-text)" }}>{t("charge.lockedTitle")}</span>
                                <span className="block text-[11px] mt-0.5" style={{ color: "var(--cf-text-3)" }}>{t("charge.lockedBody")}</span>
                            </span>
                            <span className="text-[11px] font-bold flex items-center gap-1 shrink-0" style={{ color: "var(--brand)" }}>
                                <Sparkles size={12} /> {t("charge.lockedCta")}
                            </span>
                        </Link>
                    )}

                    {/* Valor + Vencimento */}
                    <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-2">
                            <label htmlFor={amtId} className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--cf-text-2)" }}>
                                {isSeries ? t("amountPerInstallment") : t("amount")}
                            </label>
                            <input id={amtId} inputMode="decimal" value={rawAmt} onChange={e => setRawAmt(formatAmount(e.target.value))}
                                placeholder="0,00"
                                className="w-full rounded-xl px-4 py-3 text-sm outline-none font-mono cursor-text"
                                style={{ background: "var(--cf-input)", border: "2px solid var(--cf-border)", color: "var(--cf-text)" }} />
                        </div>
                        <div className="space-y-2">
                            <label htmlFor={dueDateId} className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--cf-text-2)" }}>
                                {isSeries ? t("firstDueDate") : t("dueDate")}
                            </label>
                            <input id={dueDateId} type="date" value={dueDate} onChange={e => setDueDate(e.target.value)}
                                className="w-full rounded-xl px-4 py-3 text-sm outline-none cursor-pointer"
                                style={{ background: "var(--cf-input)", border: "2px solid var(--cf-border)", color: "var(--cf-text)" }} />
                        </div>
                    </div>

                    {/* Categoria */}
                    <fieldset className="space-y-2 border-0 p-0 m-0 min-w-0">
                        <legend className="text-xs font-semibold uppercase tracking-wider p-0" style={{ color: "var(--cf-text-2)" }}>{t("category")}</legend>
                        <div className="grid grid-cols-3 gap-2">
                            {CATEGORIES.map(cat => {
                                const sel = category === cat.label;
                                return (
                                    <button key={cat.label} type="button" onClick={() => setCategory(cat.label)}
                                        className="flex items-center gap-2 px-3 py-2.5 rounded-xl text-xs font-semibold border-2 cursor-pointer transition-all"
                                        style={sel
                                            ? { borderColor: cat.color, background: cat.color + "18", color: cat.color }
                                            : { borderColor: "var(--cf-border)", background: "transparent", color: "var(--cf-text-2)" }}>
                                        <cat.icon size={13} />
                                        {tCat(cat.key)}
                                    </button>
                                );
                            })}
                        </div>
                    </fieldset>

                    {/* Recorrência */}
                    <fieldset className="space-y-2 border-0 p-0 m-0 min-w-0">
                        <legend className="text-xs font-semibold uppercase tracking-wider p-0" style={{ color: "var(--cf-text-2)" }}>{t("recurrence")}</legend>
                        <div className="grid grid-cols-2 gap-1.5 p-1.5 rounded-xl" style={{ background: "var(--cf-input)" }}>
                            {([["unica", t("recurrenceUnica")], ["numeral", t("recurrenceNumeral")]] as [Recurrence, string][]).map(([r, label]) => {
                                const disabled = r === "numeral" && !numeralAllowed;
                                return (
                                    <button key={r} type="button"
                                        onClick={() => !disabled && setRecurrence(r)}
                                        disabled={disabled}
                                        title={disabled ? t("numeralDisabled") : undefined}
                                        className="py-2 rounded-lg text-xs font-bold transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                                        style={recurrence === r
                                            ? { background: "var(--cf-card)", color: "var(--cf-text)", boxShadow: "0 2px 8px rgba(0,0,0,0.1)", cursor: "pointer" }
                                            : { background: "transparent", color: "var(--cf-text-2)", cursor: disabled ? "not-allowed" : "pointer" }}>
                                        {label}
                                    </button>
                                );
                            })}
                        </div>

                        {isSeries && (
                            <div className="pt-1 space-y-2">
                                <div className="flex items-center gap-3">
                                    <label htmlFor={installmentsId} className="text-xs font-semibold" style={{ color: "var(--cf-text-2)" }}>
                                        {t("monthlyInstallments")}
                                    </label>
                                    <input
                                        id={installmentsId}
                                        type="number" min={2} max={60} placeholder="12" value={installments}
                                        onChange={e => setInstallments(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
                                        disabled={!!editing}
                                        className="w-20 rounded-lg px-3 py-2 text-sm outline-none font-mono disabled:opacity-50"
                                        style={{ background: "var(--cf-input)", border: "2px solid var(--cf-border)", color: "var(--cf-text)" }} />
                                    {editing && (
                                        <span className="text-[11px]" style={{ color: "var(--cf-text-3)" }}>{t("fixedAfterCreate")}</span>
                                    )}
                                </div>
                                {!installmentsOk ? (
                                    <p className="text-[11px]" style={{ color: "var(--neg)" }}>{t("installmentsRange")}</p>
                                ) : amount > 0 ? (
                                    <p className="text-[11px]" style={{ color: "var(--cf-text-3)" }}>
                                        {t("installmentsPreview", { count: installments, amount: toBRL(amount, locale), total: toBRL(amount * installments, locale) })}
                                    </p>
                                ) : null}
                            </div>
                        )}
                    </fieldset>

                    {/* Status */}
                    <fieldset className="space-y-2 border-0 p-0 m-0 min-w-0">
                        <legend className="text-xs font-semibold uppercase tracking-wider p-0" style={{ color: "var(--cf-text-2)" }}>{t("initialStatus")}</legend>
                        <div className="grid grid-cols-2 gap-2">
                            {(["pendente", "recebido", "agendado", "atrasado"] as ReceivableStatus[]).map(s => {
                                const meta = STATUS_META[s];
                                return (
                                    <button key={s} type="button" onClick={() => !isSeries && setStatus(s)}
                                        disabled={isSeries}
                                        className="py-2.5 rounded-xl text-xs font-bold border-2 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                                        style={status === s
                                            ? { background: meta.bg, borderColor: meta.border, color: meta.color, cursor: isSeries ? "not-allowed" : "pointer" }
                                            : { background: "transparent", borderColor: "var(--cf-border)", color: "var(--cf-text-2)", cursor: isSeries ? "not-allowed" : "pointer" }}>
                                        {tStatus(s)}
                                    </button>
                                );
                            })}
                        </div>
                        {isSeries && (
                            <p className="text-[11px]" style={{ color: "var(--cf-text-3)" }}>
                                {t("seriesStartsPending")}
                            </p>
                        )}
                    </fieldset>

                    {/* Fotos */}
                    <div className="space-y-2">
                        {/* Não é <label> — não há um único campo associado (galeria +
                            botão de upload logo abaixo). */}
                        <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--cf-text-2)" }}>
                            {t("photos", { count: photos.length })}
                        </p>

                        {/* Gallery de fotos */}
                        {photos.length > 0 && (
                            <div className="grid grid-cols-3 gap-2 mb-2">
                                {photos.map((url, idx) => (
                                    <div key={idx} className="relative aspect-square rounded-xl overflow-hidden bg-[var(--sunken)]">
                                        <img src={url} alt={t("photoAlt", { index: idx + 1 })} className="w-full h-full object-cover" />
                                        <button
                                            onClick={() => removePhoto(idx)}
                                            aria-label={t("removePhoto", { index: idx + 1 })}
                                            className="absolute top-1 right-1 p-1 rounded-lg cursor-pointer"
                                            style={{ background: "rgba(0,0,0,0.6)" }}>
                                            <Trash size={12} style={{ color: "white" }} />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* Input de upload */}
                        <label className="flex items-center justify-center gap-2 px-4 py-3.5 rounded-xl text-sm font-semibold border-2 border-dashed cursor-pointer transition-all"
                            style={{ borderColor: "var(--cf-border)", background: "var(--cf-input)", color: "var(--cf-text-2)" }}>
                            <ImageIcon size={16} />
                            {uploadingPhoto ? t("uploading") : t("addPhoto")}
                            <input
                                type="file"
                                accept="image/*"
                                onChange={handlePhotoUpload}
                                disabled={uploadingPhoto}
                                className="hidden"
                            />
                        </label>
                    </div>

                    {/* Forma de recebimento prevista */}
                    <PaymentMethodSelector
                        value={paymentMethod}
                        onChange={setPaymentMethod}
                        label={t("paymentMethodLabel")}
                        required
                    />

                    {/* Observação */}
                    <div className="space-y-2">
                        <label htmlFor={notesId} className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--cf-text-2)" }}>{t("notes")}</label>
                        <input id={notesId} value={notes} onChange={e => setNotes(e.target.value)}
                            placeholder={t("notesPlaceholder")}
                            className="w-full rounded-xl px-4 py-3 text-sm outline-none cursor-text"
                            style={{ background: "var(--cf-input)", border: "2px solid var(--cf-border)", color: "var(--cf-text)" }} />
                    </div>

                    <button onClick={submit} disabled={!canSave || saving}
                        className={`w-full py-3.5 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 transition-all ${canSave && !saving ? "cursor-pointer" : "cursor-not-allowed opacity-50"}`}
                        style={canSave && !saving
                            ? { background: "var(--pos)", color: "white" }
                            : { background: "var(--cf-input)", color: "var(--cf-text-2)" }}>
                        {saving
                            ? <><Loader2 size={15} className="animate-spin" /> {t("saving")}</>
                            : <><ShieldCheck size={15} /> {editing ? t("saveChanges") : t("createBill")}</>}
                    </button>
                    </>
                    )}
                </div>
            </div>

            {/* Modal de PIN para confirmar criação/edição */}
            <PinModal
                open={pinOpen}
                title={editing ? t("pinConfirmEditTitle") : t("pinConfirmCreateTitle")}
                subtitle={t("pinConfirmSaveSubtitle")}
                onClose={() => setPinOpen(false)}
                onSuccess={handlePinSuccess}
            />
        </div>
    );
}

// ─── Modal de configuração de alerta ─────────────────────────────────────────

function AlertSettingsModal({ open, alertDays, onClose, onSave }: {
    open: boolean; alertDays: number; onClose: () => void; onSave: (d: number) => void;
}) {
    const t = useTranslations("contasReceber.alertSettings");
    const tPin = useTranslations("common.pin");
    const [val, setVal] = useState(alertDays);
    useEffect(() => { if (open) setVal(alertDays); }, [open, alertDays]);
    if (!open) return null;

    return (
        <div className="fixed inset-0 z-[990] flex items-center justify-center p-4"
            style={{ background: "var(--overlay)", backdropFilter: "blur(8px)" }}>
            <div className="cf-card p-6 w-full max-w-sm" style={{ animation: "slideUp .3s cubic-bezier(.34,.1,.64,.88)" }}>
                <div className="flex items-start justify-between mb-5">
                    <div>
                        <h3 className="font-heading text-base font-bold" style={{ color: "var(--cf-text)" }}>
                            {t("title")}
                        </h3>
                        <p className="text-xs mt-1" style={{ color: "var(--cf-text-2)" }}>
                            {t("question")}
                        </p>
                    </div>
                    <button onClick={onClose} className="p-1.5 rounded-lg cursor-pointer" aria-label={tPin("close")}
                        style={{ background: "var(--cf-input)", color: "var(--cf-text-2)" }}>
                        <X size={16} />
                    </button>
                </div>

                {/* Slider visual */}
                <div className="mb-6">
                    <div className="flex items-center justify-between mb-3">
                        <span className="text-xs font-medium" style={{ color: "var(--cf-text-2)" }}>{t("oneDay")}</span>
                        <span className="font-heading text-2xl font-bold" style={{ color: "var(--cf-text)" }}>{t("dayShort", { days: val })}</span>
                        <span className="text-xs font-medium" style={{ color: "var(--cf-text-2)" }}>{t("thirtyDays")}</span>
                    </div>
                    <input type="range" min={1} max={30} value={val} onChange={e => setVal(Number(e.target.value))}
                        className="w-full cursor-pointer accent-green-500" />
                    <div className="grid grid-cols-5 gap-1.5 mt-3">
                        {[1, 3, 5, 7, 14].map(d => (
                            <button key={d} onClick={() => setVal(d)}
                                className="py-2 rounded-xl text-xs font-bold border-2 cursor-pointer transition-all"
                                style={val === d
                                    ? { background: "var(--pos)", borderColor: "transparent", color: "white" }
                                    : { background: "var(--cf-input)", borderColor: "var(--cf-border)", color: "var(--cf-text-2)" }}>
                                {t("dayShort", { days: d })}
                            </button>
                        ))}
                    </div>
                </div>

                {/* Preview do alerta */}
                <div className="rounded-xl px-4 py-3 mb-5 flex items-center gap-2.5"
                    style={{ background: "var(--pos-weak)", border: "1px solid var(--pos-weak)" }}>
                    <Bell size={15} style={{ color: "var(--pos)", flexShrink: 0 }} />
                    <p className="text-xs" style={{ color: "var(--pos)" }}>
                        {t.rich("preview", { count: val, strong: (c) => <strong>{c}</strong> })}
                    </p>
                </div>

                <div className="flex gap-2">
                    <button onClick={onClose} className="flex-1 py-3 rounded-xl text-sm font-semibold cursor-pointer"
                        style={{ border: "1px solid var(--cf-border)", color: "var(--cf-text-2)" }}>
                        {t("cancel")}
                    </button>
                    <button onClick={() => { onSave(val); onClose(); }}
                        className="flex-1 py-3 rounded-xl text-sm font-bold cursor-pointer"
                        style={{ background: "var(--pos)", color: "white" }}>
                        {t("save")}
                    </button>
                </div>
            </div>
        </div>
    );
}

// ─── Photo Gallery Modal ──────────────────────────────────────────────────────

function PhotoGalleryModal({ open, photos, onClose }: {
    open: boolean;
    photos: string[];
    onClose: () => void;
}) {
    const t = useTranslations("contasReceber.gallery");
    const tPin = useTranslations("common.pin");
    const [currentIndex, setCurrentIndex] = useState(0);
    const dialogRef = useRef<HTMLDivElement>(null);
    const previouslyFocused = useRef<HTMLElement | null>(null);

    useEffect(() => {
        if (open) setCurrentIndex(0);
    }, [open]);

    useEffect(() => {
        if (!open) return;

        previouslyFocused.current = document.activeElement as HTMLElement | null;
        const node = dialogRef.current;
        const first = node?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
        (first ?? node)?.focus();

        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                onClose();
                return;
            }
            if (e.key !== "Tab") return;
            const node = dialogRef.current;
            if (!node) return;
            const focusables = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
                (el) => el.offsetParent !== null
            );
            if (focusables.length === 0) {
                e.preventDefault();
                return;
            }
            const firstEl = focusables[0];
            const lastEl = focusables[focusables.length - 1];
            if (e.shiftKey && document.activeElement === firstEl) {
                e.preventDefault();
                lastEl.focus();
            } else if (!e.shiftKey && document.activeElement === lastEl) {
                e.preventDefault();
                firstEl.focus();
            }
        };
        document.addEventListener("keydown", onKeyDown);

        return () => {
            document.removeEventListener("keydown", onKeyDown);
            previouslyFocused.current?.focus?.();
        };
    }, [open, onClose]);

    if (!open || photos.length === 0) return null;

    const current = photos[currentIndex];
    const handlePrev = () => setCurrentIndex((prev) => (prev - 1 + photos.length) % photos.length);
    const handleNext = () => setCurrentIndex((prev) => (prev + 1) % photos.length);

    return (
        // Fechar no clique do backdrop é conveniência de mouse — Esc (tratado
        // acima) e o botão "Fechar" (aria-label) já cobrem teclado.
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
        <div className="fixed inset-0 z-[1000] flex items-center justify-center"
            style={{ background: "rgba(0,0,0,0.85)", backdropFilter: "blur(8px)" }}
            onClick={onClose}>
            {/* Só impede que o clique dentro do conteúdo se propague até o
                backdrop (que fecharia o modal) — não é uma interação em si. */}
            {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events */}
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-label={t("counterAria", { index: currentIndex + 1, total: photos.length })}
                tabIndex={-1}
                className="relative w-full h-full flex items-center justify-center p-4"
                onClick={(e) => e.stopPropagation()}>
                {/* Imagem principal */}
                <div className="relative max-w-4xl max-h-[80vh] w-full h-full flex items-center justify-center">
                    <img src={current} alt={t("photoAlt", { index: currentIndex + 1 })}
                        className="max-w-full max-h-full object-contain rounded-xl" />
                </div>

                {/* Navegação */}
                {photos.length > 1 && (
                    <>
                        <button onClick={handlePrev} aria-label={t("prev")}
                            className="absolute left-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full cursor-pointer transition-all hover:scale-110"
                            style={{ background: "rgba(255,255,255,0.1)", color: "white" }}>
                            <ChevronLeft size={24} />
                        </button>
                        <button onClick={handleNext} aria-label={t("next")}
                            className="absolute right-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full cursor-pointer transition-all hover:scale-110"
                            style={{ background: "rgba(255,255,255,0.1)", color: "white" }}>
                            <ChevronRight size={24} />
                        </button>
                    </>
                )}

                {/* Indicador de página */}
                <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-1 px-3 py-2 rounded-full"
                    style={{ background: "rgba(255,255,255,0.15)" }}>
                    <span className="text-sm text-white font-medium">
                        {currentIndex + 1} / {photos.length}
                    </span>
                </div>

                {/* Botão fechar */}
                <button onClick={onClose} aria-label={tPin("close")}
                    className="absolute top-4 right-4 p-2 rounded-lg cursor-pointer transition-all hover:scale-110"
                    style={{ background: "rgba(255,255,255,0.1)", color: "white" }}>
                    <X size={20} />
                </button>
            </div>
        </div>
    );
}

// ─── Modal de Baixa (Recebimento) ────────────────────────────────────────────

function ReceiveModal({ open, receivable, uid, onClose, onConfirm }: {
    open: boolean;
    receivable: Receivable | null;
    uid: string | null;
    onClose: () => void;
    onConfirm: (receivedAt: string, method: PaymentMethod) => Promise<void>;
}) {
    const t = useTranslations("contasReceber.receiveModal");
    const tPin = useTranslations("common.pin");
    const locale = useLocale();
    const [receivedAt, setReceivedAt] = useState(TODAY);
    const [method, setMethod] = useState<PaymentMethod | null>(null);
    const [pinOpen, setPinOpen] = useState(false);
    const [saving, setSaving] = useState(false);
    const [err, setErr] = useState("");
    const receivedAtId = useId();

    useEffect(() => {
        if (!open || !receivable) return;
        setReceivedAt(TODAY);
        setMethod((receivable.paymentMethod as PaymentMethod) ?? null);
        setPinOpen(false);
        setSaving(false);
        setErr("");
    }, [open, receivable]);

    if (!open || !receivable) return null;

    const canConfirm = method !== null && receivedAt !== "";

    async function handleOpenPin() {
        if (!canConfirm || !uid) return;
        const pinHash = await loadPinHash(uid);
        if (!pinHash) {
            setErr(tPin("notConfigured"));
            return;
        }
        setErr("");
        setPinOpen(true);
    }

    async function handlePinSuccess(pin: string) {
        if (!uid) return;
        const result = await verifyPin(uid, pin);
        if (result === "ok") {
            setPinOpen(false);
            setSaving(true);
            try {
                await onConfirm(receivedAt, method!);
                onClose();
            } catch (e: any) {
                setErr(e?.message ?? t("registerError"));
                setSaving(false);
            }
        } else if (result === "locked") {
            setPinOpen(false);
            setErr(tPin("lockedRetry"));
        } else if (result === "wrong") {
            const { locked } = getPinLockStatus();
            if (locked) {
                setPinOpen(false);
                setErr(tPin("lockedRetry"));
            } else {
                (window as any).__pinModalShake?.(tPin("wrong"));
            }
        } else if (result === "no_pin") {
            setPinOpen(false);
            setErr(tPin("notConfigured"));
        }
    }

    return (
        <>
        <div className="fixed inset-0 z-[990] flex items-end sm:items-center justify-center"
            style={{ background: "var(--overlay)", backdropFilter: "blur(8px)" }}>
            <div className="w-full sm:max-w-md sm:rounded-2xl rounded-t-3xl overflow-hidden"
                style={{ background: "var(--cf-card)", boxShadow: "0 25px 50px rgba(0,0,0,0.25)", animation: "slideUp .3s cubic-bezier(.34,.1,.64,.88)" }}>

                <div className="flex justify-center pt-3 pb-1 sm:hidden">
                    <div className="w-10 h-1.5 rounded-full" style={{ background: "var(--cf-border)" }} />
                </div>

                <div className="flex items-center justify-between px-5 py-4" style={{ borderBottom: "1px solid var(--cf-border)" }}>
                    <div>
                        <p className="font-heading text-base font-bold" style={{ color: "var(--cf-text)" }}>{t("title")}</p>
                        <p className="text-xs mt-1 font-medium truncate" style={{ color: "var(--cf-text-2)" }}>{t("summary", { title: receivable.title, amount: toBRL(receivable.amount, locale) })}</p>
                    </div>
                    <button onClick={() => !saving && onClose()} aria-label={tPin("close")} className="p-1.5 rounded-lg cursor-pointer"
                        style={{ background: "var(--cf-input)", color: "var(--cf-text-2)" }}>
                        <X size={16} />
                    </button>
                </div>

                <div className="px-5 pt-4 pb-6 space-y-4 overflow-y-auto" style={{ maxHeight: "80vh" }}>
                    {err && (
                        <div className="rounded-xl px-4 py-3 text-xs flex items-start gap-2"
                            style={{ background: "var(--neg-weak)", border: "1px solid var(--neg-weak)", color: "var(--neg)" }}>
                            <AlertTriangle size={13} />{err}
                        </div>
                    )}

                    {/* Data do recebimento */}
                    <div className="space-y-2">
                        <label htmlFor={receivedAtId} className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--cf-text-2)" }}>{t("receiveDate")}</label>
                        <input id={receivedAtId} type="date" value={receivedAt} onChange={e => setReceivedAt(e.target.value)}
                            className="w-full rounded-xl px-4 py-3 text-sm outline-none cursor-pointer"
                            style={{ background: "var(--cf-input)", border: "2px solid var(--cf-border)", color: "var(--cf-text)" }} />
                    </div>

                    {/* Forma de recebimento */}
                    <PaymentMethodSelector
                        value={method}
                        onChange={setMethod}
                        label={t("paymentMethodLabel")}
                        required
                    />

                    <button onClick={handleOpenPin} disabled={!canConfirm || saving}
                        className={`w-full py-3.5 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 transition-all ${canConfirm && !saving ? "cursor-pointer" : "cursor-not-allowed opacity-50"}`}
                        style={canConfirm && !saving
                            ? { background: "var(--pos)", color: "white" }
                            : { background: "var(--cf-input)", color: "var(--cf-text-2)" }}>
                        {saving
                            ? <><Loader2 size={15} className="animate-spin" /> {t("registering")}</>
                            : <><ShieldCheck size={15} /> {t("confirm")}</>}
                    </button>
                </div>
            </div>
        </div>
        <PinModal
            open={pinOpen}
            title={t("pinTitle")}
            subtitle={t("pinSubtitle")}
            onClose={() => setPinOpen(false)}
            onSuccess={handlePinSuccess}
        />
        </>
    );
}

// ─── Receivable Card ──────────────────────────────────────────────────────────

function ReceivableCard({ receivable, alertDays, isPro, onEdit, onDelete, onOpenReceiveModal, onSendCharge, hasBoleto, canIssueBoleto, onIssueBoleto, onOpenBoletos }: {
    receivable: Receivable & { _status: ReceivableStatus };
    alertDays: number;
    isPro: boolean;
    onEdit: () => void;
    onDelete: () => void;
    onOpenReceiveModal: () => void;
    /** Reenvia o aviso de cobrança por e-mail (Pro). */
    onSendCharge: () => Promise<void>;
    /** Já existe boleto (Banco Inter) ligado a esta conta. */
    hasBoleto: boolean;
    /** Pode emitir boleto agora (Pro, em aberto e sem boleto vigente). */
    canIssueBoleto: boolean;
    onIssueBoleto: () => void;
    onOpenBoletos: () => void;
}) {
    const [sendingCharge, setSendingCharge] = useState(false);
    const t = useTranslations("contasReceber.card");
    const tBol = useTranslations("contasReceber.boletos.row");
    const tStatus = useTranslations("contasReceber.status");
    const locale = useLocale();
    const [showPhotos, setShowPhotos] = useState(false);
    const days = daysUntil(receivable.dueDate);
    const status: ReceivableStatus = receivable._status;
    const meta = STATUS_META[status];
    const catMeta = getCatMeta(receivable.category);
    const CatIcon = catMeta.icon;
    const isUrgent = status !== ("recebido" as const) && days >= 0 && days <= alertDays;
    const isOverdue = status === ("atrasado" as const);

    return (
        <div className="cf-card overflow-hidden transition-all hover:shadow-md"
            style={{ borderColor: isOverdue ? "var(--neg-weak)" : isUrgent ? "var(--warn-weak)" : "var(--cf-border)" }}>
            {/* Barra colorida por categoria */}
            <div className="h-1" style={{ background: catMeta.color }} />

            <div className="p-4 sm:p-5">
                <div className="flex items-start gap-3">
                    {/* Ícone */}
                    <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 mt-0.5"
                        style={{ background: catMeta.color + "18" }}>
                        <CatIcon size={18} style={{ color: catMeta.color }} />
                    </div>

                    <div className="flex-1 min-w-0">
                        {/* Título + valor */}
                        <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                                <p className="font-heading text-sm font-bold truncate" style={{ color: "var(--cf-text)" }}>
                                    {receivable.title}
                                </p>
                                {receivable.partyDoc && (
                                    <p className="text-xs font-mono truncate mt-0.5" style={{ color: "var(--cf-text-3)" }}>
                                        {formatDoc(receivable.partyDoc)}
                                    </p>
                                )}
                                <div className="flex items-center gap-2 mt-1 flex-wrap">
                                    <span className="text-xs font-medium px-2 py-0.5 rounded-full"
                                        style={{ background: meta.bg, color: meta.color, border: `1px solid ${meta.border}` }}>
                                        {tStatus(status)}
                                    </span>
                                    {receivable.seriesId && receivable.installmentCount && (
                                        <span className="flex items-center gap-1 text-xs" style={{ color: "var(--cf-text-3)" }}>
                                            <Repeat size={10} /> {t("installment", { index: receivable.installmentIndex ?? 0, count: receivable.installmentCount })}
                                        </span>
                                    )}
                                    {receivable?.photos?.length > 0 && (
                                        <span
                                            onClick={() => setShowPhotos(true)}
                                            onKeyDown={(e) => {
                                                if (e.key === "Enter" || e.key === " ") {
                                                    e.preventDefault();
                                                    setShowPhotos(true);
                                                }
                                            }}
                                            role="button"
                                            tabIndex={0}
                                            aria-label={t("viewPhotos", { count: receivable.photos.length })}
                                            className="nxfi-clickable-focus flex items-center gap-1 text-xs px-2 py-0.5 rounded-full cursor-pointer transition-all hover:opacity-80"
                                            style={{ background: "var(--pos-weak)", color: "var(--pos)" }}>
                                            <ImageIcon size={10} /> {t("photoCount", { count: receivable.photos.length })}
                                        </span>
                                    )}
                                </div>
                            </div>
                            <span className="font-heading font-bold text-base shrink-0 mono"
                                style={{ color: isOverdue ? "var(--neg)" : "var(--cf-text)" }}>
                                {toBRL(receivable.amount, locale)}
                            </span>
                        </div>

                        {/* Prazo */}
                        <div className="flex items-center gap-1.5 mt-2.5">
                            <CalendarClock size={13}
                                style={{ color: isOverdue ? "var(--neg)" : isUrgent ? "var(--warn)" : "var(--cf-text-3)" }} />
                            <span className="text-xs font-medium"
                                style={{ color: isOverdue ? "var(--neg)" : isUrgent ? "var(--warn)" : "var(--cf-text-2)" }}>
                                {status === ("recebido" as const)
                                    ? t("receivedOn", { date: receivable.receivedAt ? labelDate(receivable.receivedAt, locale) : "—" })
                                    : isOverdue
                                        ? t("overdueBy", { count: Math.abs(days), date: labelDate(receivable.dueDate, locale) })
                                        : days === 0
                                            ? t("dueToday", { date: labelDate(receivable.dueDate, locale) })
                                            : t("dueIn", { count: days, date: labelDate(receivable.dueDate, locale) })}
                            </span>
                            {isUrgent && (
                                <span className="ml-1 text-xs font-bold px-1.5 py-0.5 rounded-full animate-pulse"
                                    style={{ background: "var(--warn-weak)", color: "var(--warn)" }}>!</span>
                            )}
                        </div>

                        {/* Badges de origem de pagamento */}
                        {(receivable.paymentMethod || receivable.paidPaymentMethod) && (
                            <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                                {receivable.paidPaymentMethod ? (
                                    <>
                                        {receivable.paymentMethod && receivable.paymentMethod !== receivable.paidPaymentMethod && (
                                            <PaymentMethodBadge method={receivable.paymentMethod as PaymentMethod} prefix={t("prevMethod")} small />
                                        )}
                                        <PaymentMethodBadge method={receivable.paidPaymentMethod as PaymentMethod} prefix={t("receivedMethod")} small />
                                    </>
                                ) : receivable.paymentMethod && (
                                    <PaymentMethodBadge method={receivable.paymentMethod as PaymentMethod} prefix={t("prevMethod")} small />
                                )}
                            </div>
                        )}

                        {status !== ("recebido" as const) && (receivable.amountReceived ?? 0) > 0 && (
                            <p className="text-xs mt-1.5 font-medium" style={{ color: "var(--warn)" }}>
                                {t("partialReceived", {
                                    paid: toBRL(receivable.amountReceived ?? 0, locale),
                                    total: toBRL(receivable.amount, locale),
                                    remaining: toBRL(Math.round((receivable.amount - (receivable.amountReceived ?? 0)) * 100) / 100, locale),
                                })}
                            </p>
                        )}

                        {receivable.notes && (
                            <p className="text-xs mt-1.5 truncate" style={{ color: "var(--cf-text-3)" }}>📝 {receivable.notes}</p>
                        )}

                        {/* Multa/juros configurados + valor atualizado se vencida */}
                        {status !== ("recebido" as const) && ((receivable.fineRate ?? 0) > 0 || (receivable.interestRate ?? 0) > 0) && (() => {
                            const late = Math.max(0, -days);
                            // Com recebimento parcial, multa/juros incidem só sobre o saldo em aberto (igual ao e-mail).
                            const open = Math.round((receivable.amount - (receivable.amountReceived ?? 0)) * 100) / 100;
                            const pen = chargeWithPenalties(open, receivable.fineRate ?? 0, receivable.interestRate ?? 0, late);
                            return (
                                <p className="text-xs mt-1.5" style={{ color: late > 0 ? "var(--neg)" : "var(--cf-text-3)" }}>
                                    {t("penalties", { fine: receivable.fineRate ?? 0, interest: receivable.interestRate ?? 0 })}
                                    {late > 0 && ` · ${t("updatedAmount", { amount: toBRL(pen.total, locale) })}`}
                                </p>
                            );
                        })()}

                        {receivable.autoReminder && status !== ("recebido" as const) && (
                            <p className="text-[11px] mt-1.5 flex items-center gap-1" style={{ color: "var(--cf-text-3)" }}>
                                <Bell size={11} /> {t("reminderOn")}
                            </p>
                        )}
                        {receivable.chargeEmailSentAt && (
                            <p className="text-[11px] mt-1.5 flex items-center gap-1" style={{ color: "var(--cf-text-3)" }}>
                                <Mail size={11} />
                                {t("chargeSent", {
                                    date: new Date(receivable.chargeEmailSentAt).toLocaleString(locale, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }),
                                    email: receivable.chargeEmailLastTo ?? "",
                                })}
                            </p>
                        )}
                        {isPro && (hasBoleto || canIssueBoleto) && (
                            <div className="mt-2 flex items-center gap-2 flex-wrap">
                                {hasBoleto && (
                                    <button type="button" onClick={onOpenBoletos} title={tBol("issuedHint")} className="cursor-pointer">
                                        <Pill tone="info"><Barcode size={11} aria-hidden="true" /> {tBol("issued")}</Pill>
                                    </button>
                                )}
                                {canIssueBoleto && (
                                    <button type="button" onClick={onIssueBoleto}
                                        className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-lg cursor-pointer"
                                        style={{ border: "1px solid var(--brand)", color: "var(--brand)", background: "transparent" }}>
                                        <Barcode size={12} aria-hidden="true" /> {tBol("issue")}
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                </div>

                {/* Ações */}
                <div className="flex items-center gap-2 mt-4 pt-3" style={{ borderTop: "1px solid var(--cf-border)" }}>
                    {status !== ("recebido" as const) ? (
                        <button onClick={onOpenReceiveModal}
                            className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-bold cursor-pointer transition-all"
                            style={{ background: "var(--pos)", color: "white" }}>
                            <CheckCircle2 size={13} />
                            {t("markReceived")}
                        </button>
                    ) : (
                        <div className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-bold"
                            style={{ background: "var(--pos-weak)", color: "var(--pos)" }}>
                            <Check size={13} /> {t("received")}
                        </div>
                    )}
                    {isPro && status !== ("recebido" as const) && receivable.partyEmail && (
                        <button
                            onClick={async () => { if (sendingCharge) return; setSendingCharge(true); try { await onSendCharge(); } finally { setSendingCharge(false); } }}
                            disabled={sendingCharge}
                            className="p-2 rounded-xl cursor-pointer disabled:cursor-wait"
                            aria-label={t("sendCharge")} title={t("sendCharge")}
                            style={{ background: "var(--cf-input)", color: "var(--brand)" }}>
                            {sendingCharge ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                        </button>
                    )}
                    <button onClick={onEdit} className="p-2 rounded-xl cursor-pointer" aria-label={t("edit")}
                        style={{ background: "var(--cf-input)", color: "var(--cf-text-2)" }}>
                        <Edit3 size={14} />
                    </button>
                    <button onClick={onDelete} className="p-2 rounded-xl cursor-pointer" aria-label={t("delete")}
                        style={{ background: "var(--cf-input)", color: "var(--cf-text-2)" }}>
                        <Trash2 size={14} />
                    </button>
                </div>

                <AuditTrail record={receivable} settleLabel={t("settleLabel")} />
            </div>
            <PhotoGalleryModal open={showPhotos} photos={receivable?.photos ?? []} onClose={() => setShowPhotos(false)} />
        </div>
    );
}

// ─── Toast Stack ──────────────────────────────────────────────────────────────

function ToastStack({ toasts }: { toasts: ToastItem[] }) {
    if (toasts.length === 0) return null;
    const colors: Record<ToastItem["type"], string> = {
        ok: "var(--pos)",
        err: "var(--neg)",
        warn: "var(--warn)",
    };
    return (
        <div className="fixed top-4 right-4 z-[9999] flex flex-col gap-2 pointer-events-none">
            {toasts.map(t => (
                <div key={t.id} className="px-4 py-3 rounded-xl flex items-center gap-2 shadow-xl text-sm font-semibold text-white pointer-events-auto"
                    style={{ background: colors[t.type], animation: "slideUp .3s ease" }}>
                    {t.type === "ok" && <Check size={15} />}
                    {t.type === "err" && <AlertTriangle size={15} />}
                    {t.type === "warn" && <Bell size={15} />}
                    {t.msg}
                </div>
            ))}
        </div>
    );
}

// ─── Página principal ─────────────────────────────────────────────────────────

export default function ContasReceberPage() {
    const t = useTranslations("contasReceber");
    const tPin = useTranslations("common.pin");
    const tNav = useTranslations("nav");
    const locale = useLocale();
    const [uid, setUid] = useState<string | null>(null);
    // uid do login atual — usado para o PIN (pessoal) e para o selo de autoria,
    // separado de `uid`, que é o dono dos dados (pode ser outra conta).
    const [authUid, setAuthUid] = useState<string | null>(null);
    const [userName, setUserName] = useState("");
    const [userEmail, setUserEmail] = useState("");
    const [receivables, setReceivables] = useState<Receivable[]>([]);
    const [pageState, setPageState] = useState<"loading" | "ready" | "error" | "blocked">("loading");
    const [errMsg, setErrMsg] = useState("");

    const [modal, setModal] = useState(false);
    const [editing, setEditing] = useState<Receivable | null>(null);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [termsOpen, setTermsOpen] = useState(false);

    // Deletion states
    const [confirmId, setConfirmId] = useState<string | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [pinOpenDelete, setPinOpenDelete] = useState(false);

    // Séries "numeral" (parcelas)
    const [seriesEdit, setSeriesEdit] = useState<{ base: Receivable; data: ReceivableInput } | null>(null);
    const [seriesBusy, setSeriesBusy] = useState(false);
    const [seriesDelete, setSeriesDelete] = useState<Receivable | null>(null);
    const [deleteScope, setDeleteScope] = useState<SeriesScope>("one");

    // Receive states
    const [receiveModalOpen, setReceiveModalOpen] = useState(false);
    const [receiveTarget, setReceiveTarget] = useState<Receivable | null>(null);

    const [alertDays, setAlertDays] = useState(5);
    const [search, setSearch] = useState("");
    const [filterStatus, setFilterStatus] = useState<"todos" | ReceivableStatus>("todos");
    const [filterCategory, setFilterCategory] = useState("todas");
    // Mês em foco = seletor global da Navbar (usePeriod). A lista e os KPIs
    // são filtrados por vencimento dentro do período — mês (padrão) ou o ano
    // inteiro do mês selecionado, via toggle Mensal/Anual (mesmo padrão do
    // toggle da tela de Relatórios).
    const { monthKey, label: navbarMonthLabel, refDate } = usePeriod();
    const [filterPeriod, setFilterPeriod] = useState<"mes" | "ano">("mes");
    const isAnnual = filterPeriod === "ano";
    const periodLabel = isAnnual ? t("periodLabel.year", { year: refDate.getFullYear() }) : navbarMonthLabel;

    // Toast com suporte a múltiplos simultâneos
    const { toasts, show: showToast } = useToast();

    // Cobrança por e-mail é do plano Pro (o servidor confere de novo).
    const sub = useSubscription();
    const isPro = isProAccess(sub);

    // Boletos do Banco Inter (aba "Boletos"): leitura em tempo real, só Pro.
    const [tab, setTab] = useState<"contas" | "boletos">("contas");
    const [focusReceivableId, setFocusReceivableId] = useState("");
    const [emitOpen, setEmitOpen] = useState(false);
    const [emitTarget, setEmitTarget] = useState<Receivable | null>(null);
    const { boletos, loading: boletosLoading, error: boletosError } = useBoletos(uid, isPro);
    const boletosEstadoAtual = useBoletosEstado(uid, isPro);
    const idsComBoleto = useMemo(() => new Set(boletos.map(b => b.receivableId).filter(Boolean) as string[]), [boletos]);

    // Cliente vinculado guarda o endereço para a próxima emissão. Não toca em
    // `boleto`/`ultimoBoletoId` (só o servidor grava; ver firestore.rules).
    async function saveBoletoAddress(receivableId: string, endereco: PagadorEndereco) {
        if (!uid) return;
        const [{ getFirebase }, { doc, updateDoc }] = await Promise.all([
            import("@/lib/firebase"),
            import("firebase/firestore"),
        ]);
        const { db } = await getFirebase();
        await updateDoc(doc(db, "users", uid, "receivables", receivableId), {
            partyAddress: endereco, ...stampUpdate({ uid: authUid ?? uid, name: userName }),
        });
    }

    async function sendChargeEmail(receivableId: string): Promise<boolean> {
        try {
            const res = await authedFetch("/api/receivables/charge-email", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ receivableId }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) { showToast(json.error || t("toast.chargeEmailError"), "err"); return false; }
            showToast(t("toast.chargeEmailSent", { email: json.to ?? "" }));
            return true;
        } catch (e) {
            showToast((e as Error)?.message || t("toast.chargeEmailError"), "err");
            return false;
        }
    }

    // Carrega alertDays do localStorage
    useEffect(() => {
        const saved = localStorage.getItem("nexusfi:alertDaysReceivable");
        if (saved) setAlertDays(Number(saved));
    }, []);

    const saveAlertDays = (d: number) => {
        setAlertDays(d);
        localStorage.setItem("nexusfi:alertDaysReceivable", String(d));
        showToast(t("toast.alertsConfigured", { count: d }));
    };

    // Auth + Firestore realtime
    useEffect(() => {
        let snapUnsub: (() => void) | undefined;
        let authUnsub: (() => void) | undefined;
        (async () => {
            try {
                const [{ getFirebase }, { onAuthStateChanged }, { collection, query, orderBy, onSnapshot }] =
                    await Promise.all([
                        import("@/lib/firebase"),
                        import("firebase/auth"),
                        import("firebase/firestore"),
                    ]);
                const { auth, db } = await getFirebase();
                authUnsub = onAuthStateChanged(auth, async u => {
                    if (!u) { window.location.href = "/login"; return; }

                    // Resolve de quem são os dados que este login deve ver:
                    // o próprio uid (dono) ou o do dono da conta (membro
                    // convidado) — ver lib/accountScope.ts. Membro sem
                    // "contasReceber" liberado nem chega a assinar a
                    // coleção abaixo.
                    const { resolveAccountScope, hasPermission } = await import("@/lib/accountScope");
                    const scope = await resolveAccountScope(db, u.uid);
                    if (!hasPermission(scope, "contasReceber")) { setPageState("blocked"); return; }
                    const ownerUid = scope.ownerUid;

                    setUid(ownerUid);
                    setAuthUid(u.uid);
                    setUserName(u.displayName ?? u.email ?? "");
                    setUserEmail(u.email ?? "");
                    snapUnsub?.();
                    snapUnsub = onSnapshot(
                        query(collection(db, "users", ownerUid, "receivables"), orderBy("createdAt", "desc")),
                        snap => { setReceivables(snap.docs.map(d => ({ id: d.id, ...d.data() } as Receivable))); setPageState("ready"); },
                        err => { setErrMsg(`${err.message} (${err.code})`); setPageState("error"); }
                    );
                });
            } catch (e: any) { setErrMsg(e.message); setPageState("error"); }
        })();
        return () => { authUnsub?.(); snapUnsub?.(); };
    }, []);

    // ── Toast de alerta ao entrar na página ───────────────────────────────────
    // Dispara uma única vez quando os dados carregam
    const alertsShownRef = useRef(false);
    useEffect(() => {
        if (pageState !== "ready" || alertsShownRef.current) return;
        alertsShownRef.current = true;

        const alertDaysCurrent = Number(localStorage.getItem("nexusfi:alertDaysReceivable")) || 5;

        const overdue = receivables.filter(r => r.status !== ("recebido" as const) && daysUntil(r.dueDate) < 0);
        const soon = receivables.filter(r => {
            if (r.status === ("recebido" as const)) return false;
            const d = daysUntil(r.dueDate);
            return d >= 0 && d <= alertDaysCurrent;
        });

        setTimeout(() => {
            if (overdue.length > 0) {
                showToast(t("toast.overdueOnLoad", { count: overdue.length }), "err");
            }
            if (soon.length > 0) {
                setTimeout(() => {
                    showToast(t("toast.dueSoonOnLoad", { count: soon.length, days: alertDaysCurrent }), "warn");
                }, 600);
            }
        }, 800);
    }, [pageState]);

    // ── Logout ─────────────────────────────────────────────────────────────────
    async function handleLogout() {
        const { getFirebase } = await import("@/lib/firebase");
        const { signOut } = await import("firebase/auth");
        const { auth } = await getFirebase();
        await signOut(auth);
        window.location.href = "/login";
    }

    // ── Salvar cobrança ────────────────────────────────────────────────────────
    async function handleSave(data: ReceivableInput, opts: { sendChargeEmail: boolean } = { sendChargeEmail: false }) {
        if (!uid) throw new Error(tPin("notConfigured"));
        const [{ getFirebase }, { doc, updateDoc, collection, addDoc, writeBatch }] = await Promise.all([
            import("@/lib/firebase"),
            import("firebase/firestore"),
        ]);
        const { db } = await getFirebase();
        const actor = { uid: authUid ?? uid, name: userName };

        // ── Série "numeral" nova: N documentos, um por mês ──────────────────────
        if (!editing && data.recurrence === "numeral") {
            const n = Math.min(60, Math.max(2, Math.round(data.installmentCount || 2)));
            const seriesId = (crypto as Crypto).randomUUID();
            const batch = writeBatch(db);
            let firstId = "";
            for (let i = 0; i < n; i++) {
                const ref = doc(collection(db, "users", uid, "receivables"));
                if (i === 0) firstId = ref.id;
                const parcela = Object.fromEntries(
                    Object.entries({
                        ...data,
                        userId: uid,
                        recurrence: "numeral",
                        status: "pendente",
                        seriesId,
                        installmentIndex: i + 1,
                        installmentCount: n,
                        dueDate: addMonthsClamped(data.dueDate, i),
                        receivedAt: undefined,
                        paidPaymentMethod: undefined,
                        createdAt: Date.now(),
                        ...stampCreate(actor),
                    }).filter(([, v]) => v !== undefined)
                );
                batch.set(ref, parcela);
            }
            await batch.commit();
            const last = addMonthsClamped(data.dueDate, n - 1);
            showToast(t("toast.installmentsCreated", { count: n, from: monthLabel(data.dueDate), to: monthLabel(last) }));
            // Série: o aviso vai só da 1ª parcela (as demais podem ser enviadas pelo card).
            if (opts.sendChargeEmail && firstId) await sendChargeEmail(firstId);
            return;
        }

        // ── Cobrança única (ou edição de uma parcela) ──────────────────────────
        // Cobrança que já nasce/fica "recebida" precisa de data e forma do
        // recebimento pro espelho no Fluxo de Caixa.
        const isReceived = data.status === "recebido";
        const receivedAt = isReceived ? (data.receivedAt || TODAY) : data.receivedAt;
        const paidPaymentMethod = isReceived
            ? (data.paidPaymentMethod || data.paymentMethod)
            : data.paidPaymentMethod;

        const clean = Object.fromEntries(
            Object.entries({ ...data, userId: uid, receivedAt, paidPaymentMethod })
                .filter(([, v]) => v !== undefined)
        );
        if (data.recurrence !== "numeral") delete (clean as Record<string, unknown>).installmentCount;

        // Reabrir uma cobrança que estava recebida zera o acumulado de baixas do
        // extrato, senão ela reapareceria como "recebida parcialmente".
        const reopened = !!editing && editing.status === "recebido" && data.status !== "recebido";
        const amountReceived = reopened ? 0 : editing?.amountReceived;

        let receivableId: string;
        if (editing) {
            await updateDoc(doc(db, "users", uid, "receivables", editing.id), {
                ...clean, ...(reopened ? { amountReceived: 0 } : {}), ...stampUpdate(actor),
            } as any);
            receivableId = editing.id;
            showToast(t("toast.billUpdated"));
        } else {
            const ref = await addDoc(collection(db, "users", uid, "receivables"), { ...clean, createdAt: Date.now(), ...stampCreate(actor) });
            receivableId = ref.id;
            showToast(t("toast.billCreated"));
        }

        // Reflete no Fluxo de Caixa: com status "recebido" cria/atualiza a
        // entrada espelho; com qualquer outro status, remove se existir.
        await syncReceivableCashflow(db, uid, {
            id: receivableId,
            title: data.title,
            amount: data.amount,
            dueDate: data.dueDate,
            category: data.category,
            status: data.status,
            recurrence: data.recurrence,
            installmentIndex: editing?.installmentIndex,
            installmentCount: editing?.installmentCount,
            receivedAt: receivedAt as string | undefined,
            paidPaymentMethod: paidPaymentMethod as string | undefined,
            amountReceived,
        });

        // Cobrança ainda não recebida → procura entradas do Fluxo de Caixa
        // (extrato importado, por exemplo) que batem com o título/cliente ATUAL
        // e ainda não foram vinculadas a nada: corrigir o nome dá baixa
        // retroativa, sem precisar reimportar.
        if (data.status !== "recebido") {
            await autoSettleReceivableFromCashflow(db, uid, {
                id: receivableId,
                title: data.title,
                partyName: data.partyName,
                amount: data.amount,
                amountReceived,
            }, actor);
        }

        if (opts.sendChargeEmail) await sendChargeEmail(receivableId);

        if (editing?.seriesId) setSeriesEdit({ base: editing, data });
    }

    // ── Propaga a edição de uma parcela pras próximas não recebidas da série ──
    async function applySeriesEdit(scope: SeriesScope) {
        if (!seriesEdit || !uid) { setSeriesEdit(null); return; }
        if (scope === "one") { setSeriesEdit(null); return; }
        setSeriesBusy(true);
        try {
            const { base, data } = seriesEdit;
            const [{ getFirebase }, { collection, query, where, getDocs, writeBatch }] = await Promise.all([
                import("@/lib/firebase"),
                import("firebase/firestore"),
            ]);
            const { db } = await getFirebase();
            const snap = await getDocs(
                query(collection(db, "users", uid, "receivables"), where("seriesId", "==", base.seriesId))
            );
            const actor = { uid: authUid ?? uid, name: userName };
            const batch = writeBatch(db);
            let count = 0;
            snap.docs.forEach((d) => {
                const r = d.data() as Receivable;
                if ((r.installmentIndex ?? 0) <= (base.installmentIndex ?? 0)) return;
                if (r.status === "recebido") return;
                batch.update(d.ref, {
                    title: data.title,
                    amount: data.amount,
                    category: data.category,
                    notes: data.notes,
                    paymentMethod: data.paymentMethod ?? null,
                    // Dados de cobrança (só vêm preenchidos quando quem editou é Pro).
                    ...Object.fromEntries(
                        Object.entries({
                            partyName: data.partyName, partyDoc: data.partyDoc,
                            partyEmail: data.partyEmail, partyPhone: data.partyPhone,
                            fineRate: data.fineRate, interestRate: data.interestRate,
                            pixKeyType: data.pixKeyType, pixKey: data.pixKey, autoReminder: data.autoReminder,
                        }).filter(([, v]) => v !== undefined)
                    ),
                    ...stampUpdate(actor),
                });
                count++;
            });
            if (count) await batch.commit();
            showToast(count ? t("toast.futureInstallmentsUpdated", { count }) : t("toast.noFutureInstallments"));
        } catch (e: any) {
            showToast(e?.message ?? t("toast.seriesUpdateError"), "err");
        } finally {
            setSeriesBusy(false);
            setSeriesEdit(null);
        }
    }

    // ── Marcar como recebido + lançar no cashflow ──────────────────────────────
    async function handleReceive(receivedAt: string, method: PaymentMethod) {
        if (!uid || !receiveTarget) return;
        const [{ getFirebase }, { doc, updateDoc }] = await Promise.all([
            import("@/lib/firebase"),
            import("firebase/firestore"),
        ]);
        const { db } = await getFirebase();

        const actor = { uid: authUid ?? uid, name: userName };

        await updateDoc(doc(db, "users", uid, "receivables", receiveTarget.id), {
            status: "recebido",
            receivedAt,
            paidPaymentMethod: method,
            ...stampSettle(actor),
        });

        // Espelho no Fluxo de Caixa (idempotente — não duplica se já existir).
        await syncReceivableCashflow(db, uid, {
            ...receiveTarget,
            status: "recebido",
            receivedAt,
            paidPaymentMethod: method,
        });

        showToast(t("toast.receivedPosted"));
        setReceiveModalOpen(false);
        setReceiveTarget(null);
    }

    // ── Excluir cobrança ───────────────────────────────────────────────────────
    // Parcela de série abre o diálogo de escopo antes do PIN.
    function onDeleteRequested(r: Receivable) {
        if (r.seriesId) setSeriesDelete(r);
        else startDelete(r.id, "one");
    }

    async function startDelete(id: string, scope: SeriesScope) {
        if (!uid) return;
        const pinHash = await loadPinHash(authUid ?? uid);
        if (!pinHash) {
            showToast(tPin("notConfigured"), "err");
            return;
        }
        setDeleteScope(scope);
        setConfirmId(id);
        setSeriesDelete(null);
        setPinOpenDelete(true);
    }

    async function handlePinDeleteSuccess(pin: string) {
        if (!uid || !confirmId) return;
        const result = await verifyPin(authUid ?? uid, pin);
        if (result === "ok") {
            setPinOpenDelete(false);
            setDeleting(true);
            try {
                const [{ getFirebase }, { doc, deleteDoc, collection, query, where, getDocs, writeBatch }] = await Promise.all([
                    import("@/lib/firebase"),
                    import("firebase/firestore"),
                ]);
                const { db } = await getFirebase();
                const target = receivables.find((r) => r.id === confirmId);

                if (deleteScope === "forward" && target?.seriesId) {
                    const snap = await getDocs(
                        query(collection(db, "users", uid, "receivables"), where("seriesId", "==", target.seriesId))
                    );
                    const alvo = snap.docs.filter((d) => {
                        const r = d.data() as Receivable;
                        return (r.installmentIndex ?? 0) >= (target.installmentIndex ?? 0) && r.status !== "recebido";
                    });
                    const batch = writeBatch(db);
                    alvo.forEach((d) => batch.delete(d.ref));
                    await batch.commit();
                    showToast(t("toast.installmentsRemoved", { count: alvo.length }));
                } else {
                    await deleteDoc(doc(db, "users", uid, "receivables", confirmId));
                    // Remove a entrada espelho no Fluxo de Caixa, se a cobrança
                    // já tinha sido recebida.
                    await syncReceivableCashflow(db, uid, { id: confirmId, status: "removido" });
                    showToast(t("toast.billRemoved"));
                }
                setConfirmId(null);
                setDeleteScope("one");
            } catch (e: any) {
                showToast(e.message, "err");
            } finally {
                setDeleting(false);
            }
        } else if (result === "locked") {
            setPinOpenDelete(false);
            showToast(tPin("lockedRetry"), "err");
        } else if (result === "wrong") {
            const { locked } = getPinLockStatus();
            if (locked) {
                setPinOpenDelete(false);
                showToast(tPin("lockedRetry"), "err");
            } else {
                (window as any).__pinModalShake?.(tPin("wrong"));
            }
        } else if (result === "no_pin") {
            setPinOpenDelete(false);
            showToast(tPin("notConfigured"), "err");
        }
    }

    // ── Dados derivados ────────────────────────────────────────────────────────

    const enriched = useMemo((): (Receivable & { _status: ReceivableStatus })[] =>
        receivables.map(r => ({ ...r, _status: computeStatus(r) })),
        [receivables]);

    // Vencimento dentro do período em foco — mês (monthKey) ou o ano inteiro
    // do mês selecionado, conforme o toggle Mensal/Anual.
    const inPeriod = useCallback((dueDate: string) =>
        isAnnual
            ? (dueDate ?? "").slice(0, 4) === String(refDate.getFullYear())
            : (dueDate ?? "").slice(0, 7) === monthKey,
        [isAnnual, monthKey, refDate]);

    const filtered = useMemo(() => {
        const q = search.toLowerCase();
        return enriched.filter(r => {
            if (!inPeriod(r.dueDate)) return false;
            if (filterStatus !== "todos" && r._status !== filterStatus) return false;
            if (filterCategory !== "todas" && r.category !== filterCategory) return false;
            if (q && !r.title.toLowerCase().includes(q) && !r.notes.toLowerCase().includes(q)
                && !(r.partyName ?? "").toLowerCase().includes(q)) return false;
            return true;
        });
    }, [enriched, filterStatus, filterCategory, search, inPeriod]);

    // Agrupa em seções ordenadas por prioridade
    const sections = useMemo(() => [
        { key: "atrasado", color: "var(--neg)", receivables: filtered.filter(r => r._status === ("atrasado" as const)) },
        { key: "pendente", color: "var(--warn)", receivables: filtered.filter(r => r._status === ("pendente" as const)) },
        { key: "agendado", color: "var(--brand)", receivables: filtered.filter(r => r._status === ("agendado" as const)) },
        { key: "recebido", color: "var(--pos)", receivables: filtered.filter(r => r._status === ("recebido" as const)) },
    ].filter(s => s.receivables.length > 0), [filtered]);

    // KPIs — resultado do período em foco (mês ou ano), não o total histórico.
    const kpis = useMemo(() => {
        const periodReceivables = enriched.filter(r => inPeriod(r.dueDate));
        const notReceived = periodReceivables.filter(r => r._status !== ("recebido" as const));
        return {
            aReceber: notReceived.reduce((s, r) => s + r.amount, 0),
            atrasado: periodReceivables.filter(r => r._status === ("atrasado" as const)).reduce((s, r) => s + r.amount, 0),
            recebido: periodReceivables.filter(r => r._status === ("recebido" as const)).reduce((s, r) => s + r.amount, 0),
            alert: periodReceivables.filter(r => {
                if (r._status === ("recebido" as const)) return false;
                const d = daysUntil(r.dueDate);
                return d >= 0 && d <= alertDays;
            }).length,
            aguardando: periodReceivables.filter(r => r._status === ("pendente" as const) || r._status === ("agendado" as const)).reduce((s, r) => s + r.amount, 0),
            totalAguardando: periodReceivables.filter(r => r._status === ("pendente" as const) || r._status === ("agendado" as const)).length,
            totalNotReceived: notReceived.length,
            totalOverdue: periodReceivables.filter(r => r._status === ("atrasado" as const)).length,
            totalReceived: periodReceivables.filter(r => r._status === ("recebido" as const)).length,
        };
    }, [enriched, alertDays, inPeriod]);

    // Prazo médio de recebimento — do período em foco e de todo o histórico.
    const terms = useMemo(() => {
        const rows = enriched.map(r => ({ ...r, status: r._status }));
        return {
            period: computeReceivingTerms(rows.filter(r => inPeriod(r.dueDate)), TODAY),
            all: computeReceivingTerms(rows, TODAY),
        };
    }, [enriched, inPeriod]);

    // ── Loading / Error ────────────────────────────────────────────────────────

    if (pageState === "blocked") return <AccessDenied category={tNav("items.contasReceber")} />;

    if (pageState === "loading") return <PageLoader background="var(--cf-bg)" />;

    if (pageState === "error") return (
        <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-6 text-center" style={{ background: "var(--cf-bg)" }}>
            <p className="font-heading text-lg font-bold" style={{ color: "var(--neg)" }}>{t("error.connect")}</p>
            <p className="text-xs font-mono rounded-xl p-4 max-w-sm break-all" style={{ color: "var(--neg)", background: "var(--neg-weak)" }}>{errMsg}</p>
            <button onClick={() => window.location.reload()}
                className="px-5 py-2.5 rounded-xl text-sm font-semibold cursor-pointer"
                style={{ background: "var(--pos)", color: "white" }}>
                {t("error.tryAgain")}
            </button>
        </div>
    );

    return (
        <div className="flex flex-col min-h-screen" style={{ background: "var(--cf-bg)" }}>

            <Navbar user={{ displayName: userName || null, email: userEmail }} activePath="/contas-receber" onLogout={handleLogout} />

            {/* Modais */}
            <ReceivableModal
                open={modal} editing={editing} uid={authUid} isPro={isPro}
                onClose={() => { setModal(false); setEditing(null); }}
                onSave={handleSave}
            />
            <ReceiveModal
                open={receiveModalOpen}
                receivable={receiveTarget}
                uid={authUid}
                onClose={() => { setReceiveModalOpen(false); setReceiveTarget(null); }}
                onConfirm={handleReceive}
            />
            <PrazoMedioModal open={termsOpen} onClose={() => setTermsOpen(false)}
                periodLabel={periodLabel} period={terms.period} all={terms.all} />
            <AlertSettingsModal
                open={settingsOpen} alertDays={alertDays}
                onClose={() => setSettingsOpen(false)}
                onSave={saveAlertDays}
            />
            <PinModal
                open={pinOpenDelete}
                title={t("confirmDelete.pinTitle")}
                subtitle={t("confirmDelete.pinSubtitle")}
                onClose={() => { setPinOpenDelete(false); setConfirmId(null); setDeleteScope("one"); }}
                onSuccess={handlePinDeleteSuccess}
            />

            {/* Escopo de exclusão de série (parcela) */}
            <SeriesScopeDialog
                open={!!seriesDelete}
                title={t("seriesDelete.title")}
                message={
                    seriesDelete
                        ? t("seriesDelete.message", { title: seriesDelete.title, index: seriesDelete.installmentIndex ?? 0, count: seriesDelete.installmentCount ?? 0 })
                        : ""
                }
                actionLabel={t("seriesDelete.action")}
                onPick={(scope) => seriesDelete && startDelete(seriesDelete.id, scope)}
                onCancel={() => setSeriesDelete(null)}
            />

            {/* Escopo de edição de série (parcela) */}
            <SeriesScopeDialog
                open={!!seriesEdit}
                title={t("seriesEdit.title")}
                message={
                    seriesEdit
                        ? t("seriesEdit.message", { index: seriesEdit.base.installmentIndex ?? 0, count: seriesEdit.base.installmentCount ?? 0, title: seriesEdit.base.title })
                        : ""
                }
                actionLabel={t("seriesEdit.action")}
                loading={seriesBusy}
                onPick={applySeriesEdit}
                onCancel={() => setSeriesEdit(null)}
            />

            {/* A confirmação de exclusão é feita direto no PinModal. */}

            {/* Toast stack */}
            <ToastStack toasts={toasts} />

            <EmitirBoletoModal
                open={emitOpen}
                onClose={() => { setEmitOpen(false); setEmitTarget(null); }}
                receivable={emitTarget}
                estado={boletosEstadoAtual}
                pinUid={authUid ?? uid}
                onToast={showToast}
                onSaveAddress={saveBoletoAddress}
                onEmitted={() => { if (emitTarget) { setFocusReceivableId(emitTarget.id); setTab("boletos"); } }}
            />

            <main className="flex-1 p-3 sm:p-4 md:p-6 space-y-4 sm:space-y-5 overflow-y-auto overflow-x-hidden pb-24 lg:pb-8">

                {/* Header */}
                <div className="flex items-center justify-between gap-3">
                    <div>
                        <h1 className="font-heading text-2xl font-bold leading-tight" style={{ color: "var(--cf-text)" }}>
                            {t("meta.title")}
                        </h1>
                        <p className="text-xs mt-1 flex items-center gap-2" style={{ color: "var(--cf-text-2)" }}>
                            {kpis.alert > 0
                                ? <span className="flex items-center gap-1 font-semibold animate-pulse" style={{ color: "var(--warn)" }}>
                                    <AlertTriangle size={12} />
                                    {t("header.dueSoon", { count: kpis.alert, days: alertDays })}
                                </span>
                                : kpis.totalOverdue > 0
                                    ? <span className="flex items-center gap-1 font-semibold" style={{ color: "var(--neg)" }}>
                                        <AlertTriangle size={12} />
                                        {t("header.overdue", { count: kpis.totalOverdue })}
                                    </span>
                                    : <span style={{ color: "var(--pos)" }}>{t("header.allClear")}</span>
                            }
                        </p>
                    </div>
                    <div className="flex items-center gap-2">
                        <button onClick={() => setSettingsOpen(true)}
                            className="relative p-2 rounded-xl cursor-pointer"
                            style={{ background: "var(--cf-input)", color: "var(--cf-text-2)" }}
                            title={t("alertButton.title", { days: alertDays })}
                            aria-label={t("alertButton.aria", { days: alertDays })}>
                            <Settings2 size={16} />
                            {/* Indicador do prazo configurado */}
                            <span className="absolute -top-1 -right-1 text-[10px] font-bold w-4 h-4 rounded-full flex items-center justify-center"
                                style={{ background: "var(--pos)", color: "white" }}>
                                {alertDays}
                            </span>
                        </button>
                        <button onClick={() => { setEditing(null); setModal(true); }}
                            className="hidden sm:flex items-center gap-2 text-xs font-bold px-3 py-2 rounded-xl cursor-pointer"
                            style={{ background: "var(--pos)", color: "white" }}>
                            <Plus size={14} /> {t("meta.newBill")}
                        </button>
                    </div>
                </div>

                {/* Abas: contas a receber | boletos (Banco Inter) */}
                <div role="tablist" aria-label={t("boletos.tabs.aria")} className="flex rounded-lg p-1 w-fit" style={{ background: "var(--cf-input)" }}>
                    {(["contas", "boletos"] as const).map(k => (
                        <button key={k} type="button" role="tab" aria-selected={tab === k}
                            onClick={() => setTab(k)}
                            className="px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-all"
                            style={tab === k
                                ? { background: "var(--cf-card)", color: "var(--pos)", boxShadow: "0 1px 4px rgba(0,0,0,0.08)" }
                                : { background: "transparent", color: "var(--cf-text-2)" }}>
                            {t(k === "contas" ? "boletos.tabs.receivables" : "boletos.tabs.boletos")}
                        </button>
                    ))}
                </div>

                {tab === "boletos" ? (
                    <BoletosTab
                        boletos={boletos}
                        loading={boletosLoading}
                        error={boletosError}
                        isPro={isPro}
                        estado={boletosEstadoAtual}
                        isOwner={!!uid && authUid === uid}
                        pinUid={authUid ?? uid}
                        onToast={showToast}
                        onEmitAvulso={() => { setEmitTarget(null); setEmitOpen(true); }}
                        onResend={async (id) => { await sendChargeEmail(id); }}
                        resendableIds={new Set(isPro ? boletos.filter(b => {
                            // Só oferece reenviar quando o e-mail vai levar ESTE boleto (mesmo saldo e vencimento).
                            const r = b.receivableId ? receivables.find(x => x.id === b.receivableId) : undefined;
                            return !!r && r.status !== "recebido" && !!r.partyEmail && podeReenviarBoleto(b, r);
                        }).map(b => b.id) : [])}
                        focusReceivableId={focusReceivableId}
                        onClearFocus={() => setFocusReceivableId("")}
                    />
                ) : (<>
                {/* Período dos resultados (KPIs abaixo) — Mensal ou Anual */}
                <div className="flex items-center gap-2 flex-wrap">
                    <div className="flex rounded-lg p-1" style={{ background: "var(--cf-input)" }}>
                        {(["mes", "ano"] as const).map(p => (
                            <button key={p} type="button" onClick={() => setFilterPeriod(p)}
                                className="px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer transition-all"
                                style={filterPeriod === p
                                    ? { background: "var(--cf-card)", color: "var(--pos)", boxShadow: "0 1px 4px rgba(0,0,0,0.08)" }
                                    : { background: "transparent", color: "var(--cf-text-2)" }}>
                                {t(p === "mes" ? "period.monthly" : "period.annual")}
                            </button>
                        ))}
                    </div>
                    <span className="text-xs font-semibold" style={{ color: "var(--cf-text-2)" }} title={t(isAnnual ? "toolbar.yearHint" : "toolbar.monthHint")}>
                        {t("resultOf", { period: periodLabel })}
                    </span>
                    <button type="button" onClick={() => setTermsOpen(true)}
                        className="ml-auto inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all"
                        style={{ background: "var(--cf-input)", color: "var(--cf-text-2)", border: "1px solid var(--cf-border)" }}>
                        <Timer size={13} aria-hidden="true" /> {t("terms.button")}
                    </button>
                </div>

                {/* KPIs */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
                    {[
                        { label: t("kpi.toReceive"), val: toBRL(kpis.aReceber, locale), color: "var(--pos)", bg: "var(--pos-weak)", sub: t("kpi.billCount", { count: kpis.totalNotReceived }) },
                        { label: t("kpi.overdue"), val: toBRL(kpis.atrasado, locale), color: "var(--neg)", bg: "var(--neg-weak)", sub: t("kpi.billCount", { count: kpis.totalOverdue }) },
                        { label: t("kpi.received"), val: toBRL(kpis.recebido, locale), color: "var(--pos)", bg: "var(--pos-weak)", sub: t("kpi.billCount", { count: kpis.totalReceived }) },
                        { label: t("kpi.awaiting"), val: toBRL(kpis.aguardando, locale), color: "var(--warn)", bg: "var(--warn-weak)", sub: t("kpi.billCount", { count: kpis.totalAguardando }) },
                    ].map(({ label, val, color, bg, sub }, i) => (
                        <div key={label} className="cf-kpi kin p-3 sm:p-4 flex flex-col gap-1.5"
                            style={{ animationDelay: `${i * 60}ms` }}>
                            <p className="text-xs font-semibold" style={{ color: "var(--cf-text-2)" }}>{label}</p>
                            <p className="font-heading font-bold text-base sm:text-lg mono" style={{ color }}>{val}</p>
                            <p className="text-xs" style={{ color: "var(--cf-text-3)" }}>{sub}</p>
                        </div>
                    ))}
                </div>

                {/* Toolbar de filtros */}
                <div className="cf-card p-3.5 space-y-3">
                    <div className="relative">
                        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                            style={{ color: "var(--cf-text-3)" }} />
                        <input value={search} onChange={e => setSearch(e.target.value)}
                            placeholder={t("toolbar.searchPlaceholder")} aria-label={t("toolbar.searchAria")}
                            className="w-full rounded-xl pl-9 pr-4 py-2.5 text-sm outline-none cursor-text"
                            style={{ background: "var(--cf-input)", border: "2px solid var(--cf-border)", color: "var(--cf-text)" }} />
                    </div>
                    <div className="flex items-center gap-2 overflow-x-auto pb-0.5 scrollbar-none">
                        {(["todos", "pendente", "atrasado", "agendado", "recebido"] as const).map(f => {
                            const meta = f !== "todos" ? STATUS_META[f] : null;
                            return (
                                <button key={f} onClick={() => setFilterStatus(f)}
                                    className="shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold border cursor-pointer transition-all"
                                    style={filterStatus === f
                                        ? { background: meta?.bg ?? "var(--cf-text)", color: meta?.color ?? "var(--cf-bg)", borderColor: meta?.border ?? "transparent" }
                                        : { background: "transparent", color: "var(--cf-text-2)", borderColor: "var(--cf-border)" }}>
                                    {f === "todos" ? t("toolbar.filterAll") : t(`status.${f}`)}
                                </button>
                            );
                        })}
                        <div className="ml-auto flex items-center gap-2 shrink-0">
                            <div className="relative">
                                <Filter size={11} className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                                    style={{ color: "var(--cf-text-3)" }} />
                                <select value={filterCategory} onChange={e => setFilterCategory(e.target.value)}
                                    className="pl-7 pr-6 py-1.5 rounded-full text-xs font-semibold border cursor-pointer appearance-none outline-none"
                                    style={{ background: "var(--cf-input)", borderColor: "var(--cf-border)", color: "var(--cf-text)" }}>
                                    <option value="todas">{t("toolbar.categoryAll")}</option>
                                    {CATEGORIES.map(c => <option key={c.label} value={c.label}>{t(`categories.${c.key}`)}</option>)}
                                </select>
                            </div>
                            <span className="text-xs font-semibold px-2 py-1 rounded-full shrink-0" style={{ background: "var(--cf-input)", color: "var(--cf-text-2)" }}
                                title={t(isAnnual ? "toolbar.yearHint" : "toolbar.monthHint")}>
                                {periodLabel}
                            </span>
                            <span className="text-xs font-medium" style={{ color: "var(--cf-text-3)" }}>
                                {t("toolbar.resultCount", { count: filtered.length })}
                            </span>
                        </div>
                    </div>
                </div>

                {/* Lista agrupada por status */}
                {filtered.length === 0 ? (
                    <div className="cf-card p-12 flex flex-col items-center text-center gap-3">
                        <div className="w-14 h-14 rounded-2xl flex items-center justify-center"
                            style={{ background: "var(--cf-input)" }}>
                            <CalendarClock size={24} style={{ color: "var(--cf-text-3)" }} />
                        </div>
                        <p className="font-heading text-base font-bold" style={{ color: "var(--cf-text)" }}>
                            {search || filterStatus !== "todos" || filterCategory !== "todas"
                                ? t("empty.noResults")
                                : t("empty.nothingIn", { period: periodLabel })}
                        </p>
                        <p className="text-xs max-w-xs" style={{ color: "var(--cf-text-2)" }}>
                            {search || filterStatus !== "todos" || filterCategory !== "todas"
                                ? t("empty.adjustFilters")
                                : t(isAnnual ? "empty.noneThisYear" : "empty.noneThisMonth")}
                        </p>
                        {!search && filterStatus === "todos" && filterCategory === "todas" && (
                            <button onClick={() => { setEditing(null); setModal(true); }}
                                className="flex items-center gap-2 text-sm font-bold px-4 py-2.5 rounded-xl cursor-pointer mt-2"
                                style={{ background: "var(--pos)", color: "white" }}>
                                <Plus size={14} /> {t("empty.addBill")}
                            </button>
                        )}
                    </div>
                ) : (
                    <div className="space-y-6">
                        {sections.map(section => (
                            <div key={section.key}>
                                {/* Separador de seção */}
                                <div className="flex items-center gap-2.5 mb-3">
                                    <div className="w-2 h-2 rounded-full shrink-0" style={{ background: section.color }} />
                                    <p className="text-sm font-bold" style={{ color: section.color }}>{t(`sections.${section.key}`)}</p>
                                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full"
                                        style={{ background: section.color + "18", color: section.color }}>
                                        {section.receivables.length}
                                    </span>
                                    <div className="flex-1 h-px" style={{ background: section.color + "30" }} />
                                    <span className="text-xs font-bold mono" style={{ color: section.color }}>
                                        {toBRL(section.receivables.reduce((s, r) => s + r.amount, 0), locale)}
                                    </span>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                                    {section.receivables.map(receivable => (
                                        <ReceivableCard
                                            key={receivable.id}
                                            receivable={receivable}
                                            alertDays={alertDays}
                                            isPro={isPro}
                                            onSendCharge={async () => { await sendChargeEmail(receivable.id); }}
                                            hasBoleto={idsComBoleto.has(receivable.id)}
                                            canIssueBoleto={isPro && !boletosLoading && receivable._status !== "recebido" && podeEmitir(receivable, boletos)}
                                            onIssueBoleto={() => { setEmitTarget(receivable); setEmitOpen(true); }}
                                            onOpenBoletos={() => { setFocusReceivableId(receivable.id); setTab("boletos"); }}
                                            onEdit={() => { setEditing(receivable); setModal(true); }}
                                            onDelete={() => onDeleteRequested(receivable)}
                                            onOpenReceiveModal={() => {
                                                setReceiveTarget(receivable);
                                                setReceiveModalOpen(true);
                                            }}
                                        />
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                )}
                </>)}
            </main>

            {/* FAB mobile */}
            <button onClick={() => { setEditing(null); setModal(true); }}
                aria-label={t("meta.newBillFab")}
                className="lg:hidden fixed z-20 rounded-2xl flex items-center justify-center active:scale-95 transition-transform cursor-pointer"
                style={{
                    bottom: 74, right: 16, width: 52, height: 52,
                    background: "var(--pos)",
                    color: "white",
                    boxShadow: "0 8px 24px rgba(16,185,129,0.4)",
                }}>
                <Plus size={22} />
            </button>
        </div>
    );
}
