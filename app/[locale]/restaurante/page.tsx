"use client";

export const dynamic = "force-dynamic";

import { useTranslations } from "next-intl";
import { useAuth } from "@/app/hooks/useAuth";
import { hasPermission, useAccountScope } from "@/app/hooks/useAccountScope";
import AccessDenied from "@/app/components/AccessDenied";
import Navbar from "@/app/components/Navbar";
import { PageLoader } from "@/app/components/ui";
import RestauranteModulo from "./_components/RestauranteModulo";

export default function RestaurantePage() {
  const tNav = useTranslations("nav");
  const { user, loading } = useAuth();
  const scope = useAccountScope();

  if (loading || scope.loading) return <PageLoader />;
  if (!user) return null;
  if (!scope.ownerUid || !hasPermission(scope, "restaurante")) {
    return <AccessDenied category={tNav("items.restaurante")} />;
  }
  if (scope.uid !== user.uid) return <PageLoader />;

  async function handleLogout() {
    const { getFirebase } = await import("@/lib/firebase");
    const { signOut } = await import("firebase/auth");
    const { auth } = await getFirebase();
    await signOut(auth);
  }

  return (
    <div className="flex min-h-screen flex-col" style={{ background: "var(--db-bg)" }}>
      <Navbar activePath="/restaurante" user={user} onLogout={handleLogout} hidePeriod />
      <main className="mx-auto w-full max-w-7xl px-6 pb-20 pt-8">
        <RestauranteModulo ownerUid={scope.ownerUid} />
      </main>
    </div>
  );
}
