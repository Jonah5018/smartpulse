import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { setAdminClientForTesting } from "@/lib/supabase/admin";
import { SharedCacheStore } from "@/lib/cache/shared-cache-store";
import { MarketRepository } from "./market-repository";
import { MarketDataService, MarketDataError } from "@/lib/providers/market-data";
import type { LiveMarketQuote } from "@/lib/providers/market-data";
import type { MarketCandle } from "@/lib/market";

const candles: MarketCandle[] = [{
  symbol: "GBP/USD", interval: "15min", timestamp: "2026-09-16T12:00:00Z",
  open: 1.27, high: 1.28, low: 1.26, close: 1.275,
}];

function makeQuote(symbol: string, price = 1.275): LiveMarketQuote {
  return {
    symbol,
    name: symbol,
    bid: null,
    ask: null,
    price,
    changePercent: 0.2,
    timestamp: "2026-09-16T12:00:00.000Z",
  };
}

function createInMemorySupabaseMock() {
  const quoteRows = new Map<string, Record<string, unknown>>();
  const candleRows = new Map<string, Record<string, unknown>>();

  const client = {
    from(table: string) {
      if (table === "market_quote_cache") {
        return {
          select() {
            let filterSymbols: string[] = [];
            const query = {
              in(_col: string, values: string[]) {
                filterSymbols = values;
                return query;
              },
              gt(_col: string, iso: string) {
                const now = Date.parse(iso);
                const data = filterSymbols
                  .map((sym) => quoteRows.get(sym))
                  .filter(
                    (row): row is Record<string, unknown> =>
                      Boolean(row) && Date.parse(String(row!.expires_at)) > now,
                  );
                return Promise.resolve({ data, error: null });
              },
            };
            return query;
          },
          upsert(rows: Array<Record<string, unknown>>) {
            for (const row of rows) {
              quoteRows.set(String(row.symbol), row);
            }
            return Promise.resolve({ error: null });
          },
        };
      }

      if (table === "market_candle_cache") {
        return {
          select() {
            const filters: Record<string, unknown> = {};
            const query = {
              eq(col: string, value: unknown) {
                filters[col] = value;
                return query;
              },
              gt(_col: string, iso: string) {
                filters.gt = Date.parse(iso);
                return query;
              },
              maybeSingle() {
                const key = `${filters.symbol}|${filters.interval}|${filters.outputsize}`;
                const row = candleRows.get(key);
                if (!row || Date.parse(String(row.expires_at)) <= Number(filters.gt)) {
                  return Promise.resolve({ data: null, error: null });
                }
                return Promise.resolve({ data: row, error: null });
              },
            };
            return query;
          },
          upsert(row: Record<string, unknown>) {
            const key = `${row.symbol}|${row.interval}|${row.outputsize}`;
            candleRows.set(key, row);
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

  return { client: client as unknown as SupabaseClient, quoteRows, candleRows };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-16T12:00:00Z"));
  setAdminClientForTesting(null);
  MarketRepository.clearCache();
  vi.spyOn(MarketDataService, "candles").mockResolvedValue(candles);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  setAdminClientForTesting(undefined);
  SharedCacheStore.resetCircuitBreaker();
  MarketRepository.clearCache();
});

describe("MarketRepository candle freshness", () => {
  it("shares concurrent requests and reuses fresh candles", async () => {
    await Promise.all([
      MarketRepository.getCandles(" gbp/usd ", "15min", 200),
      MarketRepository.getCandles("GBP/USD", "15min", 200),
    ]);
    await MarketRepository.getCandles("GBP/USD", "15min", 200);
    expect(MarketDataService.candles).toHaveBeenCalledTimes(1);
  });

  it("fetches new candles when the timeframe TTL expires (M15 = 5 minutes)", async () => {
    await MarketRepository.getCandles("GBP/USD", "15min", 200);
    const updated = [{ ...candles[0], close: 1.278 }];
    vi.mocked(MarketDataService.candles).mockResolvedValue(updated);
    vi.advanceTimersByTime(300_000);
    expect(await MarketRepository.getCandles("GBP/USD", "15min", 200)).toEqual(updated);
    expect(MarketDataService.candles).toHaveBeenCalledTimes(2);
  });

  it("does not reuse a shorter candle series for a larger requested count", async () => {
    await MarketRepository.getCandles("GBP/USD", "15min", 20);
    await MarketRepository.getCandles("GBP/USD", "15min", 200);
    expect(MarketDataService.candles).toHaveBeenCalledTimes(2);
    expect(MarketDataService.candles).toHaveBeenLastCalledWith("GBP/USD", "15min", 200);
  });

  it("falls back cleanly to cached SWR candles marked isStale=true when all live providers fail", async () => {
    const first = await MarketRepository.getCandlesWithMeta("GBP/USD", "15min", 1);
    expect(first.isStale).toBe(false);

    vi.advanceTimersByTime(300_000);
    vi.mocked(MarketDataService.candles).mockRejectedValue(
      new MarketDataError("Rate limited", { status: 429 }),
    );
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Fallback offline"));

    const stale = await MarketRepository.getCandlesWithMeta("GBP/USD", "15min", 1);
    expect(stale.isStale).toBe(true);
    expect(stale.candles).toEqual(candles);
  });
});

describe("MarketRepository quote batching & shared L2 cache", () => {
  it("batches multiple symbols into one provider call and serves subset requests from cache", async () => {
    const quotesSpy = vi
      .spyOn(MarketDataService, "quotes")
      .mockImplementation(async (symbols) => symbols.map((sym) => makeQuote(sym)));

    const basket = await MarketRepository.getQuotes([
      "GBP/USD",
      "EUR/USD",
      "USD/JPY",
      "XAU/USD",
    ]);
    expect(basket.map((q) => q.symbol)).toEqual([
      "GBP/USD",
      "EUR/USD",
      "USD/JPY",
      "XAU/USD",
    ]);
    expect(quotesSpy).toHaveBeenCalledTimes(1);
    expect(quotesSpy).toHaveBeenCalledWith([
      "GBP/USD",
      "EUR/USD",
      "USD/JPY",
      "XAU/USD",
    ]);

    // Subset request reuses per-symbol cache with zero provider calls.
    const subset = await MarketRepository.getQuotes(["EUR/USD", "GBP/USD"]);
    expect(subset.map((q) => q.symbol)).toEqual(["EUR/USD", "GBP/USD"]);
    expect(quotesSpy).toHaveBeenCalledTimes(1);
  });

  it("hydrates quotes and candles from shared L2 Supabase cache across cold starts", async () => {
    const { client } = createInMemorySupabaseMock();
    setAdminClientForTesting(client);

    const quotesSpy = vi
      .spyOn(MarketDataService, "quotes")
      .mockResolvedValue([makeQuote("GBP/USD", 1.281), makeQuote("EUR/USD", 1.102)]);

    // Instance A warms shared L2 quote and candle caches.
    await MarketRepository.getQuotes(["GBP/USD", "EUR/USD"]);
    await MarketRepository.getCandles("GBP/USD", "15min", 200);
    expect(quotesSpy).toHaveBeenCalledTimes(1);
    expect(MarketDataService.candles).toHaveBeenCalledTimes(1);

    // Simulate cold start on Instance B (empty process-local L1 memory).
    MarketRepository.clearCache();

    const hydratedQuotes = await MarketRepository.getQuotes(["GBP/USD", "EUR/USD"]);
    const hydratedCandles = await MarketRepository.getCandles("GBP/USD", "15min", 200);

    expect(hydratedQuotes.map((q) => q.price)).toEqual([1.281, 1.102]);
    expect(hydratedCandles).toEqual(candles);
    expect(quotesSpy).toHaveBeenCalledTimes(1);
    expect(MarketDataService.candles).toHaveBeenCalledTimes(1);
  });
});
