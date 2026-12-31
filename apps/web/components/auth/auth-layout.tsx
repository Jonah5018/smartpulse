import { ReactNode } from "react";

import { LegalLinks } from "@/components/legal/legal-links";

interface AuthLayoutProps {
  children: ReactNode;
}

export function AuthLayout({
  children,
}: AuthLayoutProps) {
  return (
    <div className="relative flex min-h-dvh flex-col bg-slate-950 px-4 pt-6 pb-8 sm:py-10">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top,#00d4ff18,transparent_48%)]" />

      <div className="relative z-10 mx-auto my-auto w-full max-w-md space-y-5">
        {children}

        <LegalLinks />
      </div>
    </div>
  );
}
