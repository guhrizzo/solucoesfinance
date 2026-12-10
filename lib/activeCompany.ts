// lib/activeCompany.ts
// Empresa (CNPJ do grupo econômico) selecionada neste navegador. Seguro pra
// importar no cliente e no servidor (só toca em storage dentro do navegador).
//
// A seleção NUNCA é fonte de verdade de autorização: o servidor revalida o
// vínculo a cada requisição (lib/apiScope.ts) e o Firestore revalida nas regras.
// Aqui ela só diz "em qual empresa esta aba está trabalhando".
//
// Por aba (sessionStorage): duas abas podem ficar em empresas diferentes sem uma
// escrever nos dados da outra. A última escolha (localStorage) só serve de
// ponto de partida pra abas novas.

export const COMPANY_HEADER = "x-company-id";

/** IDs de empresa são uids gerados pelo Firebase (alfanuméricos). */
export const COMPANY_ID_RE = /^[A-Za-z0-9]{8,64}$/;

const key = (uid: string) => `nexusfi:company:${uid}`;

function read(storage: () => Storage, uid: string): string | null | undefined {
  try {
    const v = storage().getItem(key(uid));
    if (v === null) return undefined; // nunca escolhido neste storage
    return v === "" ? null : v; // "" = escolheu explicitamente a conta principal
  } catch {
    return undefined;
  }
}

/** Empresa ativa desta aba (null = conta principal). */
export function getActiveCompanyId(uid: string): string | null {
  if (typeof window === "undefined" || !uid) return null;
  const fromTab = read(() => window.sessionStorage, uid);
  const chosen = fromTab !== undefined ? fromTab : read(() => window.localStorage, uid);
  if (!chosen || !COMPANY_ID_RE.test(chosen)) return null;
  if (fromTab === undefined) {
    try {
      window.sessionStorage.setItem(key(uid), chosen);
    } catch {
      /* ignore */
    }
  }
  return chosen;
}

export function setActiveCompanyId(uid: string, companyId: string | null): void {
  if (typeof window === "undefined" || !uid) return;
  const value = companyId && COMPANY_ID_RE.test(companyId) ? companyId : "";
  try {
    window.sessionStorage.setItem(key(uid), value);
    window.localStorage.setItem(key(uid), value);
  } catch {
    /* storage indisponível: a seleção só não persiste */
  }
}

/**
 * Troca a empresa desta aba e recarrega. O recarregamento é proposital: todas as
 * telas montam listeners do Firestore e chamadas de API a partir do escopo na
 * entrada — recarregar garante que NENHUM dado da empresa anterior sobra na tela
 * e que dados e permissões são relidos do zero para o CNPJ escolhido.
 * `path` (opcional) é uma URL já com o prefixo de idioma; sem ele, fica na mesma página.
 */
export function switchToCompany(uid: string, companyId: string | null, path?: string): void {
  setActiveCompanyId(uid, companyId);
  if (typeof window === "undefined") return;
  if (path) window.location.assign(path);
  else window.location.reload();
}
