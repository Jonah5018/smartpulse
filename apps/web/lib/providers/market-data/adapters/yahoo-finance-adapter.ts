import type { CandleInterval, MarketCandle } from "@/lib/market";
import type { MarketInstrument } from "@/lib/market/market-universe";
import type { LiveMarketQuote } from "../market-data-types";
import { MarketDataError } from "../market-data-errors";
import type { MarketDataAdapter } from "../provider-types";

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: {
        regularMarketPrice?: number;
        chartPreviousClose?: number;
        previousClose?: number;
        regularMarketTime?: number;
      };
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>;
          high?: Array<number | null>;
          low?: Array<number | null>;
          close?: Array<number | null>;
          volume?: Array<number | null>;
        }>;
      };
    }>;
    error?: {
      code?: string;
      description?: string;
    } | null;
  };
}

interface YahooIntervalSpec {
  yahooInterval: string;
  range: string;
  aggregateBucketMs?: number;
}

const YAHOO_INTERVAL_SPEC: Record<CandleInterval, YahooIntervalSpec> = {
  "1min": { yahooInterval: "1m", range: "1d" },
  "5min": { yahooInterval: "5m", range: "5d" },
  "15min": { yahooInterval: "15m", range: "5d" },
  "30min": { yahooInterval: "30m", range: "1mo" },
  "1h": { yahooInterval: "60m", range: "1mo" },
  "2h": { yahooInterval: "60m", range: "2mo", aggregateBucketMs: 2 * 3600_000 },
  "4h": { yahooInterval: "60m", range: "3mo", aggregateBucketMs: 4 * 3600_000 },
  "8h": { yahooInterval: "60m", range: "6mo", aggregateBucketMs: 8 * 3600_000 },
  "1day": { yahooInterval: "1d", range: "2y" },
};

/**
 * Deterministically aggregates lower-timeframe OHLCV candles into fixed UTC
 * buckets (used e.g. to synthesize clean 4h bars from Yahoo 60m bars).
 */
export function aggregateCandlesByBucket(
  candles: MarketCandle[],
  symbol: string,
  targetInterval: CandleInterval,
  bucketMs: number,
): MarketCandle[] {
  const buckets = new Map<number, MarketCandle>();

  for (const bar of candles) {
    const ms = Date.parse(bar.timestamp);
    if (!Number.isFinite(ms)) continue;
    const bucketStart = Math.floor(ms / bucketMs) * bucketMs;
    const existing = buckets.get(bucketStart);

    if (!existing) {
      buckets.set(bucketStart, {
        symbol,
        interval: targetInterval,
        timestamp: new Date(bucketStart).toISOString(),
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume ?? null,
      });
    } else {
      existing.high = Math.max(existing.high, bar.high);
      existing.low = Math.min(existing.low, bar.low);
      existing.close = bar.close;
      if (bar.volume !== null && bar.volume !== undefined) {
        existing.volume = (existing.volume ?? 0) + bar.volume;
      }
    }
  }

  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, candle]) => candle);
}

export class YahooFinanceAdapter implements MarketDataAdapter {
  readonly id = "yahoo-finance" as const;
  readonly label = "Yahoo";

  supports(instrument: MarketInstrument): boolean {
    return Boolean(instrument.enabled && instrument.providerSymbols.yahoo);
  }

  isConfigured(): boolean {
    // Zero-key fallback
    return true;
  }

  async fetchCandles(
    instrument: MarketInstrument,
    interval: CandleInterval,
    outputsize: number,
  ): Promise<MarketCandle[]> {
    const ticker = instrument.providerSymbols.yahoo;
    if (!ticker) {
      throw new MarketDataError("Instrument not mapped for Yahoo Finance.", {
        provider: this.id,
        retryable: false,
      });
    }

    const spec = YAHOO_INTERVAL_SPEC[interval];
    const url = new URL(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}`,
    );
    url.searchParams.set("interval", spec.yahooInterval);
    url.searchParams.set("range", spec.range);
    url.searchParams.set("includePrePost", "false");

    const response = await fetch(url.toString(), {
      headers: {
        Accept: "application/json",
        "User-Agent": "SmartPulse/1.0 (+https://smartpulse.vercel.app)",
      },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });

    if (!response.ok) {
      throw new MarketDataError(`Yahoo Finance API error ${response.status}.`, {
        status: response.status,
        provider: this.id,
        retryable: response.status === 429 || response.status >= 500,
      });
    }

    const payload = (await response.json()) as YahooChartResponse;
    const result = payload.chart?.result?.[0];
    const timestamps = result?.timestamp;
    const quote = result?.indicators?.quote?.[0];

    if (
      payload.chart?.error ||
      !Array.isArray(timestamps) ||
      !quote ||
      !Array.isArray(quote.open) ||
      !Array.isArray(quote.high) ||
      !Array.isArray(quote.low) ||
      !Array.isArray(quote.close)
    ) {
      throw new MarketDataError(
        payload.chart?.error?.description ?? "Yahoo Finance returned no chart data.",
        { provider: this.id, retryable: true },
      );
    }

    const rawCandles: MarketCandle[] = [];
    const seenTimestamps = new Set<number>();

    for (let i = 0; i < timestamps.length; i++) {
      const ts = timestamps[i];
      const open = quote.open[i];
      const high = quote.high[i];
      const low = quote.low[i];
      const close = quote.close[i];
      const volume = quote.volume?.[i];

      if (
        typeof ts !== "number" ||
        !Number.isFinite(ts) ||
        seenTimestamps.has(ts) ||
        typeof open !== "number" ||
        typeof high !== "number" ||
        typeof low !== "number" ||
        typeof close !== "number" ||
        !Number.isFinite(open) ||
        !Number.isFinite(high) ||
        !Number.isFinite(low) ||
        !Number.isFinite(close) ||
        low <= 0
      ) {
        continue;
      }

      seenTimestamps.add(ts);
      rawCandles.push({
        symbol: instrument.symbol,
        interval: spec.aggregateBucketMs ? "1h" : interval,
        timestamp: new Date(ts * 1000).toISOString(),
        open,
        high: Math.max(high, open, close),
        low: Math.min(low, open, close),
        close,
        volume:
          typeof volume === "number" && Number.isFinite(volume) ? volume : null,
      });
    }

    if (rawCandles.length === 0) {
      throw new MarketDataError("Yahoo Finance returned an empty candle series.", {
        provider: this.id,
        retryable: true,
      });
    }

    const sorted = rawCandles.sort(
      (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp),
    );

    const normalized = spec.aggregateBucketMs
      ? aggregateCandlesByBucket(
          sorted,
          instrument.symbol,
          interval,
          spec.aggregateBucketMs,
        )
      : sorted;

    return normalized.slice(-outputsize);
  }

  async fetchQuotes(instruments: MarketInstrument[]): Promise<LiveMarketQuote[]> {
    const settled = await Promise.allSettled(
      instruments
        .filter((item) => Boolean(item.providerSymbols.yahoo))
        .map(async (instrument) => {
          const ticker = instrument.providerSymbols.yahoo!;
          const url = new URL(
            `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}`,
          );
          url.searchParams.set("interval", "1d");
          url.searchParams.set("range", "5d");

          const response = await fetch(url.toString(), {
            headers: {
              Accept: "application/json",
              "User-Agent": "SmartPulse/1.0 (+https://smartpulse.vercel.app)",
            },
            signal: AbortSignal.timeout(8_000),
            cache: "no-store",
          });

          if (!response.ok) {
            throw new MarketDataError(
              `Yahoo Finance quote error ${response.status}.`,
              { status: response.status, provider: this.id, retryable: true },
            );
          }

          const payload = (await response.json()) as YahooChartResponse;
          const meta = payload.chart?.result?.[0]?.meta;
          const price = meta?.regularMarketPrice;
          const prev = meta?.chartPreviousClose ?? meta?.previousClose;

          if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) {
            throw new MarketDataError("Yahoo Finance quote missing price.", {
              provider: this.id,
              retryable: true,
            });
          }

          const changePercent =
            typeof prev === "number" && Number.isFinite(prev) && prev > 0
              ? Number((((price - prev) / prev) * 100).toFixed(4))
              : 0;

          const tsMs =
            typeof meta?.regularMarketTime === "number" &&
            Number.isFinite(meta.regularMarketTime)
              ? meta.regularMarketTime * 1000
              : Date.now();

          return {
            symbol: instrument.symbol,
            name: instrument.name,
            bid: null,
            ask: null,
            price,
            changePercent,
            timestamp: new Date(tsMs).toISOString(),
          } satisfies LiveMarketQuote;
        }),
    );

    const quotes: LiveMarketQuote[] = [];
    for (const item of settled) {
      if (item.status === "fulfilled") {
        quotes.push(item.value);
      }
    }

    if (quotes.length === 0) {
      throw new MarketDataError("Yahoo Finance returned no quotes.", {
        provider: this.id,
        retryable: true,
      });
    }

    return quotes;
  }
}
