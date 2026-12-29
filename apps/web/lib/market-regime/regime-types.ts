// lib/market-regime/regime-types.ts

export type MarketRegime =
  | "trend"
  | "range"
  | "risk_off"
  | "transition";

export type RegimeSource =
  | "macro"
  | "price_structure"
  | "unavailable";

export interface TechnicalRegimeContext {
  contextTrend: "bullish" | "bearish" | "range";
  marketStructure: "bullish" | "bearish" | "range";
  multiTimeframeAlignment:
    | "aligned"
    | "partially_aligned"
    | "countertrend"
    | "range_context";
  candlePhase?: "compression" | "expansion" | "balanced";
  breakoutState?:
    | "none"
    | "potential"
    | "unconfirmed"
    | "confirmed"
    | "false_breakout"
    | "retest";
  displacementDetected?: boolean;
}

export interface RegimeAnalysis {
  regime: MarketRegime;

  confidence: number;

  source?: RegimeSource;

  title: string;

  description: string;

  institutionalMessage: string;
}