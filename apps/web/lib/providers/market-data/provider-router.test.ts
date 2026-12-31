import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { setAdminClientForTesting } from "@/lib/supabase/admin";
import { SharedCacheStore } from "@/lib/cache/shared-cache-store";
import { MarketRepository } from "@/lib/repositories/market";
import {
  MarketDataError,
  MarketDataService,
  ProviderCircuitBreaker,
  ProviderRouter,
  getCandleTtlSeconds,
  toCanonicalTimeframe,
} from "@/lib/providers/market-data";
import { aggregateCandlesByBucket } from "@/lib/providers/market-data/adapters/yahoo-finance-adapter";
import type { MarketCandle } from "@/lib/market";

function makeYahooHourlyPayload(hours = 24, basePrice = 1.085) {
  const startSec = Math.floor(Date.parse("2026-09-15T00:00:00Z") / 1000);
  const timestamp: number[] = [];
  const open: number[] = [];
  const high: number[] = [];
  const low: number[] = [];
  const close: number[] = [];
  const volume: number[] = [];

  for (let i = 0; i < hours; i++) {
    timestamp.push(startSec + i * 3600);
    const o = basePrice + i * 0.0002;
    open.push(o);
    high.push(o + 0.001);
    low.push(o - 0.001);
    close.push(o + 0.0004);
    volume.push(1000 + i * 10);
  }

  return {
    chart: {
      result: [
        {
          meta: {
            regularMarketPrice: close[close.length - 1],
            chartPreviousClose: open[0],
            regularMarketTime: timestamp[timestamp.length - 1],
          },
          timestamp,
          indicators: { quote: [{ open, high, low, close, volume }] },
        },
      ],
      error: null,
    },
  };
}

function makeBinanceKlines(count = 10, basePrice = 64000) {
  const startMs = Date.parse("2026-09-16T08:00:00Z");
  return Array.from({ length: count }, (_, i) => [
    startMs + i * 15 * 60_000,
    String(basePrice + i * 10),
    String(basePrice + i * 10 + 50),
    String(basePrice + i * 10 - 40),
    String(basePrice + i * 10 + 25),
    "12.5",
  ]);
}

function createSwrSupabaseMock() {
  const rows = new Map<string, Record<string, unknown>>();

  const client = {
    from(table: string) {
      if (table === "market_candles_cache") {
        return {
          select() {
            const filters: Record<string, unknown> = {};
            const query = {
              eq(col: string, val: unknown) {
                filters[col] = val;
                return query;
              },
              maybeSingle() {
                const key = `${filters.symbol}|${filters.timeframe}`;
                return Promise.resolve({ data: rows.get(key) ?? null, error: null });
              },
            };
            return query;
          },
          upsert(row: Record<string, unknown>) {
            const key = `${row.symbol}|${row.timeframe}`;
            rows.set(key, row);
            return Promise.resolve({ error: null });
          },
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
    rpc(name: string) {
      if (name === "consume_provider_budget") {
        return Promise.resolve({
          data: [{ allowed: true, retry_after_seconds: 0, credits_remaining: 8, reason: "ok" }],
          error: null,
        });
      }
      if (name === "set_provider_cooldown") {
        return Promise.resolve({
          data: new Date(Date.now() + 60_000).toISOString(),
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    },
  };

  return { client: client as unknown as SupabaseClient, rows };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-16T12:00:00Z"));
  setAdminClientForTesting(null);
  MarketRepository.clearCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  setAdminClientForTesting(undefined);
  SharedCacheStore.resetCircuitBreaker();
  MarketRepository.clearCache();
});

describe("Phase F timeframe TTLs & circuit breaker", () => {
  it("maps canonical timeframes and enforces timeframe-specific TTLs", () => {
    expect(toCanonicalTimeframe("15min")).toBe("M15");
    expect(toCanonicalTimeframe("1h")).toBe("H1");
    expect(toCanonicalTimeframe("4h")).toBe("H4");
    expect(toCanonicalTimeframe("1day")).toBe("D1");

    expect(getCandleTtlSeconds("15min")).toBe(300); // 5m
    expect(getCandleTtlSeconds("1h")).toBe(900); // 15m
    expect(getCandleTtlSeconds("4h")).toBe(3600); // 60m
    expect(getCandleTtlSeconds("1day")).toBe(14400); // 4h
  });

  it("opens 60s circuit breaker on 429 and closes cleanly after cooldown", () => {
    const breaker = new ProviderCircuitBreaker(60_000);
    expect(breaker.isOpen("twelve-data")).toBe(false);

    breaker.recordFailure("twelve-data", { isRateLimit: true });
    expect(breaker.isOpen("twelve-data")).toBe(true);
    expect(breaker.remainingCooldownSeconds("twelve-data")).toBe(60);

    vi.advanceTimersByTime(59_000);
    expect(breaker.isOpen("twelve-data")).toBe(true);

    vi.advanceTimersByTime(1_000);
    expect(breaker.isOpen("twelve-data")).toBe(false);
  });

  it("aggregates 60m Yahoo bars cleanly into deterministic 4h UTC candles", () => {
    const hourly: MarketCandle[] = Array.from({ length: 8 }, (_, i) => ({
      symbol: "EUR/USD",
      interval: "1h",
      timestamp: new Date(Date.parse("2026-09-16T00:00:00Z") + i * 3600_000).toISOString(),
      open: 1.1 + i * 0.001,
      high: 1.105 + i * 0.001,
      low: 1.095 + i * 0.001,
      close: 1.102 + i * 0.001,
      volume: 100,
    }));

    const h4 = aggregateCandlesByBucket(hourly, "EUR/USD", "4h", 4 * 3600_000);
    expect(h4).toHaveLength(2);
    expect(h4[0].timestamp).toBe("2026-09-16T00:00:00.000Z");
    expect(h4[0].open).toBe(hourly[0].open);
    expect(h4[0].close).toBe(hourly[3].close);
    expect(h4[0].high).toBe(hourly[3].high);
    expect(h4[0].low).toBe(hourly[0].low);
    expect(h4[0].volume).toBe(400);
    expect(h4[1].timestamp).toBe("2026-09-16T04:00:00.000Z");
  });
});

describe("Phase F multi-provider fallback chain & persistent SWR safety net", () => {
  it("routes Crypto directly to Binance (with 451 mirror failover) without calling Twelve Data", async () => {
    const twelveSpy = vi.spyOn(MarketDataService, "candles");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Restricted", { status: 451 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makeBinanceKlines(5)), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const result = await MarketRepository.getCandlesWithMeta("BTC/USD", "15min", 5);

    expect(result.provider).toBe("binance");
    expect(result.isStale).toBe(false);
    expect(result.candles).toHaveLength(5);
    expect(result.candles[0].volume).toBe(12.5);
    expect(twelveSpy).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(String(fetchSpy.mock.calls[0][0])).toContain("api.binance.com");
    expect(String(fetchSpy.mock.calls[1][0])).toContain("data-api.binance.vision");
  });

  it("handles Twelve Data 429 -> 60s circuit breaker -> automatic Yahoo fallback -> stale cache safety net", async () => {
    const { client, rows } = createSwrSupabaseMock();
    setAdminClientForTesting(client);

    // 1. Twelve Data hits HTTP 429; Yahoo Finance Chart API answers 4h candles via 60m aggregation.
    const twelveSpy = vi
      .spyOn(MarketDataService, "candles")
      .mockRejectedValue(
        new MarketDataError("Twelve Data API error (429): Rate limit exceeded", {
          status: 429,
          provider: "twelve-data",
          retryable: true,
        }),
      );

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify(makeYahooHourlyPayload(24)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const fallbackResult = await MarketRepository.getCandlesWithMeta("EUR/USD", "4h", 6);
    expect(fallbackResult.provider).toBe("yahoo-finance");
    expect(fallbackResult.isStale).toBe(false);
    expect(fallbackResult.candles).toHaveLength(6);
    expect(twelveSpy).toHaveBeenCalledTimes(1);
    expect(rows.has("EUR/USD|H4")).toBe(true);

    // 2. While Twelve Data is inside its 60s circuit breaker cooldown, a different symbol skips Twelve Data completely.
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify(makeYahooHourlyPayload(24, 1.27)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const secondPair = await MarketRepository.getCandlesWithMeta("GBP/USD", "4h", 6);
    expect(secondPair.provider).toBe("yahoo-finance");
    expect(twelveSpy).toHaveBeenCalledTimes(1); // Skipped due to open circuit breaker!

    // 3. Advance 61 minutes so H4 TTL (60m) expires, simulate cold start (empty L1), and fail ALL live providers.
    vi.advanceTimersByTime(61 * 60_000);
    // Simulate a cold Lambda instance by clearing L1 only while keeping L2 Supabase rows intact.
    MarketRepository.setRouterForTesting(new ProviderRouter());
    const { MarketCache } = await import("@/lib/cache");
    MarketCache.clear();

    fetchSpy.mockRejectedValue(new Error("Yahoo temporarily unreachable"));

    const staleSafetyNet = await MarketRepository.getCandlesWithMeta("EUR/USD", "4h", 6);
    expect(staleSafetyNet.isStale).toBe(true);
    expect(staleSafetyNet.provider).toBe("yahoo-finance");
    expect(staleSafetyNet.candles).toHaveLength(6);
    expect(staleSafetyNet.fetchedAt).toBe(fallbackResult.fetchedAt);
  });

  it("activates Finnhub fallback when FINNHUB_API_KEY is configured and Twelve Data fails", async () => {
    vi.stubEnv("FINNHUB_API_KEY", "test_finnhub_key");
    vi.spyOn(MarketDataService, "candles").mockRejectedValue(
      new MarketDataError("Rate limited", { status: 429, provider: "twelve-data" }),
    );

    const ts = Math.floor(Date.parse("2026-09-16T11:00:00Z") / 1000);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          s: "ok",
          t: [ts, ts + 900, ts + 1800],
          o: [2500, 2502, 2505],
          h: [2504, 2506, 2510],
          l: [2498, 2500, 2503],
          c: [2502, 2505, 2508],
          v: [50, 60, 70],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const result = await MarketRepository.getCandlesWithMeta("XAU/USD", "15min", 3);
    expect(result.provider).toBe("finnhub");
    expect(result.isStale).toBe(false);
    expect(result.candles).toHaveLength(3);
    expect(String(fetchSpy.mock.calls[0][0])).toContain("finnhub.io/api/v1/forex/candle");
  });

  it("coalesces concurrent in-flight requests for the same symbol + timeframe", async () => {
    let resolveFetch!: (value: MarketCandle[]) => void;
    const pending = new Promise<MarketCandle[]>((resolve) => {
      resolveFetch = resolve;
    });

    const spy = vi.spyOn(MarketDataService, "candles").mockReturnValue(pending);

    const p1 = MarketRepository.getCandlesWithMeta("GBP/USD", "1h", 2);
    const p2 = MarketRepository.getCandlesWithMeta("gbp/usd", "1h", 2);
    const p3 = MarketRepository.getCandlesWithMeta("GBPUSD", "1h", 2);

    resolveFetch([
      {
        symbol: "GBP/USD",
        interval: "1h",
        timestamp: "2026-09-16T10:00:00.000Z",
        open: 1.27,
        high: 1.28,
        low: 1.26,
        close: 1.275,
      },
      {
        symbol: "GBP/USD",
        interval: "1h",
        timestamp: "2026-09-16T11:00:00.000Z",
        open: 1.275,
        high: 1.285,
        low: 1.27,
        close: 1.28,
      },
    ]);

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(r1.candles).toEqual(r2.candles);
    expect(r2.candles).toEqual(r3.candles);
  });
});
