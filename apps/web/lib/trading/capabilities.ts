import type { EffectivePlan } from "@/lib/billing/entitlement";
import type { ExecutionMode } from "./types";

export function tradingCapabilities(plan: EffectivePlan) {
  const pro = plan === "pro" || plan === "elite";
  const elite = plan === "elite";
  return {
    brokerConnection: pro,
    paperTrading: pro,
    manualExecution: pro,
    semiAutoExecution: pro,
    autoExecution: elite,
    advancedRiskControls: elite,
    portfolioAutomation: elite,
    maxAutomationRules: elite ? null : pro ? 2 : 0,
    maxBrokerAccounts: elite ? null : pro ? 1 : 0,
  };
}
export function modeEntitled(plan: EffectivePlan, mode: ExecutionMode) {
  const c = tradingCapabilities(plan);
  return (
    mode === "analysis" ||
    (mode === "paper"
      ? c.paperTrading
      : mode === "manual"
        ? c.manualExecution
        : mode === "semi_auto"
          ? c.semiAutoExecution
          : c.autoExecution)
  );
}
