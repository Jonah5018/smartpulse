import {
  MarketDataError,
  TwelveDataProvider,
  ProviderRouter,
  getCandleTtlSeconds,
  toCanonicalTimeframe,
  type CandleSeriesResult,
  type LiveMarketQuote,
  type MarketProviderName,
  type QuoteBatchResult,
} from "@/lib/providers/market-data";
import type { CandleInterval, MarketCandle } from "@/lib/market";
import { findInstrument, type MarketInstrument } from "@/lib/market/market-universe";
import { MarketCache, SharedCacheStore } from "@/lib/cache";

interface QuoteCacheEntry {
  data: LiveMarketQuote;
  provider: MarketProviderName;
  fetchedAt: string;
  expiresAt: number;
  staleUntil: number;
}

const QUOTE_TTL_SECONDS = 60;
const QUOTE_STALE_RETENTION_MS = 24 * 60 * 60 * 1000;

export class MarketRepository {
  private static quoteCache = new Map<string, QuoteCacheEntry>();
  private static quoteRequests = new Map<
    string,
    Promise<{ quote: LiveMarketQuote; provider: MarketProviderName; fetchedAt: string; isStale: boolean }>
  >();
  private static candleRequests = new Map<string, Promise<CandleSeriesResult>>();
  private static lastCandleMeta = new Map<
    string,
    { provider: MarketProviderName; isStale: boolean; fetchedAt: string }
  >();
  private static lastQuoteMeta: {
    provider: MarketProviderName;
    providers: MarketProviderName[];
    isStale: boolean;
    fetchedAt: string;
  } | null = null;
  private static router = new ProviderRouter();

  private static instrument(symbol: string): MarketInstrument {
    const instrument = findInstrument(symbol);

    if (!instrument?.enabled) {
      throw new MarketDataError("Unsupported or unavailable instrument.", {
        provider: "twelve-data",
        retryable: false,
      });
    }

    return instrument;
  }

  private static quoteKey(instrumentId: string): string {
    return "quote:" + instrumentId;
  }

  private static readLocalQuote(instrumentId: string): QuoteCacheEntry | null {
    const key = this.quoteKey(instrumentId);
    const cached = this.quoteCache.get(key);
    if (!cached) return null;

    if (Date.now() >= cached.staleUntil) {
      this.quoteCache.delete(key);
      return null;
    }

    return cached;
  }

  static getRouter(): ProviderRouter {
    return this.router;
  }

  static getLastCandleMeta(
    symbol: string,
    interval: CandleInterval,
  ): { provider: MarketProviderName; isStale: boolean; fetchedAt: string } | null {
    const instrument = findInstrument(symbol);
    if (!instrument) return null;
    const key = `${instrument.id}|${toCanonicalTimeframe(interval)}`;
    return this.lastCandleMeta.get(key) ?? null;
  }

  static getLastQuoteMeta(): {
    provider: MarketProviderName;
    providers: MarketProviderName[];
    isStale: boolean;
    fetchedAt: string;
  } | null {
    return this.lastQuoteMeta;
  }

  static setRouterForTesting(router: ProviderRouter): void {
    this.router = router;
  }

  /**
   * Fetch market quotes with two-tier (L1 → L2 Supabase) SWR cache,
   * in-flight symbol coalescing, multi-provider asset-class routing
   * (Binance for Crypto, Twelve Data → Yahoo Finance for FX/Metals), and
   * stale cache fallback when all live providers are unavailable.
   */
  static async getQuotesWithMeta(symbols: string[]): Promise<QuoteBatchResult> {
    if (symbols.length === 0) {
      return {
        quotes: [],
        provider: "twelve-data",
        providers: [],
        isStale: false,
        fetchedAt: new Date().toISOString(),
      };
    }

    const instruments = [
      ...new Map(
        symbols.map((symbol) => {
          const instrument = this.instrument(symbol);
          return [instrument.id, instrument] as const;
        }),
      ).values(),
    ];

    const resolved = new Map<
      string,
      { quote: LiveMarketQuote; provider: MarketProviderName; fetchedAt: string; isStale: boolean }
    >();
    const staleFallbacks = new Map<
      string,
      { quote: LiveMarketQuote; provider: MarketProviderName; fetchedAt: string }
    >();
    const pendingPromises = new Map<
      string,
      Promise<{ quote: LiveMarketQuote; provider: MarketProviderName; fetchedAt: string; isStale: boolean }>
    >();
    const needL2Lookup: MarketInstrument[] = [];

    const now = Date.now();

    // 1. Check L1 per-symbol cache (fresh vs stale) and in-flight requests.
    for (const instrument of instruments) {
      const local = this.readLocalQuote(instrument.id);
      if (local && now < local.expiresAt) {
        resolved.set(instrument.id, {
          quote: local.data,
          provider: local.provider,
          fetchedAt: local.fetchedAt,
          isStale: false,
        });
        continue;
      }

      if (local) {
        staleFallbacks.set(instrument.id, {
          quote: local.data,
          provider: local.provider,
          fetchedAt: local.fetchedAt,
        });
      }

      const inFlight = this.quoteRequests.get(this.quoteKey(instrument.id));
      if (inFlight) {
        pendingPromises.set(instrument.id, inFlight);
        continue;
      }

      needL2Lookup.push(instrument);
    }

    // 2. Batch-hydrate remaining misses from shared L2 Supabase cache (with stale rows for SWR).
    if (needL2Lookup.length > 0) {
      const remoteHits = await SharedCacheStore.getQuotes(
        needL2Lookup.map((instrument) => instrument.symbol),
        { includeStale: true },
      );

      for (const instrument of needL2Lookup) {
        const hit = remoteHits.get(instrument.symbol.trim().toUpperCase());
        if (!hit) continue;

        if (hit.isFresh) {
          this.quoteCache.set(this.quoteKey(instrument.id), {
            data: hit.quote,
            provider: hit.provider,
            fetchedAt: hit.fetchedAt,
            expiresAt: hit.expiresAt,
            staleUntil: Math.max(hit.expiresAt, Date.now() + QUOTE_STALE_RETENTION_MS),
          });
          resolved.set(instrument.id, {
            quote: hit.quote,
            provider: hit.provider,
            fetchedAt: hit.fetchedAt,
            isStale: false,
          });
        } else if (!staleFallbacks.has(instrument.id)) {
          staleFallbacks.set(instrument.id, {
            quote: hit.quote,
            provider: hit.provider,
            fetchedAt: hit.fetchedAt,
          });
        }
      }
    }

    // 3. Re-check L1 and in-flight requests after awaiting L2.
    const toFetch: MarketInstrument[] = [];
    for (const instrument of instruments) {
      if (resolved.has(instrument.id) || pendingPromises.has(instrument.id)) {
        continue;
      }

      const local = this.readLocalQuote(instrument.id);
      if (local && Date.now() < local.expiresAt) {
        resolved.set(instrument.id, {
          quote: local.data,
          provider: local.provider,
          fetchedAt: local.fetchedAt,
          isStale: false,
        });
        continue;
      }

      const inFlight = this.quoteRequests.get(this.quoteKey(instrument.id));
      if (inFlight) {
        pendingPromises.set(instrument.id, inFlight);
        continue;
      }

      toFetch.push(instrument);
    }

    // 4. Launch batched routed provider requests.
    if (toFetch.length > 0) {
      const batchSize = Math.max(
        1,
        Math.min(
          TwelveDataProvider.getMaxQuoteBatchSize(),
          this.router.getBudget().getCreditsPerMinute(),
        ),
      );

      for (let offset = 0; offset < toFetch.length; offset += batchSize) {
        const chunk = toFetch.slice(offset, offset + batchSize);
        const batchPromise = this.fetchQuoteBatch(chunk);

        for (const instrument of chunk) {
          const key = this.quoteKey(instrument.id);
          const symbolPromise = batchPromise
            .then((quoteMap) => {
              const hit = quoteMap.get(instrument.id);
              if (!hit) {
                throw new MarketDataError(
                  "Provider returned no quote for the requested instrument.",
                  { provider: "twelve-data" },
                );
              }
              return hit;
            })
            .catch((error) => {
              const stale = staleFallbacks.get(instrument.id);
              if (stale) {
                return {
                  quote: stale.quote,
                  provider: stale.provider,
                  fetchedAt: stale.fetchedAt,
                  isStale: true,
                };
              }
              throw error;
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

    // 5. Collect settled results in requested order.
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
    const providerSet = new Set<MarketProviderName>();
    let anyStale = false;
    let oldestFetchedMs = Number.POSITIVE_INFINITY;
    let oldestFetchedAt = new Date().toISOString();

    for (const instrument of instruments) {
      const entry = resolved.get(instrument.id);
      if (!entry) continue;
      quotes.push(entry.quote);
      providerSet.add(entry.provider);
      if (entry.isStale) anyStale = true;
      const ms = Date.parse(entry.fetchedAt);
      if (Number.isFinite(ms) && ms < oldestFetchedMs) {
        oldestFetchedMs = ms;
        oldestFetchedAt = entry.fetchedAt;
      }
    }

    if (quotes.length === 0 && firstFailure !== null) {
      throw firstFailure;
    }

    const providers = [...providerSet];
    const batchResult: QuoteBatchResult = {
      quotes,
      provider: providers[0] ?? "twelve-data",
      providers,
      isStale: anyStale,
      fetchedAt: oldestFetchedAt,
    };
    this.lastQuoteMeta = {
      provider: batchResult.provider,
      providers: batchResult.providers,
      isStale: batchResult.isStale,
      fetchedAt: batchResult.fetchedAt,
    };
    return batchResult;
  }

  static async getQuotes(symbols: string[]): Promise<LiveMarketQuote[]> {
    const result = await this.getQuotesWithMeta(symbols);
    return result.quotes;
  }

  private static async fetchQuoteBatch(
    chunk: MarketInstrument[],
  ): Promise<
    Map<
      string,
      { quote: LiveMarketQuote; provider: MarketProviderName; fetchedAt: string; isStale: boolean }
    >
  > {
    const routed = await this.router.fetchQuotes(chunk);

    const quoteMap = new Map<
      string,
      { quote: LiveMarketQuote; provider: MarketProviderName; fetchedAt: string; isStale: boolean }
    >();
    const expiresAt = Date.now() + QUOTE_TTL_SECONDS * 1000;
    const staleUntil = Math.max(expiresAt, Date.now() + QUOTE_STALE_RETENTION_MS);
    const validQuotes: LiveMarketQuote[] = [];

    for (const quote of routed.quotes) {
      const instrument = findInstrument(quote.symbol);
      if (!instrument) continue;

      const providerForQuote =
        instrument.assetClass === "crypto" && routed.providers.includes("binance")
          ? "binance"
          : routed.provider;

      quoteMap.set(instrument.id, {
        quote,
        provider: providerForQuote,
        fetchedAt: routed.fetchedAt,
        isStale: false,
      });

      this.quoteCache.set(this.quoteKey(instrument.id), {
        data: quote,
        provider: providerForQuote,
        fetchedAt: routed.fetchedAt,
        expiresAt,
        staleUntil,
      });
      validQuotes.push(quote);
    }

    if (validQuotes.length > 0) {
      await SharedCacheStore.setQuotes(
        validQuotes,
        QUOTE_TTL_SECONDS,
        routed.provider,
      );
    }

    return quoteMap;
  }

  /**
   * Fetch OHLCV candles with timeframe-aware TTLs (M15=5m, H1=15m, H4=60m,
   * D1=4h), in-flight coalescing, multi-provider fallback chain, and
   * persistent Stale-While-Revalidate (SWR) safety net.
   */
  static async getCandlesWithMeta(
    symbol: string,
    interval: CandleInterval,
    outputsize = 200,
  ): Promise<CandleSeriesResult> {
    const instrument = this.instrument(symbol);

    if (!Number.isInteger(outputsize) || outputsize < 1 || outputsize > 5000) {
      throw new MarketDataError("Candle outputsize must be between 1 and 5000.");
    }

    const timeframe = toCanonicalTimeframe(interval);
    const ttlSeconds = getCandleTtlSeconds(interval);
    const cacheIdentity = instrument.id;

    // 1. Check L1 cache (fresh hit returns immediately; stale entry saved for SWR).
    const localEntry = MarketCache.getEntry(cacheIdentity, timeframe, outputsize);
    if (localEntry && localEntry.isFresh) {
      return {
        candles: localEntry.candles,
        provider: localEntry.provider,
        isStale: false,
        fetchedAt: localEntry.fetchedAt,
        expiresAt: new Date(localEntry.expiresAt).toISOString(),
      };
    }

    // 2. Coalesce concurrent requests for the same (instrument, timeframe, outputsize).
    const inFlightKey = `${instrument.id}|${timeframe}|${outputsize}`;
    const existing = this.candleRequests.get(inFlightKey);
    if (existing) {
      return existing;
    }

    const request = (async (): Promise<CandleSeriesResult> => {
      let staleFallback: {
        candles: MarketCandle[];
        provider: MarketProviderName;
        fetchedAt: string;
        expiresAt: number;
      } | null = localEntry
        ? {
            candles: localEntry.candles,
            provider: localEntry.provider,
            fetchedAt: localEntry.fetchedAt,
            expiresAt: localEntry.expiresAt,
          }
        : null;

      // 3. Check L2 Supabase persistent SWR cache.
      const remote = await SharedCacheStore.getCandlesSwr(
        instrument.symbol,
        interval,
        outputsize,
      );

      if (remote && remote.isFresh) {
        const remainingSeconds = Math.max(
          1,
          Math.ceil((remote.expiresAt - Date.now()) / 1000),
        );
        MarketCache.set(
          cacheIdentity,
          timeframe,
          remote.candles,
          remainingSeconds,
          outputsize,
          { provider: remote.provider, fetchedAt: remote.fetchedAt },
        );
        return {
          candles: remote.candles,
          provider: remote.provider,
          isStale: false,
          fetchedAt: remote.fetchedAt,
          expiresAt: new Date(remote.expiresAt).toISOString(),
        };
      }

      if (remote) {
        const remoteFetchedMs = Date.parse(remote.fetchedAt);
        const localFetchedMs = staleFallback
          ? Date.parse(staleFallback.fetchedAt)
          : 0;
        if (!staleFallback || remoteFetchedMs >= localFetchedMs) {
          staleFallback = {
            candles: remote.candles,
            provider: remote.provider,
            fetchedAt: remote.fetchedAt,
            expiresAt: remote.expiresAt,
          };
        }
      }

      // 4. Live fetch through multi-provider fallback chain (respecting circuit breaker).
      try {
        const routed = await this.router.fetchCandles(
          instrument,
          interval,
          outputsize,
        );
        const expiresAtMs = Date.now() + ttlSeconds * 1000;

        MarketCache.set(
          cacheIdentity,
          timeframe,
          routed.candles,
          ttlSeconds,
          outputsize,
          { provider: routed.provider, fetchedAt: routed.fetchedAt },
        );

        await SharedCacheStore.setCandles(
          instrument.symbol,
          interval,
          outputsize,
          routed.candles,
          ttlSeconds,
          routed.provider,
          routed.fetchedAt,
        );

        return {
          candles: routed.candles,
          provider: routed.provider,
          isStale: false,
          fetchedAt: routed.fetchedAt,
          expiresAt: new Date(expiresAtMs).toISOString(),
        };
      } catch (error) {
        // 5. Final SWR safety net: serve last valid cached candles if all live providers failed.
        if (staleFallback && staleFallback.candles.length > 0) {
          return {
            candles: staleFallback.candles,
            provider: staleFallback.provider,
            isStale: true,
            fetchedAt: staleFallback.fetchedAt,
            expiresAt: new Date(staleFallback.expiresAt).toISOString(),
          };
        }

        throw error;
      }
    })().finally(() => {
      if (this.candleRequests.get(inFlightKey) === request) {
        this.candleRequests.delete(inFlightKey);
      }
    });

    this.candleRequests.set(inFlightKey, request);
    return request;
  }

  static async getCandles(
    symbol: string,
    interval: CandleInterval,
    outputsize = 200,
  ): Promise<MarketCandle[]> {
    const result = await this.getCandlesWithMeta(symbol, interval, outputsize);
    const instrument = findInstrument(symbol);
    if (instrument) {
      this.lastCandleMeta.set(`${instrument.id}|${toCanonicalTimeframe(interval)}`, {
        provider: result.provider,
        isStale: result.isStale,
        fetchedAt: result.fetchedAt,
      });
    }
    return result.candles;
  }

  /** Tests/maintenance only; never clear the quota on ordinary navigation. */
  static clearCache(): void {
    this.quoteCache.clear();
    this.quoteRequests.clear();
    this.candleRequests.clear();
    this.lastCandleMeta.clear();
    this.lastQuoteMeta = null;
    this.router = new ProviderRouter();
    MarketCache.clear();
    SharedCacheStore.resetCircuitBreaker();
  }
}
