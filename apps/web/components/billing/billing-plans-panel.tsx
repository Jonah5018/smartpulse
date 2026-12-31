"use client";

import { useState, useSyncExternalStore } from "react";
import {
  Check,
  Globe,
  Loader2,
  Lock,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { EffectivePlan, SubscriptionPlan } from "@/lib/billing/entitlement";
import {
  CURRENCY_META,
  DISPLAY_CURRENCIES,
  ORDERED_PLANS,
  detectPreferredCurrency,
  formatLocalizedPrice,
  isDisplayCurrency,
  type DisplayCurrency,
  type FxRatesSnapshot,
} from "@/lib/billing/pricing";

const STORAGE_KEY = "sp.billing.currency";
const CURRENCY_CHANGE_EVENT = "sp-billing-currency-change";

function subscribeCurrency(callback: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) callback();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CURRENCY_CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CURRENCY_CHANGE_EVENT, callback);
  };
}

function readClientCurrency(fallback: DisplayCurrency): DisplayCurrency {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (isDisplayCurrency(saved)) {
      return saved;
    }

    return detectPreferredCurrency(
      window.navigator.language,
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    );
  } catch {
    return fallback;
  }
}

interface BillingPlansPanelProps {
  effectivePlan: EffectivePlan;
  hasPaidAccess: boolean;
  isPermanent: boolean;
  fxRates: FxRatesSnapshot;
  paystackConfigured: boolean;
  defaultCurrency?: DisplayCurrency;
}

const PLAN_RANK: Record<EffectivePlan, number> = {
  none: 0,
  basic: 1,
  pro: 2,
  elite: 3,
};

export function BillingPlansPanel({
  effectivePlan,
  hasPaidAccess,
  isPermanent,
  fxRates,
  paystackConfigured,
  defaultCurrency = "USD",
}: BillingPlansPanelProps) {
  const storedCurrency = useSyncExternalStore(
    subscribeCurrency,
    () => readClientCurrency(defaultCurrency),
    () => defaultCurrency,
  );
  const [overrideCurrency, setOverrideCurrency] =
    useState<DisplayCurrency | null>(null);
  const currency = overrideCurrency ?? storedCurrency;
  const [loadingPlan, setLoadingPlan] = useState<SubscriptionPlan | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  function handleCurrencyChange(next: DisplayCurrency) {
    setOverrideCurrency(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
      window.dispatchEvent(new Event(CURRENCY_CHANGE_EVENT));
    } catch {
      // Fallback state already updated above
    }
  }

  async function handleCheckout(plan: SubscriptionPlan) {
    if (isPermanent || loadingPlan) {
      return;
    }

    setErrorMessage(null);
    setLoadingPlan(plan);

    try {
      const response = await fetch("/api/billing/paystack/initialize", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ plan }),
      });

      const payload = (await response.json().catch(() => null)) as {
        authorization_url?: string;
        error?: string;
      } | null;

      if (!response.ok || !payload?.authorization_url) {
        setErrorMessage(
          payload?.error ||
            "Unable to initialize Paystack checkout right now. Please try again.",
        );
        setLoadingPlan(null);
        return;
      }

      window.location.assign(payload.authorization_url);
    } catch {
      setErrorMessage(
        "Network error while connecting to Paystack. Please check your connection and try again.",
      );
      setLoadingPlan(null);
    }
  }

  function buttonLabel(plan: SubscriptionPlan): string {
    if (isPermanent) {
      return "Permanent Elite Active";
    }
    if (hasPaidAccess && effectivePlan === plan) {
      return "Extend 30 Days";
    }
    if (hasPaidAccess && PLAN_RANK[plan] > PLAN_RANK[effectivePlan]) {
      return `Upgrade to ${plan.charAt(0).toUpperCase()}${plan.slice(1)}`;
    }
    if (hasPaidAccess && PLAN_RANK[plan] < PLAN_RANK[effectivePlan]) {
      return `Switch to ${plan.charAt(0).toUpperCase()}${plan.slice(1)}`;
    }
    return `Subscribe to ${plan.charAt(0).toUpperCase()}${plan.slice(1)}`;
  }

  return (
    <section className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-semibold text-slate-100">
            Choose your SmartPulse plan
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Transparent USD base pricing displayed in your local currency.
          </p>
        </div>

        <label className="inline-flex items-center gap-2.5 self-start rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2 text-xs font-medium text-slate-300 sm:self-auto">
          <Globe size={15} className="text-cyan-400" aria-hidden="true" />
          <span>Currency</span>
          <select
            aria-label="Select display currency"
            value={currency}
            onChange={(event) => {
              if (isDisplayCurrency(event.target.value)) {
                handleCurrencyChange(event.target.value);
              }
            }}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs font-semibold text-slate-100 outline-none focus:border-cyan-400"
          >
            {DISPLAY_CURRENCIES.map((code) => (
              <option key={code} value={code}>
                {CURRENCY_META[code].label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-sm text-rose-200"
        >
          {errorMessage}
        </div>
      )}

      {!paystackConfigured && (
        <div className="sp-notice">
          Paystack server credentials are not configured in this environment.
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-3">
        {ORDERED_PLANS.map((plan) => {
          const isCurrentPaid = hasPaidAccess && effectivePlan === plan.id;
          const isBusy = loadingPlan === plan.id;
          const localPrice = formatLocalizedPrice(
            plan.usdMonthlyPrice,
            currency,
            fxRates.rates,
          );
          const ngnSettlement = formatLocalizedPrice(
            plan.usdMonthlyPrice,
            "NGN",
            fxRates.rates,
          );

          return (
            <article
              key={plan.id}
              className={`relative flex flex-col justify-between rounded-2xl border p-6 transition ${
                plan.highlighted
                  ? "border-cyan-500/50 bg-gradient-to-b from-slate-900/90 to-slate-950/90 shadow-lg shadow-cyan-950/30"
                  : "border-slate-800/90 bg-slate-900/40"
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-lg font-semibold text-slate-100">
                    {plan.name}
                  </h3>

                  {isCurrentPaid ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                      <Check size={12} aria-hidden="true" /> Active
                    </span>
                  ) : plan.badge ? (
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        plan.highlighted
                          ? "border border-cyan-400/35 bg-cyan-400/10 text-cyan-300"
                          : "border border-slate-700 bg-slate-800/70 text-slate-300"
                      }`}
                    >
                      {plan.highlighted && (
                        <Sparkles size={11} aria-hidden="true" />
                      )}
                      {plan.badge}
                    </span>
                  ) : null}
                </div>

                <p className="mt-2 min-h-[2.5rem] text-xs leading-5 text-slate-400">
                  {plan.tagline}
                </p>

                <div className="mt-5 border-y border-slate-800/80 py-4">
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-3xl font-bold tracking-tight text-slate-100">
                      {localPrice}
                    </span>
                    <span className="text-xs font-medium text-slate-400">
                      / 30 days
                    </span>
                  </div>

                  {currency !== "USD" ? (
                    <p className="mt-1 text-xs text-slate-400">
                      ${plan.usdMonthlyPrice} USD base · Settled via Paystack (
                      {ngnSettlement})
                    </p>
                  ) : (
                    <p className="mt-1 text-xs text-slate-400">
                      Settled securely in NGN ({ngnSettlement}) via Paystack
                    </p>
                  )}
                </div>

                <ul className="mt-5 space-y-3 text-sm text-slate-300">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex items-start gap-2.5">
                      <Check
                        size={16}
                        aria-hidden="true"
                        className="mt-0.5 shrink-0 text-emerald-400"
                      />
                      <span className="text-xs leading-5 text-slate-300">
                        {feature}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-6 pt-2">
                <button
                  type="button"
                  disabled={
                    isPermanent || !paystackConfigured || loadingPlan !== null
                  }
                  onClick={() => handleCheckout(plan.id)}
                  className={`w-full ${
                    plan.highlighted && !isPermanent
                      ? "sp-button-primary bg-cyan-500 text-slate-950 hover:bg-cyan-400"
                      : "sp-button-secondary w-full border-slate-700 hover:border-cyan-500/60"
                  }`}
                >
                  {isBusy ? (
                    <>
                      <Loader2
                        size={16}
                        className="animate-spin"
                        aria-hidden="true"
                      />
                      Redirecting to Paystack...
                    </>
                  ) : (
                    buttonLabel(plan.id)
                  )}
                </button>
              </div>
            </article>
          );
        })}
      </div>

      <div className="flex flex-col gap-2 rounded-xl border border-slate-800/80 bg-slate-950/60 p-4 text-xs leading-6 text-slate-400 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5">
          <ShieldCheck
            size={18}
            className="mt-0.5 shrink-0 text-emerald-400"
            aria-hidden="true"
          />
          <p>
            Payments are processed securely via Paystack in NGN so local
            Nigerian cards, bank transfers, USSD, and international
            Visa/Mastercards all work seamlessly.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-slate-500">
          <Lock size={12} aria-hidden="true" />
          <span>
            FX {fxRates.source === "live" ? "live" : "reference"}: $1 ≈ ₦
            {Math.round(fxRates.rates.NGN).toLocaleString("en-US")}
          </span>
        </div>
      </div>
    </section>
  );
}
