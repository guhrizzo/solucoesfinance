// Marca "este navegador já entrou numa conta". Visitante sem a marca é
// mandado para a demo da Midas pelos botões Entrar / Testar grátis da landing.
const KEY = "nexusfi:has-signed-in";

export function markSignedIn(): void {
  try {
    window.localStorage.setItem(KEY, "1");
  } catch {
    /* storage bloqueado — segue sem marcar */
  }
}

export function hasSignedIn(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

// Plano escolhido na landing, levado através da demo até o cadastro (só nesta aba).
const PLAN_KEY = "nexusfi:chosen-plan";

export function rememberPlan(href: string): void {
  try {
    const plan = new URLSearchParams(href.split("?")[1] ?? "").get("plano");
    // Entrada sem plano limpa a escolha antiga.
    if (plan) window.sessionStorage.setItem(PLAN_KEY, plan);
    else window.sessionStorage.removeItem(PLAN_KEY);
  } catch {
    /* storage bloqueado — o cadastro cai na escolha de plano */
  }
}

export function chosenPlan(): string | null {
  try {
    return window.sessionStorage.getItem(PLAN_KEY);
  } catch {
    return null;
  }
}
