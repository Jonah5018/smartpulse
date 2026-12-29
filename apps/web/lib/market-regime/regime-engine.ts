// lib/market-regime/regime-engine.ts

import type { MacroContext } from "@/lib/macro";

import type {
  RegimeAnalysis,
  MarketRegime,
  TechnicalRegimeContext,
} from "./regime-types";

export class RegimeEngine {
  static analyze(
    macro: MacroContext,
    technical?: TechnicalRegimeContext
  ): RegimeAnalysis {
    if (macro.confidence === 0) {
      if (technical) {
        return this.analyzeFromPriceStructure(technical);
      }

      return {
        regime: "transition",
        confidence: 0,
        source: "unavailable",
        title: "Market Regime Unavailable",
        description: "There is insufficient macro data to classify the market regime.",
        institutionalMessage: "Wait for verified data before drawing a regime conclusion.",
      };
    }
    const regime =
      this.classify(macro);

    return {
      regime,

      confidence:
        macro.confidence,

      source: "macro",

      title:
        this.title(regime),

      description:
        this.description(regime),

      institutionalMessage:
        this.message(
          regime,
          macro
        ),
    };
  }

  private static analyzeFromPriceStructure(
    technical: TechnicalRegimeContext
  ): RegimeAnalysis {
    if (
      technical.contextTrend !== "range" &&
      technical.multiTimeframeAlignment === "aligned"
    ) {
      const strongMomentum =
        Boolean(technical.displacementDetected) ||
        technical.breakoutState === "confirmed" ||
        technical.candlePhase === "expansion";

      return {
        regime: "trend",
        confidence: strongMomentum ? 0.8 : 0.7,
        source: "price_structure",
        title: this.title("trend"),
        description:
          "Macro release feed is unavailable; multi-timeframe price structure indicates directional continuation.",
        institutionalMessage:
          "Classified from aligned multi-timeframe price structure without directional macro release figures.",
      };
    }

    if (
      technical.contextTrend === "range" ||
      technical.candlePhase === "compression"
    ) {
      const bothRanging =
        technical.contextTrend === "range" &&
        technical.candlePhase === "compression";

      return {
        regime: "range",
        confidence: bothRanging ? 0.7 : 0.65,
        source: "price_structure",
        title: this.title("range"),
        description:
          "Macro release feed is unavailable; price structure indicates balanced range rotation.",
        institutionalMessage:
          "Classified from higher-timeframe range boundaries without directional macro release figures.",
      };
    }

    return {
      regime: "transition",
      confidence: 0.55,
      source: "price_structure",
      title: this.title("transition"),
      description:
        "Macro release feed is unavailable; timeframes are mixed or transitioning between regimes.",
      institutionalMessage:
        "Classified from multi-timeframe price structure; wait for clearer structural alignment.",
    };
  }

  private static classify(
    macro: MacroContext
  ): MarketRegime {
    if (
      macro.bias === "bearish" &&
      macro.riskLevel === "high"
    ) {
      return "risk_off";
    }

    if (
      macro.bias === "bullish" &&
      macro.confidence >= 0.75
    ) {
      return "trend";
    }

    if (
      macro.bias === "neutral"
    ) {
      return "range";
    }

    return "transition";
  }

  private static title(
    regime: MarketRegime
  ): string {
    switch (regime) {
      case "trend":
        return "Directional Trend Regime";

      case "range":
        return "Balanced Range Regime";

      case "risk_off":
        return "Defensive Risk-Off Regime";

      case "transition":
        return "Transition Regime";
    }
  }

  private static description(
    regime: MarketRegime
  ): string {
    switch (regime) {
      case "trend":
        return "Institutional conditions favor continuation over mean reversion.";

      case "range":
        return "Liquidity is rotating inside established boundaries.";

      case "risk_off":
        return "Capital preservation dominates institutional behavior.";

      case "transition":
        return "Conflicting macro signals reduce directional conviction.";
    }
  }

  private static message(
    regime: MarketRegime,
    macro: MacroContext
  ): string {
    switch (regime) {
      case "trend":
        return `Macro bias remains ${macro.bias} with improving institutional sentiment.`;

      case "range":
        return "Market participants are awaiting stronger macro confirmation before expanding positions.";

      case "risk_off":
        return `High-impact macro risk is being driven primarily by ${macro.primaryDriver ?? "upcoming economic events"}.`;

      case "transition":
        return "Institutional conviction is mixed; patience is preferable to aggression.";
    }
  }
}
