"use client";

import { useSyncExternalStore, type ComponentProps } from "react";
import { Link } from "@/i18n/navigation";
import { hasSignedIn, rememberPlan } from "@/lib/knownVisitor";

const subscribe = () => () => {};

/** Link de entrada da landing: quem nunca entrou neste navegador vai para /demo. */
export function EntryLink({ href, ...props }: ComponentProps<typeof Link> & { href: "/login" | "/register" | `/register?${string}` }) {
  // No servidor assume visitante novo (o HTML já sai apontando para a demo).
  const known = useSyncExternalStore(subscribe, hasSignedIn, () => false);
  return <Link {...props} href={known ? href : "/demo"} onClick={() => rememberPlan(href)} />;
}
