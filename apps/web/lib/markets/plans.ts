import type { SubscriptionPlan } from "@/lib/billing/entitlement";

export const SUBSCRIPTION_PLANS = {
  basic: "Basic",

  pro: "Pro",

  elite: "Elite",
} as const satisfies Record<SubscriptionPlan, string>;