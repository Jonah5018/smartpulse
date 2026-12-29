import type { CandleInterval, MarketCandle } from "@/lib/market";
import type { LiveMarketQuote } from "@/lib/providers/market-data/market-data-types";
import { getAdminClient } from "@/lib/supabase/admin";

export type SharedAnalysisKind = "institutional_snapshot" | "ai_brief";

export interface SharedQuoteCacheRecord {
  quote: LiveMarketQuote;
  expiresAt: number;
}

export interface SharedCandleCacheRecord {
  candles: MarketCandle[];
  expiresAt: number;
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
  name: string;
  price: number;
  bid: number | null;
  ask: number | null;
  change_percent: number;
  quote_timestamp: string;
  expires_at: string;
}

interface CandleRow {
  candles: unknown;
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
   * QUOTES
   * ------------------------------------------------------------ */

  static async getQuotes(
    symbols: string[],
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
      const nowIso = new Date().toISOString();
      const { data, error } = await client
        .from("market_quote_cache")
        .select(
          "symbol, name, price, bid, ask, change_percent, quote_timestamp, expires_at",
        )
        .in("symbol", normalized)
        .gt("expires_at", nowIso);

      if (error) {
        this.handleFailure("getQuotes", error);
        return hits;
      }

      const now = Date.now();
      for (const row of (data ?? []) as QuoteRow[]) {
        const expiresAt = Date.parse(row.expires_at);
        if (
          !Number.isFinite(expiresAt) ||
          expiresAt <= now ||
          !Number.isFinite(row.price) ||
          row.price <= 0
        ) {
          continue;
        }

        const key = row.symbol.trim().toUpperCase();
        hits.set(key, {
          quote: {
            symbol: row.symbol,
            name: row.name,
            bid: row.bid,
            ask: row.ask,
            price: row.price,
            changePercent: row.change_percent,
            timestamp: new Date(Date.parse(row.quote_timestamp)).toISOString(),
          },
          expiresAt,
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
    provider = "twelve-data",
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
   * OHLC CANDLES
   * ------------------------------------------------------------ */

  static async getCandles(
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

    try {
      const nowIso = new Date().toISOString();
      const { data, error } = await client
        .from("market_candle_cache")
        .select("candles, expires_at")
        .eq("symbol", normalizedSymbol)
        .eq("interval", interval)
        .eq("outputsize", outputsize)
        .gt("expires_at", nowIso)
        .maybeSingle();

      if (error) {
        this.handleFailure("getCandles", error);
        return null;
      }

      if (!data) {
        return null;
      }

      const row = data as CandleRow;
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
        expiresAt,
      };
    } catch (error) {
      this.handleFailure("getCandles", error);
      return null;
    }
  }

  static async setCandles(
    symbol: string,
    interval: CandleInterval,
    outputsize: number,
    candles: MarketCandle[],
    ttlSeconds = 60,
    provider = "twelve-data",
  ): Promise<void> {
    const client = this.getClient();
    if (!client || candles.length === 0) {
      return;
    }

    const normalizedSymbol = symbol.trim().toUpperCase();
    const nowMs = Date.now();
    const fetchedAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + Math.max(1, ttlSeconds) * 1000).toISOString();
    const lastTimestamp = candles[candles.length - 1]?.timestamp;
    const latestCandleMs = lastTimestamp ? Date.parse(lastTimestamp) : Number.NaN;

    try {
      const { error } = await client.from("market_candle_cache").upsert(
        {
          symbol: normalizedSymbol,
          interval,
          outputsize,
          provider,
          candles,
          latest_candle_at: Number.isFinite(latestCandleMs)
            ? new Date(latestCandleMs).toISOString()
            : null,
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
