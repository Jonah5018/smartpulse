import {
  SUBSCRIPTION_PLAN_VALUES,
  type SubscriptionPlan,
} from "./entitlement";

export const DISPLAY_CURRENCIES = [
  "USD",
  "NGN",
  "GHS",
  "ZAR",
  "CAD",
  "GBP",
  "EUR",
] as const;

export type DisplayCurrency = (typeof DISPLAY_CURRENCIES)[number];

export type FxRateMap = Record<DisplayCurrency, number>;

export interface FxRatesSnapshot {
  base: "USD";
  rates: FxRateMap;
  source: "live" | "fallback";
  fetchedAt: string;
}

export interface PlanDefinition {
  id: SubscriptionPlan;
  name: string;
  usdMonthlyPrice: number;
  tagline: string;
  badge?: string;
  highlighted?: boolean;
  features: readonly string[];
  limits: {
    maxAutomationRules: number | null;
    maxBrokerAccounts: number | null;
  };
}

export const PLAN_CATALOG: Record<SubscriptionPlan, PlanDefinition> = {
  basic: {
    id: "basic",
    name: "Basic",
    usdMonthlyPrice: 19,
    tagline: "Structured daily trade setups and disciplined trade journaling.",
    features: [
      "Curated daily trade setups & signals (major pairs, H4 bias + key levels)",
      "Full Trading Journal & performance review",
      "Basic market overview & session status",
    ],
    limits: {
      maxAutomationRules: 0,
      maxBrokerAccounts: 0,
    },
  },
  pro: {
    id: "pro",
    name: "Pro",
    usdMonthlyPrice: 49,
    tagline: "Full multi-timeframe Pulse Intelligence with starter automation.",
    badge: "Most Popular",
    highlighted: true,
    features: [
      "Everything in Basic",
      "Full H4 / H1 / M15 Pulse Intelligence & institutional confluence",
      "Starter Automation (up to 2 active rules)",
      "1 MT5 / broker connection slot",
      "Real-time market alerts",
    ],
    limits: {
      maxAutomationRules: 2,
      maxBrokerAccounts: 1,
    },
  },
  elite: {
    id: "elite",
    name: "Elite",
    usdMonthlyPrice: 99,
    tagline: "Institutional-grade execution depth, unlimited rules, and news protection.",
    badge: "Institutional",
    features: [
      "Everything in Pro",
      "Unlimited automation rules",
      "Multi-account MT5 / broker connections",
      "Priority alerts & execution queue",
      "High-impact news shield",
    ],
    limits: {
      maxAutomationRules: null,
      maxBrokerAccounts: null,
    },
  },
};

export const ORDERED_PLANS: readonly PlanDefinition[] =
  SUBSCRIPTION_PLAN_VALUES.map((plan) => PLAN_CATALOG[plan]);

export const CURRENCY_META: Record<
  DisplayCurrency,
  { code: DisplayCurrency; label: string; symbol: string; zeroDecimal: boolean }
> = {
  USD: { code: "USD", label: "USD ($)", symbol: "$", zeroDecimal: false },
  NGN: { code: "NGN", label: "NGN (₦)", symbol: "₦", zeroDecimal: true },
  GHS: { code: "GHS", label: "GHS (₵)", symbol: "GH₵", zeroDecimal: true },
  ZAR: { code: "ZAR", label: "ZAR (R)", symbol: "R", zeroDecimal: true },
  CAD: { code: "CAD", label: "CAD (C$)", symbol: "CA$", zeroDecimal: false },
  GBP: { code: "GBP", label: "GBP (£)", symbol: "£", zeroDecimal: false },
  EUR: { code: "EUR", label: "EUR (€)", symbol: "€", zeroDecimal: false },
};

export function isSubscriptionPlan(value: unknown): value is SubscriptionPlan {
  return (
    typeof value === "string" &&
    (SUBSCRIPTION_PLAN_VALUES as readonly string[]).includes(value)
  );
}

export function isDisplayCurrency(value: unknown): value is DisplayCurrency {
  return (
    typeof value === "string" &&
    (DISPLAY_CURRENCIES as readonly string[]).includes(value)
  );
}

const EUROZONE_TIMEZONES = new Set([
  "Europe/Amsterdam",
  "Europe/Athens",
  "Europe/Berlin",
  "Europe/Bratislava",
  "Europe/Brussels",
  "Europe/Dublin",
  "Europe/Helsinki",
  "Europe/Lisbon",
  "Europe/Ljubljana",
  "Europe/Luxembourg",
  "Europe/Madrid",
  "Europe/Malta",
  "Europe/Nicosia",
  "Europe/Paris",
  "Europe/Riga",
  "Europe/Rome",
  "Europe/Tallinn",
  "Europe/Vienna",
  "Europe/Vilnius",
  "Europe/Zagreb",
]);

const CANADA_TIMEZONES = new Set([
  "America/Edmonton",
  "America/Halifax",
  "America/Moncton",
  "America/Montreal",
  "America/Regina",
  "America/St_Johns",
  "America/Toronto",
  "America/Vancouver",
  "America/Winnipeg",
]);

const EUROZONE_REGIONS = new Set([
  "AT",
  "BE",
  "CY",
  "DE",
  "EE",
  "ES",
  "FI",
  "FR",
  "GR",
  "HR",
  "IE",
  "IT",
  "LT",
  "LU",
  "LV",
  "MT",
  "NL",
  "PT",
  "SI",
  "SK",
]);

/**
 * Automatically maps browser timezone and locale to the best display currency.
 * Timezone takes priority because many international traders run en-US browsers
 * while residing in Nigeria, Ghana, South Africa, the UK, Canada, or Europe.
 */
export function detectPreferredCurrency(
  locale?: string | null,
  timeZone?: string | null,
): DisplayCurrency {
  const tz = timeZone?.trim() ?? "";

  if (tz === "Africa/Lagos") return "NGN";
  if (tz === "Africa/Accra") return "GHS";
  if (tz === "Africa/Johannesburg") return "ZAR";
  if (tz === "Europe/London") return "GBP";
  if (CANADA_TIMEZONES.has(tz)) return "CAD";
  if (EUROZONE_TIMEZONES.has(tz)) return "EUR";

  const normalizedLocale = locale?.trim() ?? "";
  const regionMatch = normalizedLocale.match(/[-_]([A-Za-z]{2})\b/);
  const region = regionMatch?.[1]?.toUpperCase();

  if (region === "NG") return "NGN";
  if (region === "GH") return "GHS";
  if (region === "ZA") return "ZAR";
  if (region === "GB") return "GBP";
  if (region === "CA") return "CAD";
  if (region && EUROZONE_REGIONS.has(region)) return "EUR";

  return "USD";
}

export function formatLocalizedPrice(
  usdAmount: number,
  currency: DisplayCurrency,
  rates: FxRateMap,
): string {
  const rate = rates[currency] ?? 1;
  const converted = usdAmount * rate;
  const meta = CURRENCY_META[currency];

  const rounded = meta.zeroDecimal
    ? Math.round(converted)
    : currency === "USD"
      ? usdAmount
      : Math.round(converted);

  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
      minimumFractionDigits: 0,
    }).format(rounded);
  } catch {
    return `${meta.symbol}${rounded.toLocaleString("en-US")}`;
  }
}

export function convertUsdToNgnKobo(
  usdAmount: number,
  ngnRate: number,
): {
  usdAmount: number;
  fxRate: number;
  ngnAmount: number;
  koboAmount: number;
} {
  if (!Number.isFinite(usdAmount) || usdAmount <= 0) {
    throw new Error("USD amount must be a positive number.");
  }

  if (!Number.isFinite(ngnRate) || ngnRate <= 0) {
    throw new Error("NGN FX rate must be a positive number.");
  }

  const ngnAmount = Math.round(usdAmount * ngnRate);
  const koboAmount = ngnAmount * 100;

  if (!Number.isSafeInteger(koboAmount) || koboAmount <= 0) {
    throw new Error("Converted kobo amount is invalid.");
  }

  return {
    usdAmount,
    fxRate: Number(ngnRate.toFixed(6)),
    ngnAmount,
    koboAmount,
  };
}
