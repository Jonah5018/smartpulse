import type {
  MarketStructureAnalysis,
} from "@/lib/market-structure";

import type {
  LiquidityMap,
} from "@/lib/institutional/liquidity";

import type {
  OrderBlock,
} from "@/lib/institutional/order-block";

import type {
  FairValueGap,
} from "@/lib/imbalance";

import type {
  PremiumDiscountArray,
} from "@/lib/institutional/premium-discount";

import type {
  Displacement,
} from "@/lib/institutional/displacement";

import type {
  ConfluenceResult,
} from "./confluence-types";

export class ConfluenceEngine {
  static evaluate(
    structure: MarketStructureAnalysis,
    liquidity: LiquidityMap,
    orderBlock: OrderBlock | null,
    fvg: FairValueGap | null,
    premiumDiscount: PremiumDiscountArray,
    displacement: Displacement,
    evidence?: {
      direction: "buy" | "sell" | "neutral";
      conflict: boolean;
      zoneUsable: boolean;
      breakoutConfirmed: boolean;
    }
  ): ConfluenceResult {
    const expectedDirection =
      evidence?.direction === "buy" ? "bullish"
        : evidence?.direction === "sell" ? "bearish" : null;

    let score = 0;
    let confirmations = 0;

    const breakdown = {
      structure: 0,
      liquidity: 0,
      orderBlock: 0,
      fairValueGap: 0,
      premiumDiscount: 0,
      displacement: 0,
    };

    /* ---------------------------------- */
    /* Market Structure (25)              */
    /* ---------------------------------- */

    const structureAligned =
      !evidence ||
      (expectedDirection !== null &&
        structure.trend === expectedDirection);

    if (
      structureAligned &&
      (structure.latestEvent === "bos" ||
        structure.latestEvent === "mss")
    ) {
      breakdown.structure = 25;
      score += 25;
      confirmations++;
    } else if (
      structureAligned &&
      structure.latestEvent === "choch"
    ) {
      breakdown.structure = 18;
      score += 18;
      confirmations++;
    }

    /* ---------------------------------- */
    /* Liquidity Sweep (20)               */
    /* ---------------------------------- */

    if (
      liquidity.latestSweep?.detected && (!evidence ||
        liquidity.latestSweep.direction === expectedDirection)
    ) {
      breakdown.liquidity = 20;
      score += 20;
      confirmations++;
    }

    /* ---------------------------------- */
    /* Order Block (15)                   */
    /* ---------------------------------- */

    if (orderBlock?.detected && (!evidence || evidence.zoneUsable)) {
      breakdown.orderBlock = 15;
      score += 15;
      confirmations++;
    }

    /* ---------------------------------- */
    /* Fair Value Gap (10)                */
    /* ---------------------------------- */

    if (fvg && !fvg.isMitigated && fvg.mitigationPercent < 100 && fvg.strength >= 60 &&
      (!evidence || fvg.direction === expectedDirection)) {
      breakdown.fairValueGap = 10;
      score += 10;
      confirmations++;
    }

    /* ---------------------------------- */
    /* Premium / Discount (10)            */
    /* ---------------------------------- */

    if (
      premiumDiscount.zone ===
      "discount" && (!evidence || evidence.direction === "buy")
    ) {
      breakdown.premiumDiscount = 10;
      score += 10;
      confirmations++;
    } else if (
      premiumDiscount.zone ===
      "premium" && (!evidence || evidence.direction === "sell")
    ) {
      breakdown.premiumDiscount = 10;
      score += 10;
      confirmations++;
    }

    /* ---------------------------------- */
    /* Displacement (20)                  */
    /* ---------------------------------- */

    if (
      displacement.detected && (!evidence ||
        displacement.direction === expectedDirection)
    ) {
      const weighted =
        Math.round(
          (Math.min(
            displacement.strength,
            100
          ) /
            100) *
            20
        );

      breakdown.displacement =
        weighted;

      score += weighted;

      confirmations++;
    }

    score = Math.min(score, 100);

    const grade =
      score >= 90
        ? "A+"
        : score >= 80
        ? "A"
        : score >= 65
        ? "B"
        : "C";

    return {
      score,
      grade,
      confirmations,
      breakdown,
      valid: score >= 65 && (!evidence || (!evidence.conflict && evidence.breakoutConfirmed)),
    };
  }
}