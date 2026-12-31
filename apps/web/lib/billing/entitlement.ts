import type { SupabaseClient } from "@supabase/supabase-js";

export const SUBSCRIPTION_PLAN_VALUES = [
  "basic",
  "pro",
  "elite",
] as const;

export type SubscriptionPlan =
  (typeof SUBSCRIPTION_PLAN_VALUES)[number];

export const ADMIN_ROLE_VALUES = [
  "admin",
  "co_admin",
] as const;

export type AdminRole =
  (typeof ADMIN_ROLE_VALUES)[number];

export interface AdminRoleRow {
  role: AdminRole;
  granted_permanent_elite: boolean;
}

export type EntitlementStatus =
  | "trialing"
  | "active"
  | "past_due"
  | "canceled"
  | "expired"
  | "suspended";

export type EffectivePlan =
  | "none"
  | SubscriptionPlan;

export interface EntitlementRow {
  id: string;
  user_id: string;
  plan: SubscriptionPlan;
  status: EntitlementStatus;
  is_permanent?: boolean;
  billing_provider?: string | null;
  trial_plan: SubscriptionPlan | null;
  trial_started_at: string | null;
  trial_ends_at: string | null;
  subscription_started_at: string | null;
  current_period_starts_at: string | null;
  current_period_ends_at: string | null;
  cancel_at_period_end: boolean;
  canceled_at: string | null;
}

export interface PlanCapabilities {
  canUseBasic: boolean;
  canUsePro: boolean;
  canUseElite: boolean;

  /** Basic+ curated daily setups & signals (major pairs, H4 bias + key levels) */
  canUseBasicSetups: boolean;
  /** Pro+ full H4/H1/M15 Pulse Intelligence */
  canUseFullIntelligence: boolean;
  /** Pro+ automation access (Starter on Pro, Unlimited on Elite) */
  canUseAutomation: boolean;
  /** 0 on none/basic, 2 on pro, null (unlimited) on elite */
  maxAutomationRules: number | null;
  /** 0 on none/basic, 1 on pro, null (unlimited / multi-account) on elite */
  maxBrokerAccounts: number | null;
  /** Pro+ real-time alerts */
  canUseRealtimeAlerts: boolean;
  /** Elite priority alerts */
  canUsePriorityAlerts: boolean;
  /** Elite high-impact news shield */
  canUseNewsShield: boolean;
}

export interface EffectiveEntitlement extends PlanCapabilities {
  entitlement: EntitlementRow | null;

  effectivePlan: EffectivePlan;

  adminRole: AdminRole | null;
  isPermanent: boolean;

  hasPaidAccess: boolean;
  hasTrialAccess: boolean;

  trialActive: boolean;
  trialExpired: boolean;

  subscriptionActive: boolean;

  trialEndsAt: string | null;
  currentPeriodEndsAt: string | null;
}

export function buildPlanCapabilities(
  effectivePlan: EffectivePlan,
): PlanCapabilities {
  const canUseBasic =
    effectivePlan === "basic" ||
    effectivePlan === "pro" ||
    effectivePlan === "elite";

  const canUsePro =
    effectivePlan === "pro" ||
    effectivePlan === "elite";

  const canUseElite =
    effectivePlan === "elite";

  return {
    canUseBasic,
    canUsePro,
    canUseElite,
    canUseBasicSetups: canUseBasic,
    canUseFullIntelligence: canUsePro,
    canUseAutomation: canUsePro,
    maxAutomationRules: canUseElite ? null : canUsePro ? 2 : 0,
    maxBrokerAccounts: canUseElite ? null : canUsePro ? 1 : 0,
    canUseRealtimeAlerts: canUsePro,
    canUsePriorityAlerts: canUseElite,
    canUseNewsShield: canUseElite,
  };
}

function isFuture(
  value: string | null
): boolean {
  if (!value) {
    return false;
  }

  const timestamp =
    new Date(value).getTime();

  if (!Number.isFinite(timestamp)) {
    return false;
  }

  return timestamp > Date.now();
}

export async function getEffectiveEntitlement(
  supabase: SupabaseClient
): Promise<EffectiveEntitlement> {
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return {
      entitlement: null,

      effectivePlan: "none",

      adminRole: null,
      isPermanent: false,

      hasPaidAccess: false,
      hasTrialAccess: false,

      trialActive: false,
      trialExpired: false,

      subscriptionActive: false,

      ...buildPlanCapabilities("none"),

      trialEndsAt: null,
      currentPeriodEndsAt: null,
    };
  }

  const [entitlementResult, adminRoleResult] = await Promise.all([
    supabase
      .from("subscription_entitlements")
      .select(
        [
          "id",
          "user_id",
          "plan",
          "status",
          "is_permanent",
          "billing_provider",
          "trial_plan",
          "trial_started_at",
          "trial_ends_at",
          "subscription_started_at",
          "current_period_starts_at",
          "current_period_ends_at",
          "cancel_at_period_end",
          "canceled_at",
        ].join(",")
      )
      .eq("user_id", user.id)
      .maybeSingle(),
    supabase
      .from("admin_roles")
      .select("role,granted_permanent_elite")
      .eq("user_id", user.id)
      .maybeSingle(),
  ]);

  if (entitlementResult.error) {
    console.error(
      "Entitlement lookup failed.",
      {
        code: entitlementResult.error.code,
      }
    );

    throw new Error(
      "Unable to determine account entitlement."
    );
  }

  let adminRoleRow: AdminRoleRow | null = null;

  if (adminRoleResult.error) {
    console.warn(
      "Admin role lookup unavailable; continuing with subscription entitlement.",
      {
        code: adminRoleResult.error.code,
      }
    );
  } else if (adminRoleResult.data) {
    adminRoleRow = adminRoleResult.data as AdminRoleRow;
  }

  return evaluateEntitlement(
    entitlementResult.data as EntitlementRow | null,
    adminRoleRow
  );
}

export function evaluateEntitlement(
  entitlement: EntitlementRow | null,
  adminRoleRow: AdminRoleRow | null = null
): EffectiveEntitlement {
  const adminRole: AdminRole | null =
    adminRoleRow?.role ?? null;

  const adminPermanentElite = Boolean(
    adminRoleRow?.granted_permanent_elite
  );

  if (!entitlement) {
    if (adminPermanentElite) {
      return {
        entitlement: null,

        effectivePlan: "elite",

        adminRole,
        isPermanent: true,

        hasPaidAccess: true,
        hasTrialAccess: false,

        trialActive: false,
        trialExpired: false,

        subscriptionActive: true,

        ...buildPlanCapabilities("elite"),

        trialEndsAt: null,
        currentPeriodEndsAt: null,
      };
    }

    return {
      entitlement: null,

      effectivePlan: "none",

      adminRole,
      isPermanent: false,

      hasPaidAccess: false,
      hasTrialAccess: false,

      trialActive: false,
      trialExpired: false,

      subscriptionActive: false,

      ...buildPlanCapabilities("none"),

      trialEndsAt: null,
      currentPeriodEndsAt: null,
    };
  }

  const rowPermanent =
    entitlement.status === "active" &&
    entitlement.is_permanent === true;

  const isPermanent =
    rowPermanent || adminPermanentElite;

  const trialActive =
    entitlement.status === "trialing" &&
    isFuture(
      entitlement.trial_ends_at
    );

  const activePaidStatus =
    (entitlement.status === "active" &&
      (rowPermanent ||
        isFuture(
          entitlement.current_period_ends_at
        ))) ||
    adminPermanentElite;

  const canceledButStillPaid =
    entitlement.status === "canceled" &&
    isFuture(
      entitlement.current_period_ends_at
    );

  const subscriptionActive =
    activePaidStatus ||
    canceledButStillPaid;

  const hasPaidAccess =
    subscriptionActive;

  const hasTrialAccess =
    !hasPaidAccess &&
    trialActive &&
    entitlement.trial_plan !== null;

  const trialExpired =
    !hasPaidAccess &&
    !trialActive &&
    entitlement.trial_ends_at !== null &&
    !isFuture(
      entitlement.trial_ends_at
    );

  let effectivePlan: EffectivePlan =
    "none";

  if (adminPermanentElite) {
    effectivePlan = "elite";
  } else if (hasPaidAccess) {
    effectivePlan =
      entitlement.plan;
  } else if (
    hasTrialAccess &&
    entitlement.trial_plan
  ) {
    effectivePlan =
      entitlement.trial_plan;
  }

  return {
    entitlement,

    effectivePlan,

    adminRole,
    isPermanent,

    hasPaidAccess,
    hasTrialAccess,

    trialActive,
    trialExpired,

    subscriptionActive,

    ...buildPlanCapabilities(effectivePlan),

    trialEndsAt:
      entitlement.trial_ends_at,

    currentPeriodEndsAt:
      entitlement.current_period_ends_at,
  };
}
