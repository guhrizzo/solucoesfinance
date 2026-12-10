// lib/apiScope.ts
// Autorização server-side pras rotas app/api/** que operam sobre o ESCOPO de
// uma conta (o dono, ou um membro convidado com permissão de categoria).
// SOMENTE uso em rotas de servidor.
//
// Espelha lib/accountScope.ts (client) mas roda com o Admin SDK: verifica o
// ID token do Firebase de verdade e NUNCA confia num uid/ownerUid que o cliente
// mande no corpo ou na query string. É isto que impede alguém de chamar
// `/api/shopee/repasse` ou `/api/estoque/sincronizar` com o uid de outra conta.

import { getAdminAuth, getAdminDb } from "./firebaseAdmin";
import { hasPermission, type PermissionKey } from "./accountScope";
import { isCompedEmail, isSupremeAdminEmail } from "./compAccounts";
import { COMPANY_HEADER, COMPANY_ID_RE } from "./activeCompany";
import { isCompanySubscriptionActive, resolveCompanyForLogin } from "./groups";

/** Rotas que precisam funcionar mesmo com a assinatura da empresa inativa (pagar, gerir, reportar). */
const BILLING_EXEMPT_PREFIXES = ["/api/billing/", "/api/groups", "/api/feedback"];

function billingExempt(req: Request): boolean {
  try {
    const path = new URL(req.url).pathname;
    return BILLING_EXEMPT_PREFIXES.some((p) => path === p || path.startsWith(p.endsWith("/") ? p : p + "/"));
  } catch {
    return false;
  }
}

export interface ApiScope {
  /** uid do Firebase Auth de quem fez a requisição (do ID token). */
  uid: string;
  /** uid cujos dados a rota deve ler/escrever — o próprio uid se for dono. */
  ownerUid: string;
  isOwner: boolean;
  permissions: "all" | PermissionKey[];
  /** E-mail do login (do ID token verificado). */
  email: string | null;
  /**
   * Adm supremo (lib/compAccounts): nenhuma limitação — plano, recurso Pro ou
   * rate limit — vale pra conta dele, seja dono ou membro de outra conta.
   */
  isSupremeAdmin: boolean;
  /**
   * Grupo econômico: se a requisição está operando numa empresa (CNPJ) do grupo,
   * `companyId` é o uid do ninho dela (= `ownerUid`) e `groupOwnerUid` é o login
   * titular do grupo. Fora disso: null.
   */
  companyId: string | null;
  groupOwnerUid: string | null;
}

export type ApiScopeResult = ApiScope | { error: string; status: number };

export function isScopeError(r: ApiScopeResult): r is { error: string; status: number } {
  return "error" in r;
}

function bearerToken(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer (.+)$/.exec(h.trim());
  return m ? m[1] : null;
}

/**
 * Verifica o Bearer ID token e resolve o escopo de dados
 * (`users/{uid}/profile/access`). Passe `need` pra exigir uma categoria de
 * permissão (uma chave ou uma lista = "qualquer uma delas"); donos sempre passam.
 *
 * Uso:
 *   const scope = await requireScope(request, "estoque");
 *   if (isScopeError(scope)) return NextResponse.json({ error: scope.error }, { status: scope.status });
 *   // ... usar scope.ownerUid (NUNCA um userId vindo do cliente)
 */
export async function requireScope(
  req: Request,
  need?: PermissionKey | PermissionKey[],
  opts: { ignoreCompany?: boolean } = {}
): Promise<ApiScopeResult> {
  const token = bearerToken(req);
  if (!token) return { error: "Não autenticado.", status: 401 };

  const auth = await getAdminAuth();
  let uid: string;
  let email: string | null;
  let isSupremeAdmin: boolean;
  try {
    const decoded = await auth.verifyIdToken(token);
    // Login criado pelo convite do portal do fornecedor (claim portalOnly):
    // não é conta do app — nunca ganha escopo de dono, nem do próprio ninho.
    if (decoded.portalOnly === true) {
      return { error: "Este acesso é exclusivo do portal do fornecedor.", status: 403 };
    }
    uid = decoded.uid;
    email = decoded.email ?? null;
    isSupremeAdmin = isSupremeAdminEmail(email, decoded.email_verified);
  } catch {
    return { error: "Sessão inválida ou expirada. Entre novamente.", status: 401 };
  }

  const db = await getAdminDb();
  const snap = await db.doc(`users/${uid}/profile/access`).get();

  let scope: ApiScope;
  if (!snap.exists) {
    // Sem doc de acesso → é dono da própria conta (acesso total).
    scope = {
      uid, ownerUid: uid, isOwner: true, permissions: "all", email, isSupremeAdmin,
      companyId: null, groupOwnerUid: null,
    };
  } else {
    const data = (snap.data() ?? {}) as { ownerId?: string; permissions?: PermissionKey[] };
    const ownerUid = typeof data.ownerId === "string" && data.ownerId ? data.ownerId : uid;
    scope = {
      uid,
      ownerUid,
      isOwner: ownerUid === uid,
      permissions: Array.isArray(data.permissions) ? data.permissions : [],
      email,
      isSupremeAdmin,
      companyId: null,
      groupOwnerUid: null,
    };
  }

  // ── Grupo econômico: o cliente pede uma empresa pelo header, o servidor decide ──
  // O header é só um PEDIDO. Quem autoriza é o vínculo gravado pelo servidor
  // (users/{companyId}/profile/groupLink): só o login titular do grupo entra, e
  // só enquanto a empresa está ativa. Qualquer outra combinação → 403, nunca um
  // retorno silencioso pros dados da conta principal (a pessoa acharia que está
  // numa empresa e gravaria em outra).
  const requested = opts.ignoreCompany ? "" : (req.headers.get(COMPANY_HEADER) ?? "").trim();
  if (requested && requested !== scope.ownerUid) {
    const denied = { error: "Empresa indisponível para este login.", status: 403 };
    if (!COMPANY_ID_RE.test(requested)) return denied;
    // Membros convidados e contas já dentro de outro ninho nunca trocam de empresa.
    if (!scope.isOwner || scope.ownerUid !== uid) return denied;
    const link = await resolveCompanyForLogin(db, uid, requested);
    if (!link) return denied;

    // Assinatura inativa trava SÓ esta empresa — e só o que não é cobrança/conta,
    // pra ela poder contratar (/api/billing/**) e o grupo ser gerido (/api/groups).
    // Adm supremo/cortesia nunca é limitado por plano (mesma regra de lib/scopeSubscription).
    if (!billingExempt(req) && !scope.isSupremeAdmin && !isCompedEmail(email)) {
      if (!(await isCompanySubscriptionActive(db, requested))) {
        return {
          error: "A assinatura desta empresa não está ativa. Regularize o pagamento para continuar.",
          status: 402,
        };
      }
    }
    scope = {
      ...scope,
      ownerUid: requested,
      isOwner: true,
      permissions: "all",
      companyId: requested,
      groupOwnerUid: uid,
    };
  }

  if (need) {
    const keys = Array.isArray(need) ? need : [need];
    if (!keys.some((k) => hasPermission(scope, k))) {
      return { error: "Sua conta não tem acesso a esta área.", status: 403 };
    }
  }
  return scope;
}
