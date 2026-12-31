import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  XCircle,
} from "lucide-react";
import { requireTrader } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getEffectiveEntitlement } from "@/lib/billing/entitlement";
import { getUsdFxRates } from "@/lib/billing/fx";
import { isPaystackConfigured } from "@/lib/billing/paystack";
import { detectPreferredCurrency } from "@/lib/billing/pricing";
import { DashboardShell } from "@/components/layout/dashboard-shell";
import { PageHeading } from "@/components/workspace/page-heading";
import { BillingPlansPanel } from "@/components/billing/billing-plans-panel";

interface BillingPageProps {
  searchParams: Promise<{
    status?: string | string[];
    plan?: string | string[];
    reference?: string | string[];
    reason?: string | string[];
  }>;
}

interface PaymentHistoryRow {
  id: string;
  reference: string;
  plan: string;
  usd_amount: number;
  currency: string;
  amount_minor: number;
  status: string;
  paid_at: string | null;
  created_at: string;
}

function firstParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }
  return value ?? null;
}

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

function formatNgnFromKobo(amountMinor: number): string {
  const naira = Math.round(Number(amountMinor) / 100);
  return `₦${naira.toLocaleString("en-US")}`;
}

export default async function BillingPage({ searchParams }: BillingPageProps) {
  const [{ profile }, resolvedParams, fxRates] = await Promise.all([
    requireTrader(),
    searchParams,
    getUsdFxRates(),
  ]);

  const client = await createClient();
  const [entitlement, txResult] = await Promise.all([
    getEffectiveEntitlement(client),
    client
      .from("payment_transactions")
      .select(
        "id, reference, plan, usd_amount, currency, amount_minor, status, paid_at, created_at",
      )
      .order("created_at", { ascending: false })
      .limit(10),
  ]);

  const transactions: PaymentHistoryRow[] =
    !txResult.error && Array.isArray(txResult.data)
      ? (txResult.data as PaymentHistoryRow[])
      : [];

  const checkoutStatus = firstParam(resolvedParams.status);
  const checkoutPlan = firstParam(resolvedParams.plan);
  const checkoutReference = firstParam(resolvedParams.reference);

  let statusTitle = "No active plan";
  let statusDescription =
    "Your account does not currently have an active Basic, Pro, or Elite entitlement. Subscribe below to unlock your trading workspace.";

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
        ? "Elite plan"
        : `${entitlement.effectivePlan.charAt(0).toUpperCase()}${entitlement.effectivePlan.slice(1)} plan`;
    statusDescription = endsOn
      ? `Your active subscription is valid through ${endsOn} UTC.`
      : "Your subscription entitlement is active.";
  } else if (entitlement.trialActive && entitlement.effectivePlan !== "none") {
    const remaining = daysRemaining(entitlement.trialEndsAt);
    const endsOn = formatUtcDate(entitlement.trialEndsAt);
    statusTitle = "30-day Pro trial active";
    statusDescription =
      remaining !== null && endsOn
        ? `You have full Pro access for ${remaining === 1 ? "1 more day" : `${remaining} more days`} (through ${endsOn} UTC). Subscribe any time to continue uninterrupted.`
        : "Your 30-day Pro trial is active. Subscribe any time to continue uninterrupted.";
  } else if (entitlement.trialExpired) {
    const endedOn = formatUtcDate(entitlement.trialEndsAt);
    statusTitle = "Pro trial expired";
    statusDescription = endedOn
      ? `Your 30-day Pro trial ended on ${endedOn} UTC. Subscribe below to restore setups, Pulse Intelligence, and automation.`
      : "Your 30-day Pro trial has ended. Subscribe below to restore setups, Pulse Intelligence, and automation.";
  }

  return (
    <DashboardShell profile={profile}>
      <div className="mx-auto max-w-6xl space-y-7">
        <PageHeading
          eyebrow="Account"
          title="Billing & Plans"
          description="Manage your SmartPulse subscription, currency display, and payment history."
        />

        {checkoutStatus === "success" && (
          <div
            role="status"
            className="flex items-start gap-3 rounded-2xl border border-emerald-500/40 bg-emerald-950/30 p-4 text-sm text-emerald-100"
          >
            <CheckCircle2
              size={20}
              className="mt-0.5 shrink-0 text-emerald-400"
              aria-hidden="true"
            />
            <div>
              <p className="font-semibold">
                Payment confirmed
                {checkoutPlan
                  ? ` — ${checkoutPlan.charAt(0).toUpperCase()}${checkoutPlan.slice(1)} plan active`
                  : ""}
              </p>
              <p className="mt-1 text-xs text-emerald-200/80">
                Your SmartPulse entitlement has been activated for 30 calendar
                days.
                {checkoutReference ? ` Ref: ${checkoutReference}` : ""}
              </p>
            </div>
          </div>
        )}

        {checkoutStatus === "cancelled" && (
          <div
            role="status"
            className="flex items-start gap-3 rounded-2xl border border-amber-500/40 bg-amber-950/25 p-4 text-sm text-amber-100"
          >
            <AlertTriangle
              size={20}
              className="mt-0.5 shrink-0 text-amber-400"
              aria-hidden="true"
            />
            <div>
              <p className="font-semibold">Checkout was cancelled</p>
              <p className="mt-1 text-xs text-amber-200/80">
                No charge was completed. You can select a plan below whenever
                you are ready.
              </p>
            </div>
          </div>
        )}

        {(checkoutStatus === "failed" || checkoutStatus === "error") && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-2xl border border-rose-500/40 bg-rose-950/30 p-4 text-sm text-rose-100"
          >
            <XCircle
              size={20}
              className="mt-0.5 shrink-0 text-rose-400"
              aria-hidden="true"
            />
            <div>
              <p className="font-semibold">Payment could not be verified</p>
              <p className="mt-1 text-xs text-rose-200/80">
                If your card or bank was debited, your access will activate
                automatically once Paystack webhook confirmation arrives.
                {checkoutReference ? ` Ref: ${checkoutReference}` : ""}
              </p>
            </div>
          </div>
        )}

        <section className="sp-panel">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <div className="mb-4 inline-flex rounded-2xl bg-cyan-500/10 p-3.5 text-cyan-400">
                <CreditCard size={24} />
              </div>
              <h2 className="text-2xl font-semibold">{statusTitle}</h2>
              <p className="mt-2 max-w-2xl text-sm leading-7 text-slate-300">
                {statusDescription}
              </p>
            </div>

            <div className="flex flex-wrap gap-3">
              <Link href="/dashboard" className="sp-button-secondary">
                Back to workspace
              </Link>
              <Link href="/settings" className="sp-button-secondary">
                Account settings
              </Link>
            </div>
          </div>
        </section>

        <BillingPlansPanel
          effectivePlan={entitlement.effectivePlan}
          hasPaidAccess={entitlement.hasPaidAccess}
          isPermanent={entitlement.isPermanent}
          fxRates={fxRates}
          paystackConfigured={isPaystackConfigured()}
          defaultCurrency={detectPreferredCurrency(null, profile.timezone)}
        />

        {transactions.length > 0 && (
          <section className="sp-panel space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-100">
                Recent payments
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                Verified Paystack transactions linked to your SmartPulse account.
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[540px] text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="pb-3 font-medium">Date</th>
                    <th className="pb-3 font-medium">Plan</th>
                    <th className="pb-3 font-medium">Amount</th>
                    <th className="pb-3 font-medium">Status</th>
                    <th className="pb-3 font-medium">Reference</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 text-slate-200">
                  {transactions.map((tx) => (
                    <tr key={tx.id}>
                      <td className="py-3 text-slate-300">
                        {formatUtcDate(tx.paid_at ?? tx.created_at) ?? "—"}
                      </td>
                      <td className="py-3 font-medium capitalize">
                        {tx.plan}
                      </td>
                      <td className="py-3">
                        ${Number(tx.usd_amount).toFixed(0)} USD{" "}
                        <span className="text-slate-400">
                          ({formatNgnFromKobo(tx.amount_minor)})
                        </span>
                      </td>
                      <td className="py-3">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-medium capitalize ${
                            tx.status === "succeeded"
                              ? "border border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                              : tx.status === "pending"
                                ? "border border-amber-500/30 bg-amber-500/10 text-amber-300"
                                : "border border-slate-700 bg-slate-800 text-slate-400"
                          }`}
                        >
                          {tx.status}
                        </span>
                      </td>
                      <td className="py-3 font-mono text-[11px] text-slate-400">
                        {tx.reference}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
    </DashboardShell>
  );
}
