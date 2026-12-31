import type { CandleInterval, MarketCandle } from "@/lib/market";
import type { LiveMarketQuote } from "@/lib/providers/market-data/market-data-types";
import type { MarketProviderName } from "@/lib/providers/market-data/provider-types";
import { toCanonicalTimeframe } from "@/lib/providers/market-data/timeframe-ttl";
import { getAdminClient } from "@/lib/supabase/admin";

export type SharedAnalysisKind = "institutional_snapshot" | "ai_brief";

export interface SharedQuoteCacheRecord {
  quote: LiveMarketQuote;
  provider: MarketProviderName;
  fetchedAt: string;
  expiresAt: number;
  isFresh: boolean;
}

export interface SharedCandleCacheRecord {
  candles: MarketCandle[];
  provider: MarketProviderName;
  fetchedAt: string;
  expiresAt: number;
  isFresh: boolean;
}

export interface SharedAnalysisCacheRecord<T> {
  payload: T;
  generatedAt: string;
  expiresAt: number;
}

export interface ProviderBudgetDecision {
  allowed: boolean;
  retryAfterSeconds: number;
  creditsRemaining: number;
  reason: string;
}

interface QuoteRow {
  symbol: string;
  provider?: string;
  name: string;
  price: number;
  bid: number | null;
  ask: number | null;
  change_percent: number;
  quote_timestamp: string;
  fetched_at?: string;
  expires_at: string;
}

interface SwrCandleRow {
  candles: unknown;
  provider?: string;
  fetched_at?: string;
  expires_at: string;
}

interface AnalysisRow {
  payload: unknown;
  generated_at: string;
  expires_at: string;
}

interface BudgetRpcRow {
  allowed: boolean;
  retry_after_seconds: number;
  credits_remaining: number;
  reason: string;
}

const DB_BACKOFF_MS = 15_000;
const VALID_PROVIDERS = new Set<MarketProviderName>([
  "twelve-data",
  "binance",
  "finnhub",
  "alpha-vantage",
  "yahoo-finance",
]);

function normalizeProviderName(value: unknown): MarketProviderName {
  if (typeof value === "string" && VALID_PROVIDERS.has(value as MarketProviderName)) {
    return value as MarketProviderName;
  }
  return "twelve-data";
}

function isMissingTableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const message =
    "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    /market_candles_cache.*does not exist|Unexpected table/i.test(message)
  );
}

/**
 * Shared L2 cache & distributed rate-limit store backed by Supabase Postgres.
 *
 * All operations degrade gracefully to `null` / no-op when Supabase admin
 * credentials are unset or Postgres is temporarily unreachable, activating
 * process-local L1 fallback without failing live requests.
 */
export class SharedCacheStore {
  private static dbBackoffUntil = 0;

  private static getClient() {
    if (Date.now() < this.dbBackoffUntil) {
      return null;
    }

    return getAdminClient();
  }

  private static handleFailure(operation: string, error: unknown): void {
    this.dbBackoffUntil = Date.now() + DB_BACKOFF_MS;
    const detail =
      error instanceof Error
        ? error.message
        : typeof error === "object" && error !== null && "message" in error
          ? String((error as { message?: unknown }).message)
          : "unknown error";
    console.warn(
      "SharedCacheStore.%s failed; falling back to local cache (%s).",
      operation,
      detail,
    );
  }

  static isAvailable(): boolean {
    return this.getClient() !== null;
  }

  static resetCircuitBreaker(): void {
    this.dbBackoffUntil = 0;
  }

  /* ------------------------------------------------------------
   * QUOTES (with SWR stale support)
   * ------------------------------------------------------------ */

  static async getQuotes(
    symbols: string[],
    options: { includeStale?: boolean } = {},
  ): Promise<Map<string, SharedQuoteCacheRecord>> {
    const hits = new Map<string, SharedQuoteCacheRecord>();
    const client = this.getClient();

    if (!client || symbols.length === 0) {
      return hits;
    }

    const normalized = [
      ...new Set(symbols.map((symbol) => symbol.trim().toUpperCase()).filter(Boolean)),
    ];

    if (normalized.length === 0) {
      return hits;
    }

    try {
      const thresholdIso = options.includeStale
        ? "1970-01-01T00:00:00.000Z"
        : new Date().toISOString();
      const { data, error } = await client
        .from("market_quote_cache")
        .select(
          "symbol, provider, name, price, bid, ask, change_percent, quote_timestamp, fetched_at, expires_at",
        )
        .in("symbol", normalized)
        .gt("expires_at", thresholdIso);

      if (error) {
        this.handleFailure("getQuotes", error);
        return hits;
      }

      const now = Date.now();
      for (const row of (data ?? []) as QuoteRow[]) {
        const expiresAt = Date.parse(row.expires_at);
        const isFresh = Number.isFinite(expiresAt) && expiresAt > now;
        if (
          (!options.includeStale && !isFresh) ||
          !Number.isFinite(row.price) ||
          row.price <= 0
        ) {
          continue;
        }

        const key = row.symbol.trim().toUpperCase();
        const quoteTs = Date.parse(row.quote_timestamp);
        const fetchedAt =
          row.fetched_at && Number.isFinite(Date.parse(row.fetched_at))
            ? new Date(Date.parse(row.fetched_at)).toISOString()
            : new Date(Number.isFinite(quoteTs) ? quoteTs : now).toISOString();

        hits.set(key, {
          quote: {
            symbol: row.symbol,
            name: row.name,
            bid: row.bid,
            ask: row.ask,
            price: row.price,
            changePercent: row.change_percent,
            timestamp: new Date(Number.isFinite(quoteTs) ? quoteTs : now).toISOString(),
          },
          provider: normalizeProviderName(row.provider),
          fetchedAt,
          expiresAt: Number.isFinite(expiresAt) ? expiresAt : now,
          isFresh,
        });
      }
    } catch (error) {
      this.handleFailure("getQuotes", error);
    }

    return hits;
  }

  static async setQuotes(
    quotes: LiveMarketQuote[],
    ttlSeconds = 60,
    provider: MarketProviderName = "twelve-data",
  ): Promise<void> {
    const client = this.getClient();
    if (!client || quotes.length === 0) {
      return;
    }

    const nowMs = Date.now();
    const fetchedAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + Math.max(1, ttlSeconds) * 1000).toISOString();

    const rows = quotes
      .filter((quote) => Number.isFinite(quote.price) && quote.price > 0)
      .map((quote) => ({
        symbol: quote.symbol.trim().toUpperCase(),
        provider,
        name: quote.name,
        price: quote.price,
        bid: quote.bid,
        ask: quote.ask,
        change_percent: quote.changePercent,
        quote_timestamp: quote.timestamp,
        fetched_at: fetchedAt,
        expires_at: expiresAt,
      }));

    if (rows.length === 0) {
      return;
    }

    try {
      const { error } = await client
        .from("market_quote_cache")
        .upsert(rows, { onConflict: "symbol" });

      if (error) {
        this.handleFailure("setQuotes", error);
      }
    } catch (error) {
      this.handleFailure("setQuotes", error);
    }
  }

  /* ------------------------------------------------------------
   * OHLCV CANDLES — Persistent SWR (market_candles_cache + legacy fallback)
   * ------------------------------------------------------------ */

  /**
   * Reads `(symbol, timeframe)` from `public.market_candles_cache` WITHOUT
   * filtering out expired rows so callers get both fresh hits and SWR stale
   * fallbacks in a single round-trip. Falls back cleanly to legacy
   * `public.market_candle_cache` if the new table is not yet present.
   */
  static async getCandlesSwr(
    symbol: string,
    interval: CandleInterval,
    outputsize: number,
  ): Promise<SharedCandleCacheRecord | null> {
    const client = this.getClient();
    if (!client) {
      return null;
    }

    const normalizedSymbol = symbol.trim().toUpperCase();
    if (!normalizedSymbol) {
      return null;
    }

    const timeframe = toCanonicalTimeframe(interval);

    try {
      const { data, error } = await client
        .from("market_candles_cache")
        .select("candles, provider, fetched_at, expires_at")
        .eq("symbol", normalizedSymbol)
        .eq("timeframe", timeframe)
        .maybeSingle();

      if (error) {
        if (!isMissingTableError(error)) {
          this.handleFailure("getCandlesSwr", error);
          return null;
        }
      } else if (data) {
        const row = data as SwrCandleRow;
        if (Array.isArray(row.candles) && row.candles.length >= outputsize) {
          const expiresAt = Date.parse(row.expires_at);
          const fetchedAt =
            row.fetched_at && Number.isFinite(Date.parse(row.fetched_at))
              ? new Date(Date.parse(row.fetched_at)).toISOString()
              : new Date().toISOString();
          const normalizedCandles = (row.candles as MarketCandle[]).slice(-outputsize);
          return {
            candles: normalizedCandles,
            provider: normalizeProviderName(row.provider),
            fetchedAt,
            expiresAt: Number.isFinite(expiresAt) ? expiresAt : 0,
            isFresh: Number.isFinite(expiresAt) && expiresAt > Date.now(),
          };
        }
      }
    } catch (error) {
      if (!isMissingTableError(error)) {
        this.handleFailure("getCandlesSwr", error);
        return null;
      }
    }

    // Legacy Phase C table fallback (zero-downtime compatibility)
    return this.getLegacyCandles(normalizedSymbol, interval, outputsize);
  }

  private static async getLegacyCandles(
    normalizedSymbol: string,
    interval: CandleInterval,
    outputsize: number,
  ): Promise<SharedCandleCacheRecord | null> {
    const client = this.getClient();
    if (!client) return null;

    try {
      const nowIso = new Date().toISOString();
      const { data, error } = await client
        .from("market_candle_cache")
        .select("candles, provider, fetched_at, expires_at")
        .eq("symbol", normalizedSymbol)
        .eq("interval", interval)
        .eq("outputsize", outputsize)
        .gt("expires_at", nowIso)
        .maybeSingle();

      if (error || !data) {
        return null;
      }

      const row = data as SwrCandleRow;
      const expiresAt = Date.parse(row.expires_at);
      if (
        !Number.isFinite(expiresAt) ||
        expiresAt <= Date.now() ||
        !Array.isArray(row.candles) ||
        row.candles.length === 0
      ) {
        return null;
      }

      return {
        candles: row.candles as MarketCandle[],
        provider: normalizeProviderName(row.provider),
        fetchedAt:
          row.fetched_at && Number.isFinite(Date.parse(row.fetched_at))
            ? new Date(Date.parse(row.fetched_at)).toISOString()
            : new Date().toISOString(),
        expiresAt,
        isFresh: true,
      };
    } catch {
      return null;
    }
  }

  static async getCandles(
    symbol: string,
    interval: CandleInterval,
    outputsize: number,
  ): Promise<SharedCandleCacheRecord | null> {
    const hit = await this.getCandlesSwr(symbol, interval, outputsize);
    return hit && hit.isFresh ? hit : null;
  }

  static async setCandles(
    symbol: string,
    interval: CandleInterval,
    outputsize: number,
    candles: MarketCandle[],
    ttlSeconds = 300,
    provider: MarketProviderName = "twelve-data",
    fetchedAtIso?: string,
  ): Promise<void> {
    const client = this.getClient();
    if (!client || candles.length === 0) {
      return;
    }

    const normalizedSymbol = symbol.trim().toUpperCase();
    const timeframe = toCanonicalTimeframe(interval);
    const nowMs = Date.now();
    const fetchedAt = fetchedAtIso ?? new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + Math.max(1, ttlSeconds) * 1000).toISOString();
    const lastTimestamp = candles[candles.length - 1]?.timestamp;
    const latestCandleMs = lastTimestamp ? Date.parse(lastTimestamp) : Number.NaN;
    const latestCandleIso = Number.isFinite(latestCandleMs)
      ? new Date(latestCandleMs).toISOString()
      : null;

    let wrotePrimary = false;
    try {
      const { error } = await client.from("market_candles_cache").upsert(
        {
          symbol: normalizedSymbol,
          timeframe,
          provider,
          candles,
          candle_count: candles.length,
          latest_candle_at: latestCandleIso,
          fetched_at: fetchedAt,
          expires_at: expiresAt,
        },
        { onConflict: "symbol,timeframe" },
      );

      if (!error) {
        wrotePrimary = true;
      } else if (!isMissingTableError(error)) {
        this.handleFailure("setCandles", error);
        return;
      }
    } catch (error) {
      if (!isMissingTableError(error)) {
        this.handleFailure("setCandles", error);
        return;
      }
    }

    if (!wrotePrimary) {
      // Fallback write to legacy table if market_candles_cache is not present yet
      try {
        const { error } = await client.from("market_candle_cache").upsert(
          {
            symbol: normalizedSymbol,
            interval,
            outputsize,
            provider,
            candles,
            latest_candle_at: latestCandleIso,
            fetched_at: fetchedAt,
            expires_at: expiresAt,
          },
          { onConflict: "symbol,interval,outputsize" },
        );
        if (error) {
          this.handleFailure("setCandles", error);
        }
      } catch (error) {
        this.handleFailure("setCandles", error);
      }
    }
  }

  /* ------------------------------------------------------------
   * ANALYSIS SNAPSHOTS & AI BRIEFS
   * ------------------------------------------------------------ */

  static async getAnalysisEntry<T>(
    cacheKey: string,
  ): Promise<SharedAnalysisCacheRecord<T> | null> {
    const client = this.getClient();
    if (!client || !cacheKey.trim()) {
      return null;
    }

    try {
      const nowIso = new Date().toISOString();
      const { data, error } = await client
        .from("analysis_snapshot_cache")
        .select("payload, generated_at, expires_at")
        .eq("cache_key", cacheKey)
        .gt("expires_at", nowIso)
        .maybeSingle();

      if (error) {
        this.handleFailure("getAnalysisEntry", error);
        return null;
      }

      if (!data) {
        return null;
      }

      const row = data as AnalysisRow;
      const expiresAt = Date.parse(row.expires_at);
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        return null;
      }

      return {
        payload: row.payload as T,
        generatedAt: row.generated_at,
        expiresAt,
      };
    } catch (error) {
      this.handleFailure("getAnalysisEntry", error);
      return null;
    }
  }

  static async setAnalysisEntry<T>(entry: {
    cacheKey: string;
    kind: SharedAnalysisKind;
    symbol: string;
    timeframe?: string | null;
    payload: T;
    generatedAt: string;
    ttlSeconds: number;
  }): Promise<void> {
    const client = this.getClient();
    if (!client) {
      return;
    }

    const generatedMs = Date.parse(entry.generatedAt);
    const baseMs = Number.isFinite(generatedMs) ? generatedMs : Date.now();
    const generatedAtIso = new Date(baseMs).toISOString();
    const expiresAtIso = new Date(
      Math.max(Date.now(), baseMs) + Math.max(1, entry.ttlSeconds) * 1000,
    ).toISOString();

    try {
      const { error } = await client.from("analysis_snapshot_cache").upsert(
        {
          cache_key: entry.cacheKey,
          kind: entry.kind,
          symbol: entry.symbol.trim().toUpperCase(),
          timeframe: entry.timeframe ?? null,
          payload: entry.payload,
          generated_at: generatedAtIso,
          expires_at: expiresAtIso,
        },
        { onConflict: "cache_key" },
      );

      if (error) {
        this.handleFailure("setAnalysisEntry", error);
      }
    } catch (error) {
      this.handleFailure("setAnalysisEntry", error);
    }
  }

  static async deleteAnalysisEntry(cacheKey: string): Promise<void> {
    const client = this.getClient();
    if (!client || !cacheKey.trim()) {
      return;
    }

    try {
      const { error } = await client
        .from("analysis_snapshot_cache")
        .delete()
        .eq("cache_key", cacheKey);

      if (error) {
        this.handleFailure("deleteAnalysisEntry", error);
      }
    } catch (error) {
      this.handleFailure("deleteAnalysisEntry", error);
    }
  }

  /* ------------------------------------------------------------
   * DISTRIBUTED PROVIDER RATE LIMITS & COOLDOWN
   * ------------------------------------------------------------ */

  static async consumeProviderBudget(
    provider: string,
    credits: number,
    limit: number,
    windowSeconds = 60,
  ): Promise<ProviderBudgetDecision | null> {
    const client = this.getClient();
    if (!client) {
      return null;
    }

    try {
      const { data, error } = await client.rpc("consume_provider_budget", {
        p_provider: provider,
        p_credits: credits,
        p_limit: limit,
        p_window_seconds: windowSeconds,
      });

      if (error) {
        this.handleFailure("consumeProviderBudget", error);
        return null;
      }

      const row = (Array.isArray(data) ? data[0] : data) as
        | BudgetRpcRow
        | undefined;

      if (!row || typeof row.allowed !== "boolean") {
        this.handleFailure(
          "consumeProviderBudget",
          new Error("Malformed RPC response"),
        );
        return null;
      }

      return {
        allowed: row.allowed,
        retryAfterSeconds: Math.max(0, Number(row.retry_after_seconds) || 0),
        creditsRemaining: Math.max(0, Number(row.credits_remaining) || 0),
        reason: row.reason ?? (row.allowed ? "ok" : "budget_exhausted"),
      };
    } catch (error) {
      this.handleFailure("consumeProviderBudget", error);
      return null;
    }
  }

  static async setProviderCooldown(
    provider: string,
    cooldownSeconds = 60,
    errorMessage?: string,
  ): Promise<number | null> {
    const client = this.getClient();
    if (!client) {
      return null;
    }

    try {
      const { data, error } = await client.rpc("set_provider_cooldown", {
        p_provider: provider,
        p_cooldown_seconds: cooldownSeconds,
        p_error_message: errorMessage ?? null,
      });

      if (error) {
        this.handleFailure("setProviderCooldown", error);
        return null;
      }

      const untilMs = typeof data === "string" ? Date.parse(data) : Number.NaN;
      return Number.isFinite(untilMs) ? untilMs : null;
    } catch (error) {
      this.handleFailure("setProviderCooldown", error);
      return null;
    }
  }
}
