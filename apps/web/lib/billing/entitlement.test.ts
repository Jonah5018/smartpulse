import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  evaluateEntitlement,
  type AdminRoleRow,
  type EntitlementRow,
} from "./entitlement";

function baseRow(overrides: Partial<EntitlementRow> = {}): EntitlementRow {
  return {
    id: "ent-1",
    user_id: "user-1",
    plan: "pro",
    status: "trialing",
    is_permanent: false,
    billing_provider: null,
    trial_plan: "pro",
    trial_started_at: "2026-12-01T00:00:00.000Z",
    trial_ends_at: "2026-12-31T00:00:00.000Z",
    subscription_started_at: null,
    current_period_starts_at: null,
    current_period_ends_at: null,
    cancel_at_period_end: false,
    canceled_at: null,
    ...overrides,
  };
}

describe("evaluateEntitlement", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns no access when entitlement and admin role are both null", () => {
    const result = evaluateEntitlement(null);
    expect(result.effectivePlan).toBe("none");
    expect(result.adminRole).toBeNull();
    expect(result.isPermanent).toBe(false);
    expect(result.canUseBasic).toBe(false);
    expect(result.canUsePro).toBe(false);
    expect(result.canUseElite).toBe(false);
    expect(result.trialActive).toBe(false);
    expect(result.trialExpired).toBe(false);
  });

  it("grants Pro access during an active 30-calendar-day trial", () => {
    const result = evaluateEntitlement(baseRow());
    expect(result.effectivePlan).toBe("pro");
    expect(result.trialActive).toBe(true);
    expect(result.trialExpired).toBe(false);
    expect(result.hasTrialAccess).toBe(true);
    expect(result.hasPaidAccess).toBe(false);
    expect(result.canUseBasic).toBe(true);
    expect(result.canUsePro).toBe(true);
    expect(result.canUseElite).toBe(false);
  });

  it("automatically gates Pro and Elite access once the 30-day trial expires", () => {
    vi.setSystemTime(new Date("2026-12-31T00:00:01.000Z"));
    const result = evaluateEntitlement(baseRow());
    expect(result.effectivePlan).toBe("none");
    expect(result.trialActive).toBe(false);
    expect(result.trialExpired).toBe(true);
    expect(result.hasTrialAccess).toBe(false);
    expect(result.canUseBasic).toBe(false);
    expect(result.canUsePro).toBe(false);
    expect(result.canUseElite).toBe(false);
  });

  it("grants never-expiring Elite access for permanent active entitlements", () => {
    const ownerRow = baseRow({
      plan: "elite",
      status: "active",
      is_permanent: true,
      billing_provider: "internal_admin",
      trial_plan: null,
      trial_started_at: null,
      trial_ends_at: null,
      subscription_started_at: "2026-12-01T00:00:00.000Z",
      current_period_starts_at: "2026-12-01T00:00:00.000Z",
      current_period_ends_at: null,
    });
    const adminRole: AdminRoleRow = {
      role: "admin",
      granted_permanent_elite: true,
    };

    // Even far in the future, permanent Elite never expires.
    vi.setSystemTime(new Date("2035-01-01T00:00:00.000Z"));
    const result = evaluateEntitlement(ownerRow, adminRole);

    expect(result.effectivePlan).toBe("elite");
    expect(result.adminRole).toBe("admin");
    expect(result.isPermanent).toBe(true);
    expect(result.hasPaidAccess).toBe(true);
    expect(result.subscriptionActive).toBe(true);
    expect(result.canUseBasic).toBe(true);
    expect(result.canUsePro).toBe(true);
    expect(result.canUseElite).toBe(true);
    expect(result.trialExpired).toBe(false);
  });

  it("grants defense-in-depth permanent Elite for co_admin even if entitlement row is missing", () => {
    const result = evaluateEntitlement(null, {
      role: "co_admin",
      granted_permanent_elite: true,
    });

    expect(result.effectivePlan).toBe("elite");
    expect(result.adminRole).toBe("co_admin");
    expect(result.isPermanent).toBe(true);
    expect(result.hasPaidAccess).toBe(true);
    expect(result.canUseBasic).toBe(true);
    expect(result.canUsePro).toBe(true);
    expect(result.canUseElite).toBe(true);
  });

  it("does NOT allow non-permanent active rows with null current_period_ends_at to bypass expiry", () => {
    const misconfigured = baseRow({
      plan: "elite",
      status: "active",
      is_permanent: false,
      trial_plan: null,
      trial_started_at: null,
      trial_ends_at: null,
      current_period_ends_at: null,
    });

    const result = evaluateEntitlement(misconfigured);
    expect(result.effectivePlan).toBe("none");
    expect(result.isPermanent).toBe(false);
    expect(result.hasPaidAccess).toBe(false);
    expect(result.canUseElite).toBe(false);
  });

  it("does not report trialExpired when a user with an old expired trial is upgraded to permanent Elite", () => {
    vi.setSystemTime(new Date("2027-02-01T00:00:00.000Z"));
    const upgraded = baseRow({
      plan: "elite",
      status: "active",
      is_permanent: true,
      billing_provider: "internal_admin",
      trial_plan: "pro",
      trial_started_at: "2026-12-01T00:00:00.000Z",
      trial_ends_at: "2026-12-31T00:00:00.000Z",
      current_period_ends_at: null,
    });

    const result = evaluateEntitlement(upgraded, {
      role: "co_admin",
      granted_permanent_elite: true,
    });

    expect(result.effectivePlan).toBe("elite");
    expect(result.isPermanent).toBe(true);
    expect(result.trialExpired).toBe(false);
    expect(result.canUseElite).toBe(true);
  });

  it("honors active time-bounded paid subscriptions until period end", () => {
    const paid = baseRow({
      plan: "elite",
      status: "active",
      is_permanent: false,
      trial_plan: null,
      trial_started_at: null,
      trial_ends_at: null,
      subscription_started_at: "2026-12-01T00:00:00.000Z",
      current_period_starts_at: "2026-12-01T00:00:00.000Z",
      current_period_ends_at: "2027-01-01T00:00:00.000Z",
    });

    const activeResult = evaluateEntitlement(paid);
    expect(activeResult.effectivePlan).toBe("elite");
    expect(activeResult.isPermanent).toBe(false);
    expect(activeResult.hasPaidAccess).toBe(true);
    expect(activeResult.canUseElite).toBe(true);

    vi.setSystemTime(new Date("2027-01-02T00:00:00.000Z"));
    const expiredResult = evaluateEntitlement(paid);
    expect(expiredResult.effectivePlan).toBe("none");
    expect(expiredResult.hasPaidAccess).toBe(false);
    expect(expiredResult.canUseElite).toBe(false);
  });

  it("maps tier capabilities accurately across none, basic, pro, and elite", () => {
    const none = evaluateEntitlement(null);
    expect(none.canUseBasicSetups).toBe(false);
    expect(none.maxAutomationRules).toBe(0);
    expect(none.maxBrokerAccounts).toBe(0);
    expect(none.canUseNewsShield).toBe(false);

    const basic = evaluateEntitlement(
      baseRow({
        plan: "basic",
        status: "active",
        trial_plan: null,
        trial_started_at: null,
        trial_ends_at: null,
        current_period_starts_at: "2026-12-01T00:00:00.000Z",
        current_period_ends_at: "2027-01-01T00:00:00.000Z",
      }),
    );
    expect(basic.canUseBasicSetups).toBe(true);
    expect(basic.canUseFullIntelligence).toBe(false);
    expect(basic.canUseAutomation).toBe(false);
    expect(basic.maxAutomationRules).toBe(0);
    expect(basic.maxBrokerAccounts).toBe(0);

    const pro = evaluateEntitlement(baseRow());
    expect(pro.canUseBasicSetups).toBe(true);
    expect(pro.canUseFullIntelligence).toBe(true);
    expect(pro.canUseAutomation).toBe(true);
    expect(pro.maxAutomationRules).toBe(2);
    expect(pro.maxBrokerAccounts).toBe(1);
    expect(pro.canUseRealtimeAlerts).toBe(true);
    expect(pro.canUsePriorityAlerts).toBe(false);
    expect(pro.canUseNewsShield).toBe(false);

    const elite = evaluateEntitlement(
      baseRow({
        plan: "elite",
        status: "active",
        trial_plan: null,
        trial_started_at: null,
        trial_ends_at: null,
        current_period_starts_at: "2026-12-01T00:00:00.000Z",
        current_period_ends_at: "2027-01-01T00:00:00.000Z",
      }),
    );
    expect(elite.canUseBasicSetups).toBe(true);
    expect(elite.canUseFullIntelligence).toBe(true);
    expect(elite.canUseAutomation).toBe(true);
    expect(elite.maxAutomationRules).toBeNull();
    expect(elite.maxBrokerAccounts).toBeNull();
    expect(elite.canUseRealtimeAlerts).toBe(true);
    expect(elite.canUsePriorityAlerts).toBe(true);
    expect(elite.canUseNewsShield).toBe(true);
  });
});
