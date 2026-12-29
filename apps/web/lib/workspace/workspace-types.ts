import type { User } from "@supabase/supabase-js";

import type {
  EntitlementStatus,
  SubscriptionPlan,
} from "@/lib/billing/entitlement";
import type { TraderProfile } from "@/lib/profiles";

export interface WorkspaceSubscription {
  plan: SubscriptionPlan;

  status: EntitlementStatus;
}

export interface WorkspacePermissions {
  canUseAI: boolean;

  canExportJournal: boolean;

  canAccessAnalytics: boolean;

  canUseAdvancedMarkets: boolean;
}

export interface WorkspaceFeatureFlags {
  pulseIntelligence: boolean;

  tradingJournal: boolean;

  economicCalendar: boolean;

  aiCoach: boolean;

  brokerIntegration: boolean;
}

export interface TraderWorkspace {
  user: User;

  profile: TraderProfile;

  subscription: WorkspaceSubscription;

  permissions: WorkspacePermissions;

  featureFlags: WorkspaceFeatureFlags;
}