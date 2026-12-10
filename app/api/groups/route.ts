export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

import { NextResponse } from "next/server";
import { getAdminAuth, getAdminDb } from "@/lib/firebaseAdmin";
import { requireScope, isScopeError } from "@/lib/apiScope";
import { checkRateLimit } from "@/lib/rateLimit";
import { isCompedEmail } from "@/lib/compAccounts";
import {
  GroupError,
  archiveCompany,
  createCompany,
  getGroupOverview,
  updateCompany,
  type GroupDeps,
} from "@/lib/groups";
import { COMPANY_ID_RE } from "@/lib/activeCompany";

// Grupo econômico — administração dos CNPJs adicionais.
//
//   GET     → visão consolidada do grupo (principal + empresas, cada uma com a sua assinatura)
//   POST    body { companies: [{ cnpj, razaoSocial, nomeFantasia? }] } → cadastra (ou reativa) CNPJs
//   PATCH   body { companyId, razaoSocial?, nomeFantasia? }            → edita nome (CNPJ é imutável)
//   DELETE  ?companyId=...                                              → arquiva (sem apagar dados)
//
// SÓ o login titular do grupo (dono da conta principal): membros convidados e
// qualquer outro login recebem 403. O titular é sempre o `uid` do ID token — o
// corpo nunca informa de quem é o grupo. O header de empresa é ignorado aqui.

async function titular(request: Request) {
  const scope = await requireScope(request, undefined, { ignoreCompany: true });
  if (isScopeError(scope)) {
    return { res: NextResponse.json({ error: scope.error }, { status: scope.status }) };
  }
  if (!scope.isOwner || scope.ownerUid !== scope.uid) {
    return {
      res: NextResponse.json(
        { error: "Apenas o titular da conta pode gerenciar as empresas do grupo." },
        { status: 403 }
      ),
    };
  }
  return { scope };
}

async function deps(): Promise<GroupDeps> {
  const [db, auth] = await Promise.all([getAdminDb(), getAdminAuth()]);
  return {
    db,
    createNestUser: async (name) => {
      // Login DESABILITADO e sem e-mail/senha: existe só pra ancorar o ninho.
      const rec = await auth.createUser({ disabled: true, displayName: name.slice(0, 100) });
      return rec.uid;
    },
    deleteNestUser: (uid) => auth.deleteUser(uid),
  };
}

function fail(err: unknown) {
  if (err instanceof GroupError) {
    return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
  }
  console.error("Erro em /api/groups:", err);
  return NextResponse.json({ error: "Não foi possível concluir agora. Tente de novo." }, { status: 500 });
}

export async function GET(request: Request) {
  const t = await titular(request);
  if (t.res) return t.res;
  try {
    const db = await getAdminDb();
    return NextResponse.json(await getGroupOverview(db, t.scope!.uid));
  } catch (err) {
    return fail(err);
  }
}

export async function POST(request: Request) {
  const t = await titular(request);
  if (t.res) return t.res;
  const scope = t.scope!;

  const { limited, retryAfterSec } = checkRateLimit(`groups:${scope.uid}`, {
    windowMs: 60 * 60 * 1000,
    max: 60,
  });
  if (limited) {
    return NextResponse.json(
      { error: "Muitas tentativas em pouco tempo. Aguarde alguns minutos." },
      { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
    );
  }

  const body = (await request.json().catch(() => null)) as { companies?: unknown } | null;
  const list = Array.isArray(body?.companies) ? (body!.companies as unknown[]) : [];
  if (list.length === 0 || list.length > 10) {
    return NextResponse.json({ error: "Informe de 1 a 10 empresas por vez." }, { status: 400 });
  }

  // Conta cortesia (adm supremo): as empresas do grupo herdam a isenção.
  let comped = false;
  try {
    const rec = await (await getAdminAuth()).getUser(scope.uid);
    comped = isCompedEmail(rec.email, rec.emailVerified);
  } catch {
    /* sem e-mail → cobrança normal */
  }

  try {
    const d = await deps();
    // Uma por vez: cada uma valida o limite e o CNPJ único. Falha numa não derruba as outras.
    const results = [] as Array<
      | { ok: true; companyId: string; cnpj: string; restored: boolean }
      | { ok: false; cnpj: string; error: string; code: string }
    >;
    for (const raw of list) {
      const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      try {
        const r = await createCompany(
          d,
          scope.uid,
          { cnpj: item.cnpj, razaoSocial: item.razaoSocial, nomeFantasia: item.nomeFantasia },
          { comped }
        );
        results.push({ ok: true, ...r });
      } catch (err) {
        if (!(err instanceof GroupError)) throw err;
        results.push({
          ok: false,
          cnpj: String(item.cnpj ?? "").replace(/\D/g, ""),
          error: err.message,
          code: err.code,
        });
      }
    }
    return NextResponse.json({ results });
  } catch (err) {
    return fail(err);
  }
}

export async function PATCH(request: Request) {
  const t = await titular(request);
  if (t.res) return t.res;
  const body = (await request.json().catch(() => null)) as {
    companyId?: unknown;
    razaoSocial?: unknown;
    nomeFantasia?: unknown;
  } | null;
  const companyId = String(body?.companyId ?? "");
  if (!COMPANY_ID_RE.test(companyId)) {
    return NextResponse.json({ error: "Empresa inválida." }, { status: 400 });
  }
  try {
    await updateCompany(await deps(), t.scope!.uid, companyId, {
      razaoSocial: body?.razaoSocial,
      nomeFantasia: body?.nomeFantasia,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}

export async function DELETE(request: Request) {
  const t = await titular(request);
  if (t.res) return t.res;
  const companyId = new URL(request.url).searchParams.get("companyId") ?? "";
  if (!COMPANY_ID_RE.test(companyId)) {
    return NextResponse.json({ error: "Empresa inválida." }, { status: 400 });
  }
  try {
    await archiveCompany(await deps(), t.scope!.uid, companyId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}
