import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarketRepository } from "./market-repository";
import { MarketDataService, MarketDataError } from "@/lib/providers/market-data";
import { bar } from "@/lib/testing/ohlc-fixture";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("TWELVE_DATA_CREDITS_PER_MINUTE", "30");
  MarketRepository.clearCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("shared market repository", () => {
  it("deduplicates simultaneous aliases and reuses candles across timeframe TTLs", async () => {
    const fetch = vi.spyOn(MarketDataService, "candles").mockResolvedValue([bar(0)]);
    const [first, second] = await Promise.all([
      MarketRepository.getCandles("GBPUSD", "15min"),
      MarketRepository.getCandles("gbp/usd", "15min"),
    ]);
    expect(first).toBe(second);

    // Reuses fresh M15 cache for identical and smaller outputsize requests
    await MarketRepository.getCandles("GBP/USD", "15min");
    await MarketRepository.getCandles("GBP/USD", "15min", 100);
    expect(fetch).toHaveBeenCalledTimes(1);

    // Separate timeframe triggers its own fetch
    await MarketRepository.getCandles("GBP/USD", "1h");
    expect(fetch).toHaveBeenCalledTimes(2);

    // Revalidates once M15 5-minute TTL expires
    vi.advanceTimersByTime(300_001);
    await MarketRepository.getCandles("GBP/USD", "15min");
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("batches quote baskets, shares overlapping in-flight symbols, and keeps failures missing", async () => {
    // Keep external zero-key adapters deterministic offline during this test
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Offline in unit test"));

    const fetch = vi.spyOn(MarketDataService, "quotes").mockImplementation(async (symbols) => {
      if (symbols.every((symbol) => symbol === "ETH/USD")) {
        throw new MarketDataError("Unavailable");
      }
      return symbols
        .filter((symbol) => symbol !== "ETH/USD")
        .map((symbol) => ({
          symbol,
          name: symbol,
          price: 100,
          changePercent: 1,
          bid: null,
          ask: null,
          timestamp: new Date().toISOString(),
        }));
    });
    const [first, second] = await Promise.all([
      MarketRepository.getQuotes(["GBPUSD", "EURUSD"]),
      MarketRepository.getQuotes(["GBP/USD", "ETHUSD"]),
    ]);
    expect(first.map((item) => item.symbol)).toEqual(["GBP/USD", "EUR/USD"]);
    expect(second.map((item) => item.symbol)).toEqual(["GBP/USD"]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenNthCalledWith(1, ["GBP/USD", "EUR/USD"]);
    expect(fetch).toHaveBeenNthCalledWith(2, ["ETH/USD"]);
    await MarketRepository.getQuotes(["GBPUSD"]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not cache provider failures or admit unsupported instruments", async () => {
    // Ensure fallback network adapters are offline when verifying all-provider failure path
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Offline in unit test"));

    const fetch = vi
      .spyOn(MarketDataService, "candles")
      .mockRejectedValueOnce(new MarketDataError("Unavailable"))
      .mockResolvedValue([bar(0)]);
    await expect(MarketRepository.getCandles("GBPUSD", "15min")).rejects.toThrow();
    await expect(MarketRepository.getCandles("GBPUSD", "15min")).resolves.toHaveLength(1);
    await expect(MarketRepository.getCandles("NAS100", "15min")).rejects.toThrow("Unsupported");
    await expect(MarketRepository.getQuotes(["NOTREAL"])).rejects.toThrow("Unsupported");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
