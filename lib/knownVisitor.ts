// Espelha "há uma conta logada agora" (gravado pelo LocaleSync). Quem está
// deslogado é mandado para a demo da Midas pelos botões da landing.
const KEY = "nexusfi:signed-in";
const EVENT = "nexusfi:signed-in-change";

export function setSignedIn(signedIn: boolean): void {
  try {
    if (signedIn) window.localStorage.setItem(KEY, "1");
    else window.localStorage.removeItem(KEY);
    window.dispatchEvent(new Event(EVENT));
  } catch {
    /* storage bloqueado — trata como deslogado */
  }
}

export function isSignedIn(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

/** Avisa quando o estado muda, nesta aba ou em outra. */
export function subscribeSignedIn(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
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
