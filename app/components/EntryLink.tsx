"use client";

import { useSyncExternalStore, type ComponentProps } from "react";
import { Link } from "@/i18n/navigation";
import { isSignedIn, rememberPlan, subscribeSignedIn } from "@/lib/knownVisitor";

/** Link de entrada da landing: quem está deslogado vai para /demo. */
export function EntryLink({ href, ...props }: ComponentProps<typeof Link> & { href: "/login" | "/register" | `/register?${string}` }) {
  // No servidor assume deslogado (o HTML já sai apontando para a demo).
  const signedIn = useSyncExternalStore(subscribeSignedIn, isSignedIn, () => false);
  return <Link {...props} href={signedIn ? href : "/demo"} onClick={() => rememberPlan(href)} />;
}
