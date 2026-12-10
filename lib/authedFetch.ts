// lib/authedFetch.ts
// fetch com o Bearer do ID token do Firebase. Uso client-side, nas chamadas a
// rotas /api/** que exigem autenticação (elas resolvem o ownerUid a partir do
// token via lib/apiScope.ts — não confiam em nenhum userId vindo do cliente).
//
// Grupo econômico: quando esta aba está numa empresa (CNPJ) do grupo, o id dela
// vai no header x-company-id. É só um pedido — o servidor confere o vínculo.

import { COMPANY_HEADER, getActiveCompanyId, setActiveCompanyId } from "@/lib/activeCompany";

export async function authedFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const { getFirebase } = await import("@/lib/firebase");
  const { auth } = await getFirebase();
  const user = auth.currentUser;
  const token = await user?.getIdToken();
  if (!user || !token) throw new Error("Sessão expirada. Recarregue a página.");

  const companyId = getActiveCompanyId(user.uid);
  const res = await fetch(input, {
    ...init,
    headers: {
      ...(init.headers || {}),
      Authorization: `Bearer ${token}`,
      ...(companyId ? { [COMPANY_HEADER]: companyId } : {}),
    },
  });

  // A empresa selecionada deixou de valer (arquivada, vínculo removido): volta
  // pra conta principal em vez de continuar mandando um pedido que sempre falha.
  if (companyId && res.status === 403 && typeof window !== "undefined") {
    const body = await res.clone().json().catch(() => null);
    if (typeof body?.error === "string" && body.error.startsWith("Empresa indisponível")) {
      setActiveCompanyId(user.uid, null);
      window.location.reload();
    }
  }
  return res;
}
