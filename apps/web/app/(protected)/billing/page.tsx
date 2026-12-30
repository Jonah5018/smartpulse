import Link from "next/link";
import { CreditCard, ShieldCheck } from "lucide-react";
import { requireTrader } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getEffectiveEntitlement } from "@/lib/billing/entitlement";
import { DashboardShell } from "@/components/layout/dashboard-shell";
import { PageHeading } from "@/components/workspace/page-heading";

function formatUtcDate(value: string | null): string | null {
  if (!value) {
    return null;
  }

  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    return null;
  }

  return parsed.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

function daysRemaining(value: string | null): number | null {
  if (!value) {
    return null;
  }

  const end = new Date(value).getTime();
  if (!Number.isFinite(end)) {
    return null;
  }

  return Math.max(0, Math.ceil((end - Date.now()) / (1000 * 60 * 60 * 24)));
}

export default async function BillingPage() {
  const { profile } = await requireTrader();
  const client = await createClient();
  const entitlement = await getEffectiveEntitlement(client);

  let statusTitle = "No active plan";
  let statusDescription =
    "Your account does not currently have an active Pro or Elite entitlement. Pro and Elite features remain gated until a plan is active.";

  if (entitlement.isPermanent && entitlement.effectivePlan === "elite") {
    statusTitle =
      entitlement.adminRole === "admin"
        ? "Elite · Owner (Permanent)"
        : entitlement.adminRole === "co_admin"
          ? "Elite · Co-Admin (Permanent)"
          : "Elite (Permanent)";
    statusDescription =
      "This account has permanent Elite access across SmartPulse. Access never expires and is never blocked by paywalls.";
  } else if (entitlement.hasPaidAccess && entitlement.effectivePlan !== "none") {
    const endsOn = formatUtcDate(entitlement.currentPeriodEndsAt);
    statusTitle =
      entitlement.effectivePlan === "elite"
        ? "Elite"
        : `${entitlement.effectivePlan.charAt(0).toUpperCase()}${entitlement.effectivePlan.slice(1)} plan`;
    statusDescription = endsOn
      ? `Your active subscription is valid through ${endsOn}.`
      : "Your subscription entitlement is active.";
  } else if (entitlement.trialActive && entitlement.effectivePlan !== "none") {
    const remaining = daysRemaining(entitlement.trialEndsAt);
    const endsOn = formatUtcDate(entitlement.trialEndsAt);
    statusTitle = "30-day Pro trial active";
    statusDescription =
      remaining !== null && endsOn
        ? `You have full Pro access for ${remaining === 1 ? "1 more day" : `${remaining} more days`} (through ${endsOn} UTC). After the trial ends, Pro and Elite features are gated until you subscribe.`
        : "Your 30-day Pro trial is active. After it ends, Pro and Elite features are gated until you subscribe.";
  } else if (entitlement.trialExpired) {
    const endedOn = formatUtcDate(entitlement.trialEndsAt);
    statusTitle = "Pro trial expired";
    statusDescription = endedOn
      ? `Your 30-day Pro trial ended on ${endedOn} UTC. Pro and Elite features are now gated while your journal and account settings remain available.`
      : "Your 30-day Pro trial has ended. Pro and Elite features are now gated while your journal and account settings remain available.";
  }

  return (
    <DashboardShell profile={profile}>
      <div className="mx-auto max-w-5xl space-y-7">
        <PageHeading
          eyebrow="Account"
          title="Billing"
          description="Your current SmartPulse access level and subscription status."
        />

        <section className="sp-panel">
          <div className="mb-5 inline-flex rounded-2xl bg-blue-500/10 p-4 text-blue-400">
            <CreditCard size={26} />
          </div>

          <h2 className="text-2xl font-semibold">{statusTitle}</h2>
          <p className="mt-3 max-w-2xl text-sm leading-7 text-slate-300">
            {statusDescription}
          </p>

          <div className="mt-6 flex items-start gap-3 rounded-xl border border-slate-800 bg-slate-950/50 p-4">
            <ShieldCheck size={20} className="shrink-0 text-teal-400" />
            <p className="text-sm text-slate-400">
              Online checkout is not enabled yet. Paid upgrades, renewal dates,
              and invoices will appear here once billing is connected.
            </p>
          </div>

          <div className="mt-6 flex flex-wrap gap-3">
            <Link href="/dashboard" className="sp-button-primary">
              Back to workspace
            </Link>
            <Link href="/settings" className="sp-button-secondary">
              Account settings
            </Link>
          </div>
        </section>
      </div>
    </DashboardShell>
  );
}
