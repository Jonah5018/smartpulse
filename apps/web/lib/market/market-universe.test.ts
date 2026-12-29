import { describe, expect, it } from "vitest";
import {
  getPaperEligibleMarketSymbols,
  normalizeMarketSymbol,
  normalizeMarketSymbols,
} from "./market-universe";

describe("legacy market preferences", () => {
  it("matches onboarding identifiers to the analysis symbols", () => {
    expect(normalizeMarketSymbol(" gbpusd ")).toBe("GBP/USD");
    expect(normalizeMarketSymbol("XAUUSD")).toBe("XAU/USD");
  });
  it("deduplicates equivalent favorites while retaining unsupported preferences", () => {
    expect(normalizeMarketSymbols(["GBPUSD", "GBP/USD", "US30", ""])).toEqual(["GBP/USD", "US30"]);
  });
});

describe("paper-eligible market symbols", () => {
  it("derives only enabled USD-quoted instruments from MARKET_UNIVERSE", () => {
    const eligible = getPaperEligibleMarketSymbols();

    expect(eligible).toHaveLength(8);
    expect(new Set(eligible)).toEqual(
      new Set([
        "EUR/USD",
        "GBP/USD",
        "AUD/USD",
        "NZD/USD",
        "XAU/USD",
        "XAG/USD",
        "BTC/USD",
        "ETH/USD",
      ]),
    );
    expect(eligible).not.toContain("USD/JPY");
    expect(eligible).not.toContain("US30");
  });
});
