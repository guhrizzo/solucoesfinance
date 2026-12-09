/* eslint-disable @typescript-eslint/no-explicit-any -- Admin SDK Firestore (mesmo padrão de lib/billingApplyAsaas.ts) */
// lib/groups.ts
// Grupo econômico: uma conta principal (o "dono do grupo", com CNPJ e assinatura
// próprios) que administra outras empresas (CNPJs) com o MESMO login.
//
// Modelo (SOMENTE servidor — Admin SDK):
//   Cada CNPJ adicional é um "ninho" próprio, igual ao de qualquer conta dona:
//   users/{companyUid}/** (dados, profile/billing, contracts, integrações...).
//   Por isso assinatura, contrato, checkout e webhook do Asaas funcionam POR CNPJ
//   sem mudança — todos já são chaveados por ownerUid. O que o grupo acrescenta:
//
//   users/{companyUid}/profile/groupLink   { groupOwnerUid, cnpj, status, ... }
//       Fonte de verdade da autorização: só o login `groupOwnerUid` entra neste
//       ninho (lib/apiScope.ts + firestore.rules). Gravado só pelo servidor.
//   users/{groupOwnerUid}/groupCompanies/{companyUid}   (lista do painel)
//   cnpjIndex/{14 dígitos}   { nestUid, groupOwnerUid, status }  (CNPJ único)
//
//   O ninho nasce com um login do Firebase Auth DESABILITADO (sem e-mail/senha):
//   ninguém entra nele diretamente, mas getUser(ownerUid) continua funcionando
//   nas rotas que consultam o titular.

import { isValidCnpj, maskCnpj } from "./contract";
import { resolveSubscriptionState, type BillingDoc, type SubscriptionState } from "./billing";
import { trialClaimPath } from "./billingCardTrial";

export const MAX_GROUP_COMPANIES = 25;
export const COMPANY_NAME_MAX = 120;

export type GroupCompanyStatus = "active" | "archived";

export interface GroupLinkDoc {
  groupOwnerUid: string;
  cnpj: string; // só dígitos
  razaoSocial: string;
  nomeFantasia: string;
  status: GroupCompanyStatus;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

/** Item da lista do painel (users/{groupOwnerUid}/groupCompanies/{companyId}). */
export interface GroupCompanyDoc {
  companyId: string;
  cnpj: string;
  razaoSocial: string;
  nomeFantasia: string;
  status: GroupCompanyStatus;
  createdAt: number;
  updatedAt: number;
}

export interface CnpjIndexDoc {
  nestUid: string;
  groupOwnerUid: string;
  status: GroupCompanyStatus;
  createdAt: number;
}

export const groupLinkPath = (companyId: string) => `users/${companyId}/profile/groupLink`;
export const groupListPath = (groupOwnerUid: string) => `users/${groupOwnerUid}/groupCompanies`;
export const cnpjIndexPath = (cnpjDigits: string) => `cnpjIndex/${cnpjDigits}`;

export class GroupError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface GroupDeps {
  db: any;
  /** Cria o login desabilitado do ninho e devolve o uid. */
  createNestUser: (displayName: string) => Promise<string>;
  /** Desfaz createNestUser quando a gravação falha (evita login órfão). */
  deleteNestUser?: (uid: string) => Promise<void>;
  now?: () => number;
}

/** Doc de billing de uma empresa nova: SEM acesso até o 1º pagamento ser confirmado. */
export function freshCompanyBillingDoc(nowMs: number, comped = false): BillingDoc {
  return {
    trialEndsAt: nowMs, // sem teste: libera só depois do pagamento
    trialKind: null,
    currentPeriodEnd: null,
    plan: null,
    lastTransactionNsu: null,
    lastOrderNsu: null,
    lastPaidAt: null,
    createdAt: nowMs,
    updatedAt: nowMs,
    ...(comped ? { comped: true } : {}),
  };
}

export function cnpjDigits(raw: unknown): string {
  return String(raw ?? "").replace(/\D/g, "");
}

function cleanName(raw: unknown): string {
  return String(raw ?? "").trim().replace(/\s+/g, " ").slice(0, COMPANY_NAME_MAX);
}

/** CNPJ da conta principal: do cadastro da empresa, ou do contrato mais recente. */
export async function findMainCnpj(db: any, groupOwnerUid: string): Promise<string | null> {
  const profile = await db.doc(`users/${groupOwnerUid}/profile/company`).get();
  const fromProfile = cnpjDigits(profile.exists ? profile.data()?.cnpj : "");
  if (fromProfile.length === 14) return fromProfile;

  const contracts = await db.collection(`users/${groupOwnerUid}/contracts`).get();
  let best: { at: number; cnpj: string } | null = null;
  for (const d of contracts.docs) {
    const c = d.data();
    const digits = cnpjDigits(c?.contratante?.cnpj);
    const at = Number(c?.acceptedAt) || 0;
    if (digits.length === 14 && (!best || at > best.at)) best = { at, cnpj: digits };
  }
  return best?.cnpj ?? null;
}

export interface NewCompanyInput {
  cnpj: unknown;
  razaoSocial: unknown;
  nomeFantasia?: unknown;
}

export interface CreateCompanyResult {
  companyId: string;
  cnpj: string;
  restored: boolean;
}

/**
 * Cadastra um CNPJ adicional no grupo (ou reativa um que o próprio grupo havia
 * arquivado). A empresa nasce SEM acesso: entra no painel como "aguardando
 * pagamento" e só libera quando a assinatura dela for confirmada.
 */
export async function createCompany(
  deps: GroupDeps,
  groupOwnerUid: string,
  input: NewCompanyInput,
  opts: { comped?: boolean } = {}
): Promise<CreateCompanyResult> {
  const { db } = deps;
  const now = (deps.now ?? Date.now)();

  const digits = cnpjDigits(input.cnpj);
  if (digits.length !== 14 || !isValidCnpj(maskCnpj(digits))) {
    throw new GroupError("CNPJ inválido.", 400, "cnpj_invalid");
  }
  const razaoSocial = cleanName(input.razaoSocial);
  if (razaoSocial.length < 2) {
    throw new GroupError("Informe a razão social.", 400, "name_required");
  }
  const nomeFantasia = cleanName(input.nomeFantasia);

  if ((await findMainCnpj(db, groupOwnerUid)) === digits) {
    throw new GroupError("Este é o CNPJ da conta principal.", 409, "cnpj_is_main");
  }

  // CNPJ que já assinou/testou em OUTRA conta não pode ser reaproveitado.
  const claim = await db.doc(trialClaimPath(digits)).get();
  if (claim.exists && claim.data()?.ownerUid && claim.data().ownerUid !== groupOwnerUid) {
    const claimOwner = String(claim.data().ownerUid);
    const link = await db.doc(groupLinkPath(claimOwner)).get();
    if (!link.exists || link.data()?.groupOwnerUid !== groupOwnerUid) {
      throw new GroupError("Este CNPJ já está cadastrado em outra conta.", 409, "cnpj_taken");
    }
  }

  const existingIdx = await db.doc(cnpjIndexPath(digits)).get();
  if (existingIdx.exists) {
    const idx = existingIdx.data() as CnpjIndexDoc;
    if (idx.groupOwnerUid !== groupOwnerUid) {
      throw new GroupError("Este CNPJ já está cadastrado em outra conta.", 409, "cnpj_taken");
    }
    if (idx.status === "active") {
      throw new GroupError("Este CNPJ já faz parte do seu grupo.", 409, "cnpj_in_group");
    }
    // Arquivado pelo próprio grupo → reativa (mesmo ninho, dados e histórico preservados).
    await setCompanyStatus(db, groupOwnerUid, idx.nestUid, "active", now, {
      razaoSocial,
      nomeFantasia,
    });
    return { companyId: idx.nestUid, cnpj: digits, restored: true };
  }

  const activeCount = (await db.collection(groupListPath(groupOwnerUid)).get()).docs.filter(
    (d: any) => d.data()?.status === "active"
  ).length;
  if (activeCount >= MAX_GROUP_COMPANIES) {
    throw new GroupError(
      `O grupo chegou ao limite de ${MAX_GROUP_COMPANIES} empresas.`,
      409,
      "group_limit"
    );
  }

  const companyId = await deps.createNestUser(razaoSocial);
  try {
    await db.runTransaction(async (tx: any) => {
      const idxRef = db.doc(cnpjIndexPath(digits));
      // Leitura dentro da transação: duas requisições simultâneas pro mesmo CNPJ não passam as duas.
      if ((await tx.get(idxRef)).exists) {
        throw new GroupError("Este CNPJ já está cadastrado em outra conta.", 409, "cnpj_taken");
      }
      const link: GroupLinkDoc = {
        groupOwnerUid,
        cnpj: digits,
        razaoSocial,
        nomeFantasia,
        status: "active",
        createdBy: groupOwnerUid,
        createdAt: now,
        updatedAt: now,
      };
      const listItem: GroupCompanyDoc = {
        companyId,
        cnpj: digits,
        razaoSocial,
        nomeFantasia,
        status: "active",
        createdAt: now,
        updatedAt: now,
      };
      tx.create(idxRef, {
        nestUid: companyId,
        groupOwnerUid,
        status: "active",
        createdAt: now,
      } satisfies CnpjIndexDoc);
      tx.set(db.doc(`users/${companyId}`), {
        role: "user",
        companyOf: groupOwnerUid,
        cnpj: digits,
        displayName: razaoSocial,
        createdAt: now,
      });
      tx.set(db.doc(`users/${companyId}/profile/company`), {
        razaoSocial,
        nomeFantasia,
        cnpj: maskCnpj(digits),
        updatedAt: now,
      });
      tx.set(db.doc(groupLinkPath(companyId)), link);
      tx.set(db.doc(`users/${companyId}/profile/billing`), freshCompanyBillingDoc(now, !!opts.comped));
      tx.set(db.doc(`${groupListPath(groupOwnerUid)}/${companyId}`), listItem);
    });
  } catch (err) {
    await deps.deleteNestUser?.(companyId).catch(() => undefined);
    throw err;
  }
  return { companyId, cnpj: digits, restored: false };
}

async function setCompanyStatus(
  db: any,
  groupOwnerUid: string,
  companyId: string,
  status: GroupCompanyStatus,
  now: number,
  names?: { razaoSocial?: string; nomeFantasia?: string }
): Promise<void> {
  const patch: Record<string, unknown> = { status, updatedAt: now };
  if (names?.razaoSocial) patch.razaoSocial = names.razaoSocial;
  if (names && names.nomeFantasia !== undefined) patch.nomeFantasia = names.nomeFantasia;

  const link = await db.doc(groupLinkPath(companyId)).get();
  if (!link.exists || link.data()?.groupOwnerUid !== groupOwnerUid) {
    throw new GroupError("Empresa não encontrada neste grupo.", 404, "company_not_found");
  }
  const cnpj = String(link.data().cnpj);
  await db.runTransaction(async (tx: any) => {
    tx.set(db.doc(groupLinkPath(companyId)), patch, { merge: true });
    tx.set(db.doc(`${groupListPath(groupOwnerUid)}/${companyId}`), patch, { merge: true });
    tx.set(db.doc(cnpjIndexPath(cnpj)), { status }, { merge: true });
    if (names?.razaoSocial || names?.nomeFantasia !== undefined) {
      const company: Record<string, unknown> = { updatedAt: now };
      if (names.razaoSocial) company.razaoSocial = names.razaoSocial;
      if (names.nomeFantasia !== undefined) company.nomeFantasia = names.nomeFantasia;
      tx.set(db.doc(`users/${companyId}/profile/company`), company, { merge: true });
    }
  });
}

/** Edita nome/razão social (o CNPJ é imutável: trocar de CNPJ é outra empresa/assinatura). */
export async function updateCompany(
  deps: GroupDeps,
  groupOwnerUid: string,
  companyId: string,
  input: { razaoSocial?: unknown; nomeFantasia?: unknown }
): Promise<void> {
  const now = (deps.now ?? Date.now)();
  const razaoSocial = input.razaoSocial === undefined ? undefined : cleanName(input.razaoSocial);
  if (razaoSocial !== undefined && razaoSocial.length < 2) {
    throw new GroupError("Informe a razão social.", 400, "name_required");
  }
  const nomeFantasia = input.nomeFantasia === undefined ? undefined : cleanName(input.nomeFantasia);
  if (razaoSocial === undefined && nomeFantasia === undefined) return;

  const link = await deps.db.doc(groupLinkPath(companyId)).get();
  if (!link.exists || link.data()?.groupOwnerUid !== groupOwnerUid) {
    throw new GroupError("Empresa não encontrada neste grupo.", 404, "company_not_found");
  }
  await setCompanyStatus(deps.db, groupOwnerUid, companyId, link.data().status, now, {
    razaoSocial,
    nomeFantasia,
  });
}

/**
 * Arquiva (remove do painel e do seletor, sem apagar dados nem histórico
 * financeiro). Recusa enquanto há renovação automática viva: arquivar não pode
 * deixar uma cobrança recorrente rodando sem ninguém enxergar a empresa.
 */
export async function archiveCompany(
  deps: GroupDeps,
  groupOwnerUid: string,
  companyId: string
): Promise<void> {
  const now = (deps.now ?? Date.now)();
  const link = await deps.db.doc(groupLinkPath(companyId)).get();
  if (!link.exists || link.data()?.groupOwnerUid !== groupOwnerUid) {
    throw new GroupError("Empresa não encontrada neste grupo.", 404, "company_not_found");
  }
  const billing = await deps.db.doc(`users/${companyId}/profile/billing`).get();
  const b = billing.exists ? (billing.data() as BillingDoc) : null;
  if (b && !b.comped && b.subscriptionStatus === "authorized") {
    throw new GroupError(
      "Cancele a renovação automática da assinatura desta empresa antes de arquivá-la.",
      409,
      "subscription_active"
    );
  }
  await setCompanyStatus(deps.db, groupOwnerUid, companyId, "archived", now);
}

/**
 * Autoriza o login `loginUid` a operar na empresa `companyId`. É a única porta
 * de entrada do servidor pros dados de uma empresa do grupo.
 */
export async function resolveCompanyForLogin(
  db: any,
  loginUid: string,
  companyId: string
): Promise<GroupLinkDoc | null> {
  const snap = await db.doc(groupLinkPath(companyId)).get();
  if (!snap.exists) return null;
  const link = snap.data() as GroupLinkDoc;
  if (link.groupOwnerUid !== loginUid || link.status !== "active") return null;
  return link;
}

export interface GroupCompanyView extends GroupCompanyDoc {
  subscription: Pick<
    SubscriptionState,
    "status" | "isActive" | "plan" | "accessUntil" | "daysLeft" | "autoRenews" | "cancelled" | "comped" | "inTrial"
  >;
}

function pickState(s: SubscriptionState): GroupCompanyView["subscription"] {
  return {
    status: s.status,
    isActive: s.isActive,
    plan: s.plan,
    accessUntil: s.accessUntil,
    daysLeft: s.daysLeft,
    autoRenews: s.autoRenews,
    cancelled: s.cancelled,
    comped: s.comped,
    inTrial: s.inTrial,
  };
}

export interface GroupOverview {
  main: {
    uid: string;
    cnpj: string | null;
    razaoSocial: string;
    nomeFantasia: string;
    subscription: GroupCompanyView["subscription"];
  };
  companies: GroupCompanyView[];
  archived: GroupCompanyDoc[];
  maxCompanies: number;
}

/** Visão consolidada do grupo (faturamento centralizado): principal + CNPJs, cada um com a sua assinatura. */
export async function getGroupOverview(
  db: any,
  groupOwnerUid: string,
  nowMs = Date.now()
): Promise<GroupOverview> {
  const [mainCompany, mainBilling, mainCnpj, list] = await Promise.all([
    db.doc(`users/${groupOwnerUid}/profile/company`).get(),
    db.doc(`users/${groupOwnerUid}/profile/billing`).get(),
    findMainCnpj(db, groupOwnerUid),
    db.collection(groupListPath(groupOwnerUid)).get(),
  ]);
  const mc = mainCompany.exists ? mainCompany.data() : {};

  const items: GroupCompanyDoc[] = list.docs
    .map((d: any) => ({ ...(d.data() as GroupCompanyDoc), companyId: d.id }))
    .sort((a: GroupCompanyDoc, b: GroupCompanyDoc) => a.createdAt - b.createdAt);

  const active = items.filter((c) => c.status === "active");
  const companies: GroupCompanyView[] = await Promise.all(
    active.map(async (c) => {
      const b = await db.doc(`users/${c.companyId}/profile/billing`).get();
      return {
        ...c,
        subscription: pickState(resolveSubscriptionState(b.exists ? b.data() : null, nowMs)),
      };
    })
  );

  return {
    main: {
      uid: groupOwnerUid,
      cnpj: mainCnpj,
      razaoSocial: String(mc?.razaoSocial ?? ""),
      nomeFantasia: String(mc?.nomeFantasia ?? ""),
      subscription: pickState(
        resolveSubscriptionState(mainBilling.exists ? mainBilling.data() : null, nowMs)
      ),
    },
    companies,
    archived: items.filter((c) => c.status === "archived"),
    maxCompanies: MAX_GROUP_COMPANIES,
  };
}

/** A assinatura da empresa libera o acesso? (usado pelo servidor ao trocar de CNPJ). */
export async function isCompanySubscriptionActive(
  db: any,
  companyId: string,
  nowMs = Date.now()
): Promise<boolean> {
  const b = await db.doc(`users/${companyId}/profile/billing`).get();
  return resolveSubscriptionState(b.exists ? b.data() : null, nowMs).isActive;
}
