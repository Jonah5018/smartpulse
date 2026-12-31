import type { CandleInterval, MarketCandle } from "@/lib/market";
import type { MarketInstrument } from "@/lib/market/market-universe";
import { MarketDataError } from "../market-data-errors";
import type { MarketDataAdapter } from "../provider-types";
import { aggregateCandlesByBucket } from "./yahoo-finance-adapter";

interface AlphaVantageBar {
  "1. open"?: string;
  "2. high"?: string;
  "3. low"?: string;
  "4. close"?: string;
}

export class AlphaVantageAdapter implements MarketDataAdapter {
  readonly id = "alpha-vantage" as const;
  readonly label = "Alpha Vantage";

  supports(instrument: MarketInstrument): boolean {
    return Boolean(
      instrument.enabled &&
        instrument.providerSymbols.alphaVantage &&
        instrument.baseAsset &&
        instrument.quoteAsset,
    );
  }

  isConfigured(): boolean {
    return Boolean(process.env.ALPHA_VANTAGE_API_KEY?.trim());
  }

  async fetchCandles(
    instrument: MarketInstrument,
    interval: CandleInterval,
    outputsize: number,
  ): Promise<MarketCandle[]> {
    const apiKey = process.env.ALPHA_VANTAGE_API_KEY?.trim();
    if (!apiKey || !instrument.baseAsset || !instrument.quoteAsset) {
      throw new MarketDataError("Alpha Vantage is not configured.", {
        provider: this.id,
        retryable: false,
      });
    }

    const url = new URL("https://www.alphavantage.co/query");
    const isDaily = interval === "1day";
    const needs4hAggregation = interval === "4h";
    const avInterval =
      interval === "1min"
        ? "1min"
        : interval === "5min"
          ? "5min"
          : interval === "15min"
            ? "15min"
            : interval === "30min"
              ? "30min"
              : "60min";

    url.searchParams.set("function", isDaily ? "FX_DAILY" : "FX_INTRADAY");
    url.searchParams.set("from_symbol", instrument.baseAsset);
    url.searchParams.set("to_symbol", instrument.quoteAsset);
    if (!isDaily) {
      url.searchParams.set("interval", avInterval);
    }
    url.searchParams.set("outputsize", outputsize > 100 || needs4hAggregation ? "full" : "compact");
    url.searchParams.set("apikey", apiKey);

    const response = await fetch(url.toString(), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });

    if (!response.ok) {
      throw new MarketDataError(`Alpha Vantage API error ${response.status}.`, {
        status: response.status,
        provider: this.id,
        retryable: response.status === 429 || response.status >= 500,
      });
    }

    const payload = (await response.json()) as Record<string, unknown>;
    if (typeof payload.Note === "string" || typeof payload.Information === "string") {
      throw new MarketDataError(
        String(payload.Note ?? payload.Information),
        { status: 429, provider: this.id, retryable: true },
      );
    }

    const seriesKey = Object.keys(payload).find((key) =>
      key.toLowerCase().includes("time series"),
    );
    const series = seriesKey
      ? (payload[seriesKey] as Record<string, AlphaVantageBar> | undefined)
      : undefined;

    if (!series || typeof series !== "object") {
      throw new MarketDataError("Alpha Vantage returned no candle data.", {
        provider: this.id,
        retryable: true,
      });
    }

    const parsed: MarketCandle[] = [];
    const targetInterval: CandleInterval = needs4hAggregation ? "1h" : interval;

    for (const [rawTime, bar] of Object.entries(series)) {
      const normalizedTime = rawTime.includes("T")
        ? rawTime
        : rawTime.includes(" ")
          ? rawTime.replace(" ", "T") + "Z"
          : rawTime + "T00:00:00Z";
      const ms = Date.parse(normalizedTime);
      const open = Number(bar["1. open"]);
      const high = Number(bar["2. high"]);
      const low = Number(bar["3. low"]);
      const close = Number(bar["4. close"]);

      if (
        !Number.isFinite(ms) ||
        !Number.isFinite(open) ||
        !Number.isFinite(high) ||
        !Number.isFinite(low) ||
        !Number.isFinite(close) ||
        low <= 0
      ) {
        continue;
      }

      parsed.push({
        symbol: instrument.symbol,
        interval: targetInterval,
        timestamp: new Date(ms).toISOString(),
        open,
        high: Math.max(high, open, close),
        low: Math.min(low, open, close),
        close,
        volume: null,
      });
    }

    if (parsed.length === 0) {
      throw new MarketDataError("Alpha Vantage returned an empty candle series.", {
        provider: this.id,
        retryable: true,
      });
    }

    const sorted = parsed.sort(
      (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp),
    );

    const finalSeries = needs4hAggregation
      ? aggregateCandlesByBucket(sorted, instrument.symbol, "4h", 4 * 60 * 60 * 1000)
      : sorted;

    return finalSeries.slice(-outputsize);
  }
}
