import type { MarketCandle } from "@/lib/market";
import type { MarketProviderName } from "@/lib/providers/market-data/provider-types";

export interface MarketCacheEntry {
  candles: MarketCandle[];
  requestedOutputsize: number;
  provider: MarketProviderName;
  fetchedAt: string;
  expiresAt: number;
  staleUntil: number;
}

const DEFAULT_STALE_RETENTION_MS = 24 * 60 * 60 * 1000; // 24 hours

export class MarketCache {
  private static store = new Map<string, MarketCacheEntry>();

  private static key(symbol: string, timeframe: string): string {
    return `${symbol.trim().toUpperCase()}:${timeframe.trim().toUpperCase()}`;
  }

  /**
   * Returns fresh (unexpired) candles if the cached series satisfies `outputsize`.
   */
  static get(
    symbol: string,
    timeframe: string,
    outputsize = 200,
  ): MarketCandle[] | null {
    const entry = this.getEntry(symbol, timeframe, outputsize);
    if (!entry || !entry.isFresh) {
      return null;
    }
    return entry.candles;
  }

  /**
   * Returns either a fresh or stale (SWR) entry when cached candles satisfy
   * `outputsize`. Stale entries are retained up to 24h so charts and Pulse
   * Intelligence can degrade gracefully when live providers fail.
   */
  static getEntry(
    symbol: string,
    timeframe: string,
    outputsize = 200,
  ): {
    candles: MarketCandle[];
    provider: MarketProviderName;
    fetchedAt: string;
    expiresAt: number;
    isFresh: boolean;
  } | null {
    const cacheKey = this.key(symbol, timeframe);
    const item = this.store.get(cacheKey);
    if (!item) return null;

    const now = Date.now();
    if (now >= item.staleUntil) {
      this.store.delete(cacheKey);
      return null;
    }

    if (item.requestedOutputsize < outputsize && item.candles.length < outputsize) {
      return null;
    }

    return {
      candles:
        item.candles.length > outputsize
          ? item.candles.slice(-outputsize)
          : item.candles,
      provider: item.provider,
      fetchedAt: item.fetchedAt,
      expiresAt: item.expiresAt,
      isFresh: now < item.expiresAt,
    };
  }

  static set(
    symbol: string,
    timeframe: string,
    candles: MarketCandle[],
    ttlSeconds = 300,
    outputsize = 200,
    meta?: {
      provider?: MarketProviderName;
      fetchedAt?: string;
    },
  ): void {
    const cacheKey = this.key(symbol, timeframe);
    const existing = this.store.get(cacheKey);

    if (
      existing &&
      Date.now() < existing.expiresAt &&
      existing.requestedOutputsize > outputsize
    ) {
      return;
    }

    const now = Date.now();
    const fetchedAt = meta?.fetchedAt ?? new Date(now).toISOString();
    const expiresAt = now + Math.max(1, ttlSeconds) * 1000;

    this.store.set(cacheKey, {
      candles,
      requestedOutputsize: Math.max(outputsize, candles.length),
      provider: meta?.provider ?? "twelve-data",
      fetchedAt,
      expiresAt,
      staleUntil: Math.max(expiresAt, now + DEFAULT_STALE_RETENTION_MS),
    });
  }

  static clear(): void {
    this.store.clear();
  }
}
