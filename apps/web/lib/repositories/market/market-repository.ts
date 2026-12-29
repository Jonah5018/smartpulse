import {
  MarketDataService,
  MarketDataError,
  TwelveDataProvider,
  RequestBudget,
} from "@/lib/providers/market-data";
import type { LiveMarketQuote } from "@/lib/providers/market-data";
import type { CandleInterval, MarketCandle } from "@/lib/market";
import { findInstrument, type MarketInstrument } from "@/lib/market/market-universe";
import { MarketCache, SharedCacheStore } from "@/lib/cache";

interface QuoteCacheEntry {
  data: LiveMarketQuote;
  expiresAt: number;
}

const QUOTE_TTL_SECONDS = 60;
const CANDLE_TTL_SECONDS = 60;

export class MarketRepository {
  private static quoteCache = new Map<string, QuoteCacheEntry>();
  private static quoteRequests = new Map<string, Promise<LiveMarketQuote>>();
  private static candleRequests = new Map<string, Promise<MarketCandle[]>>();
  private static budget = new RequestBudget();

  private static instrument(symbol: string): MarketInstrument {
    const instrument = findInstrument(symbol);

    if (!instrument?.enabled || !instrument.providerSymbols.twelveData) {
      throw new MarketDataError("Unsupported or unavailable instrument.", {
        provider: "twelve-data",
        retryable: false,
      });
    }

    return instrument;
  }

  private static quoteKey(instrumentId: string): string {
    return "twelveData:" + instrumentId;
  }

  private static readLocalQuote(instrumentId: string): LiveMarketQuote | null {
    const key = this.quoteKey(instrumentId);
    const cached = this.quoteCache.get(key);

    if (cached && Date.now() < cached.expiresAt) {
      return cached.data;
    }

    if (cached) {
      this.quoteCache.delete(key);
    }

    return null;
  }

  /**
   * Fetch live market quotes using a two-tier (L1 memory → L2 Supabase)
   * per-symbol cache, in-flight symbol coalescing, and credit-aware batching
   * into single Twelve Data `/quote` HTTP calls.
   */
  static async getQuotes(symbols: string[]): Promise<LiveMarketQuote[]> {
    if (symbols.length === 0) {
      return [];
    }

    const instruments = [
      ...new Map(
        symbols.map((symbol) => {
          const instrument = this.instrument(symbol);
          return [instrument.id, instrument] as const;
        }),
      ).values(),
    ];

    const resolved = new Map<string, LiveMarketQuote>();
    const pendingPromises = new Map<string, Promise<LiveMarketQuote>>();
    const needL2Lookup: MarketInstrument[] = [];

    // 1. Check L1 per-symbol cache and already in-flight symbol requests.
    for (const instrument of instruments) {
      const local = this.readLocalQuote(instrument.id);
      if (local) {
        resolved.set(instrument.id, local);
        continue;
      }

      const inFlight = this.quoteRequests.get(this.quoteKey(instrument.id));
      if (inFlight) {
        pendingPromises.set(instrument.id, inFlight);
        continue;
      }

      needL2Lookup.push(instrument);
    }

    // 2. Batch-hydrate remaining misses from shared L2 Supabase cache.
    if (needL2Lookup.length > 0) {
      const remoteHits = await SharedCacheStore.getQuotes(
        needL2Lookup.map((instrument) => instrument.symbol),
      );

      for (const instrument of needL2Lookup) {
        const hit = remoteHits.get(instrument.symbol.trim().toUpperCase());
        if (hit && Date.now() < hit.expiresAt) {
          this.quoteCache.set(this.quoteKey(instrument.id), {
            data: hit.quote,
            expiresAt: hit.expiresAt,
          });
          resolved.set(instrument.id, hit.quote);
        }
      }
    }

    // 3. Re-check L1 and in-flight requests after awaiting L2 to coalesce
    // overlapping concurrent baskets before launching provider batches.
    const toFetch: MarketInstrument[] = [];
    for (const instrument of instruments) {
      if (resolved.has(instrument.id) || pendingPromises.has(instrument.id)) {
        continue;
      }

      const local = this.readLocalQuote(instrument.id);
      if (local) {
        resolved.set(instrument.id, local);
        continue;
      }

      const inFlight = this.quoteRequests.get(this.quoteKey(instrument.id));
      if (inFlight) {
        pendingPromises.set(instrument.id, inFlight);
        continue;
      }

      toFetch.push(instrument);
    }

    // 4. Launch batched provider requests respecting max batch size and
    // per-minute credit budget, registering per-symbol in-flight promises.
    if (toFetch.length > 0) {
      const batchSize = Math.max(
        1,
        Math.min(
          TwelveDataProvider.getMaxQuoteBatchSize(),
          this.budget.getCreditsPerMinute(),
        ),
      );

      for (let offset = 0; offset < toFetch.length; offset += batchSize) {
        const chunk = toFetch.slice(offset, offset + batchSize);
        const batchPromise = this.fetchQuoteBatch(chunk);

        for (const instrument of chunk) {
          const key = this.quoteKey(instrument.id);
          const symbolPromise = batchPromise
            .then((quoteMap) => {
              const quote = quoteMap.get(instrument.id);
              if (!quote) {
                throw new MarketDataError(
                  "Provider returned no quote for the requested instrument.",
                  { provider: "twelve-data" },
                );
              }
              return quote;
            })
            .finally(() => {
              if (this.quoteRequests.get(key) === symbolPromise) {
                this.quoteRequests.delete(key);
              }
            });

          this.quoteRequests.set(key, symbolPromise);
          pendingPromises.set(instrument.id, symbolPromise);
        }
      }
    }

    // 5. Collect settled results in requested order. Partial baskets stay
    // useful; throw only if zero quotes could be resolved.
    const pendingEntries = [...pendingPromises.entries()];
    const settled = await Promise.allSettled(
      pendingEntries.map(([, promise]) => promise),
    );

    let firstFailure: unknown = null;
    settled.forEach((result, index) => {
      const [instrumentId] = pendingEntries[index];
      if (result.status === "fulfilled") {
        resolved.set(instrumentId, result.value);
      } else if (firstFailure === null) {
        firstFailure = result.reason;
      }
    });

    const quotes: LiveMarketQuote[] = [];
    for (const instrument of instruments) {
      const quote = resolved.get(instrument.id);
      if (quote) {
        quotes.push(quote);
      }
    }

    if (quotes.length === 0 && firstFailure !== null) {
      throw firstFailure;
    }

    return quotes;
  }

  private static async fetchQuoteBatch(
    chunk: MarketInstrument[],
  ): Promise<Map<string, LiveMarketQuote>> {
    const quotes = await this.budget.run(
      () => MarketDataService.quotes(chunk.map((item) => item.symbol)),
      chunk.length,
    );

    const quoteMap = new Map<string, LiveMarketQuote>();
    const expiresAt = Date.now() + QUOTE_TTL_SECONDS * 1000;
    const validQuotes: LiveMarketQuote[] = [];

    for (const quote of quotes) {
      const instrument = findInstrument(quote.symbol);
      if (!instrument) {
        continue;
      }

      quoteMap.set(instrument.id, quote);
      this.quoteCache.set(this.quoteKey(instrument.id), {
        data: quote,
        expiresAt,
      });
      validQuotes.push(quote);
    }

    if (validQuotes.length > 0) {
      await SharedCacheStore.setQuotes(validQuotes, QUOTE_TTL_SECONDS);
    }

    return quoteMap;
  }

  static async getCandles(
    symbol: string,
    interval: CandleInterval,
    outputsize = 200,
  ): Promise<MarketCandle[]> {
    const instrument = this.instrument(symbol);

    if (!Number.isInteger(outputsize) || outputsize < 1 || outputsize > 5000) {
      throw new MarketDataError("Candle outputsize must be between 1 and 5000.");
    }

    const key = ["twelveData", instrument.id, interval, outputsize].join("|");
    const cacheIdentity = "twelveData:" + instrument.id;
    const cached = MarketCache.get(cacheIdentity, interval, outputsize);
    if (cached) return cached;

    const existing = this.candleRequests.get(key);
    if (existing) return existing;

    const request = (async () => {
      const remote = await SharedCacheStore.getCandles(
        instrument.symbol,
        interval,
        outputsize,
      );

      if (remote && Date.now() < remote.expiresAt) {
        const remainingSeconds = Math.max(
          1,
          Math.ceil((remote.expiresAt - Date.now()) / 1000),
        );
        MarketCache.set(
          cacheIdentity,
          interval,
          remote.candles,
          remainingSeconds,
          outputsize,
        );
        return remote.candles;
      }

      const candles = await this.budget.run(
        () => MarketDataService.candles(instrument.symbol, interval, outputsize),
        1,
      );

      MarketCache.set(
        cacheIdentity,
        interval,
        candles,
        CANDLE_TTL_SECONDS,
        outputsize,
      );
      await SharedCacheStore.setCandles(
        instrument.symbol,
        interval,
        outputsize,
        candles,
        CANDLE_TTL_SECONDS,
      );
      return candles;
    })().finally(() => {
      if (this.candleRequests.get(key) === request) {
        this.candleRequests.delete(key);
      }
    });

    this.candleRequests.set(key, request);
    return request;
  }

  /** Tests/maintenance only; never clear the quota on ordinary navigation. */
  static clearCache(): void {
    this.quoteCache.clear();
    this.quoteRequests.clear();
    this.candleRequests.clear();
    this.budget = new RequestBudget();
    MarketCache.clear();
    SharedCacheStore.resetCircuitBreaker();
  }
}
