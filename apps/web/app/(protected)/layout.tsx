import {
  ReactNode,
} from "react";

import {
  redirect,
} from "next/navigation";

import {
  ProtectedProviders,
} from "@/components/providers/protected-providers";

import {
  LegalAcceptanceRepository,
} from "@/lib/legal/legal-acceptance-repository";

import {
  getUserNotificationPreferences,
} from "@/lib/notifications/preferences";

import {
  createClient,
} from "@/lib/supabase/server";

interface ProtectedLayoutProps {
  children: ReactNode;
}

export default async function ProtectedLayout({
  children,
}: ProtectedLayoutProps) {
  const supabase =
    await createClient();

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    redirect("/login");
  }

  const [hasCurrentLegalAcceptance, notificationPreferences, profileRes] =
    await Promise.all([
      LegalAcceptanceRepository.hasCurrentAcceptance(supabase, user.id),
      getUserNotificationPreferences(supabase, user.id),
      supabase
        .from("profiles")
        .select("timezone")
        .eq("id", user.id)
        .maybeSingle(),
    ]);

  if (!hasCurrentLegalAcceptance) {
    redirect("/legal-consent");
  }

  const timezone =
    (profileRes.data as { timezone?: string | null } | null)?.timezone ?? "UTC";

  return (
    <ProtectedProviders
      notificationPreferences={notificationPreferences}
      timezone={timezone}
    >
      {children}
    </ProtectedProviders>
  );
}
