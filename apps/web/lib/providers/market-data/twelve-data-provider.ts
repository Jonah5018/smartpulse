import { findInstrument } from "@/lib/market/market-universe";

import type {
  CandleInterval,
  MarketCandle,
} from "@/lib/market";

import type {
  LiveMarketQuote,
} from "./market-data-types";

import {
  MarketDataError,
} from "./market-data-errors";

interface TwelveDataErrorResponse {
  status?: "error";

  code?: number;

  message?: string;
}

interface TwelveDataQuote {
  symbol?: string;

  name?: string;

  close?: string | number;

  percent_change?: string | number;

  datetime?: string;
}

interface TwelveDataQuoteResponse
  extends TwelveDataErrorResponse {
  [key: string]:
    | TwelveDataQuote
    | TwelveDataErrorResponse
    | string
    | number
    | undefined;
}

interface TwelveDataCandle {
  datetime?: string;

  open?: string | number;

  high?: string | number;

  low?: string | number;

  close?: string | number;
}

interface TwelveDataCandleResponse
  extends TwelveDataErrorResponse {
  values?: TwelveDataCandle[];
}

export class TwelveDataProvider {
  private static readonly BASE_URL =
    "https://api.twelvedata.com";

  private static readonly DEFAULT_MAX_QUOTE_BATCH = 8;

  private static readonly HARD_MAX_QUOTE_BATCH = 120;

  /**
   * Maximum number of symbols included in a single Twelve Data `/quote` HTTP
   * call. Defaults to 8 (matching the default per-minute credit ceiling) and
   * can be tuned via `TWELVE_DATA_MAX_QUOTE_BATCH`.
   */
  static getMaxQuoteBatchSize(): number {
    const raw = Number(process.env.TWELVE_DATA_MAX_QUOTE_BATCH);
    if (!Number.isInteger(raw) || raw < 1) {
      return this.DEFAULT_MAX_QUOTE_BATCH;
    }

    return Math.min(raw, this.HARD_MAX_QUOTE_BATCH);
  }

  /**
   * Fetches the latest market quotes
   * for the requested symbols, batching
   * multiple symbols into a single `/quote`
   * request up to the configured batch size.
   */
  static async quotes(
    symbols: string[]
  ): Promise<LiveMarketQuote[]> {
    const apiKey =
      this.getApiKey();

    if (
      symbols.length === 0
    ) {
      return [];
    }

    const providerSymbols = [
      ...new Set(symbols.map((symbol) => this.providerSymbol(symbol))),
    ];

    const batchSize = this.getMaxQuoteBatchSize();
    const collected: LiveMarketQuote[] = [];

    for (let offset = 0; offset < providerSymbols.length; offset += batchSize) {
      const chunk = providerSymbols.slice(offset, offset + batchSize);
      const chunkQuotes = await this.fetchQuoteChunk(chunk, apiKey);
      collected.push(...chunkQuotes);
    }

    return collected;
  }

  private static async fetchQuoteChunk(
    providerSymbols: string[],
    apiKey: string
  ): Promise<LiveMarketQuote[]> {
    const url =
      new URL(
        `${this.BASE_URL}/quote`
      );

    url.searchParams.set(
      "symbol",
      providerSymbols.join(",")
    );

    url.searchParams.set(
      "apikey",
      apiKey
    );

    url.searchParams.set("timezone", "UTC");

    try {
      const response =
        await fetch(
          url.toString(),
          {
            next: {
              revalidate: 60,
            },
            signal: AbortSignal.timeout(15_000),
          }
        );

      const data =
        (await response.json()) as
          TwelveDataQuoteResponse;

      this.assertSuccessfulResponse(
        response.status,
        data
      );

      return this.parseQuotes(
        data,
        providerSymbols.length
      );
    } catch (error) {
      throw this.normalizeError(
        error,
        "Unable to load market quotes from Twelve Data."
      );
    }
  }

  /**
   * Fetches historical OHLC candles
   * for technical and institutional
   * market analysis.
   */
  static async candles(
    symbol: string,
    interval: CandleInterval,
    outputsize: number = 200
  ): Promise<MarketCandle[]> {
    const apiKey = this.getApiKey();
    symbol = findInstrument(symbol)?.symbol ?? symbol;

    if (!["1min", "5min", "15min", "30min", "1h", "2h", "4h", "8h", "1day"].includes(interval)) {
      throw new MarketDataError("Unsupported timeframe.", { provider: "twelve-data" });
    }

    if (
      !Number.isInteger(
        outputsize
      ) ||
      outputsize < 1 ||
      outputsize > 5000
    ) {
      throw new Error(
        "Candle outputsize must be an integer between 1 and 5000."
      );
    }

    const url =
      new URL(
        `${this.BASE_URL}/time_series`
      );

    url.searchParams.set(
      "symbol",
      this.providerSymbol(symbol)
    );

    url.searchParams.set(
      "interval",
      interval
    );

    url.searchParams.set(
      "outputsize",
      String(outputsize)
    );

    /*
     * SmartPulse's analysis engines
     * work chronologically.
     *
     * Twelve Data supports explicit
     * ordering, so request ascending
     * data directly.
     */
    url.searchParams.set(
      "order",
      "asc"
    );

    /*
     * Forex timestamps are returned
     * in UTC by default.
     *
     * Keeping the raw UTC timeline gives
     * our session engine one consistent
     * reference point.
     */
    url.searchParams.set(
      "timezone",
      "UTC"
    );

    url.searchParams.set(
      "apikey",
      apiKey
    );

    try {
      const response =
        await fetch(
          url.toString(),
          {
            next: {
              revalidate: 30,
            },
            signal: AbortSignal.timeout(15_000),
          }
        );

      const data =
        (await response.json()) as
          TwelveDataCandleResponse;

      this.assertSuccessfulResponse(
        response.status,
        data
      );

      return this.parseCandles(
        data,
        symbol,
        interval
      );
    } catch (error) {
      throw this.normalizeError(
        error,
        `Unable to load ${interval} candle data for ${symbol}.`
      );
    }
  }

  private static providerSymbol(value: string): string {
    const instrument = findInstrument(value);
    const mapped = instrument?.providerSymbols.twelveData;

    if (!instrument?.enabled || !mapped) {
      throw new MarketDataError("Unsupported or unavailable instrument.", { provider: "twelve-data" });
    }

    return mapped;
  }

  private static utcTimestamp(value: string): string {
    const normalized = value.includes("T") ? value : value.replace(" ", "T");
    const utc = /(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(normalized) ? normalized : normalized + "Z";
    const milliseconds = Date.parse(utc);

    if (!Number.isFinite(milliseconds)) {
      throw new MarketDataError("Invalid market-data timestamp.", { provider: "twelve-data" });
    }

    return new Date(milliseconds).toISOString();
  }

  /**
   * Ensures the API key exists before
   * making any external request.
   */
  private static getApiKey(): string {
    const apiKey =
      process.env.TWELVE_DATA_API_KEY;

    if (!apiKey) {
      throw new MarketDataError(
        "TWELVE_DATA_API_KEY is missing.",
        { provider: "twelve-data", retryable: false }
      );
    }

    return apiKey;
  }

  /**
   * Handles both HTTP errors and
   * Twelve Data's JSON-level errors.
   */
  private static assertSuccessfulResponse(
    status: number,
    data:
      | TwelveDataErrorResponse
      | TwelveDataQuoteResponse
      | TwelveDataCandleResponse
  ): void {
    if (
      status < 200 ||
      status >= 300
    ) {
      const message =
        data.message ??
        "Unknown Twelve Data API error.";

      throw new MarketDataError(
        `Twelve Data API error ${status}: ${message}`,
        {
          status,

          provider:
            "twelve-data",

          retryable:
            status === 429 ||
            status >= 500,
        }
      );
    }

    if (
      data.status ===
      "error"
    ) {
      const code =
        data.code ?? null;

      const codeText =
        code !== null
          ? ` (${code})`
          : "";

      throw new MarketDataError(
        `Twelve Data API error${codeText}: ${
          data.message ??
          "Unknown API error."
        }`,
        {
          status: code,

          provider:
            "twelve-data",

          retryable:
            code === 429 ||
            (code !== null &&
              code >= 500),
        }
      );
    }
  }

  /**
   * Converts Twelve Data's quote
   * response into SmartPulse's
   * internal quote representation.
   *
   * IMPORTANT:
   *
   * Twelve Data's current quote endpoint
   * provides the latest market price,
   * not an executable bid/ask pair.
   *
   * Therefore SmartPulse must NOT
   * represent the same price as both
   * bid and ask.
   */
  private static parseQuotes(
    data: TwelveDataQuoteResponse,
    requestedCount: number = 1
  ): LiveMarketQuote[] {
    if (this.isQuote(data)) {
      return [this.toLiveQuote(data)];
    }

    const entries = Object.values(data);
    const errors = entries.filter((value): value is TwelveDataErrorResponse =>
      this.isErrorEntry(value)
    );

    const rateLimitError = errors.find((entry) => entry.code === 429);
    if (rateLimitError) {
      throw new MarketDataError(
        `Twelve Data API error (429): ${rateLimitError.message ?? "Rate limit exceeded."}`,
        {
          status: 429,
          provider: "twelve-data",
          retryable: true,
        }
      );
    }

    const quotes = entries
      .filter((value): value is TwelveDataQuote => this.isQuote(value))
      .map((quote) => this.toLiveQuote(quote));

    if (quotes.length === 0 && errors.length > 0) {
      const firstError = errors[0];
      const code = firstError.code ?? null;
      throw new MarketDataError(
        `Twelve Data API error${code !== null ? ` (${code})` : ""}: ${
          firstError.message ?? "Unknown API error."
        }`,
        {
          status: code,
          provider: "twelve-data",
          retryable: code === 429 || (code !== null && code >= 500),
        }
      );
    }

    if (quotes.length === 0 && requestedCount > 0) {
      throw new MarketDataError("Malformed market quote.", {
        provider: "twelve-data",
      });
    }

    return quotes;
  }

  private static toLiveQuote(quote: TwelveDataQuote): LiveMarketQuote {
    const price = this.toNumber(quote.close);
    const changePercent = this.toNumber(quote.percent_change);
    const instrument = findInstrument(quote.symbol ?? "");

    if (!instrument || price === null || price <= 0 || changePercent === null || !quote.datetime) {
      throw new MarketDataError("Malformed market quote.", { provider: "twelve-data" });
    }

    return {
      symbol: instrument.symbol,
      name: quote.name ?? instrument.name,
      bid: null,
      ask: null,
      price,
      changePercent,
      timestamp: this.utcTimestamp(quote.datetime),
    };
  }

  private static isErrorEntry(value: unknown): value is TwelveDataErrorResponse {
    if (typeof value !== "object" || value === null) {
      return false;
    }

    const candidate = value as TwelveDataErrorResponse;
    return candidate.status === "error";
  }

  /**
   * Converts Twelve Data's OHLC response
   * into SmartPulse's canonical candle model.
   */
  private static parseCandles(
    data: TwelveDataCandleResponse,
    symbol: string,
    interval: CandleInterval
  ): MarketCandle[] {
    if (
      !Array.isArray(
        data.values
      )
    ) {
      throw new Error(
        `Twelve Data returned no candle data for ${symbol} (${interval}).`
      );
    }

    const candles =
      data.values.map(
        (candle) => {
          const open =
            this.toNumber(
              candle.open
            );

          const high =
            this.toNumber(
              candle.high
            );

          const low =
            this.toNumber(
              candle.low
            );

          const close =
            this.toNumber(
              candle.close
            );

          if (
            !candle.datetime ||
            open === null ||
            high === null ||
            low === null ||
            close === null
          ) {
            throw new Error(
              `Invalid candle returned for ${symbol} (${interval}).`
            );
          }

          if (
            low <= 0 ||
            high < low ||
            open < low ||
            open > high ||
            close < low ||
            close > high
          ) {
            throw new Error(
              `Invalid OHLC relationship returned for ${symbol} (${interval}) at ${candle.datetime}.`
            );
          }

          return {
            symbol,

            interval,

            timestamp:
              this.utcTimestamp(candle.datetime),

            open,

            high,

            low,

            close,
          };
        }
      );

    if (
      candles.length === 0
    ) {
      throw new Error(
        `Twelve Data returned an empty candle series for ${symbol} (${interval}).`
      );
    }

    const ordered = candles.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));

    if (ordered.some((candle, index) => index > 0 && candle.timestamp === ordered[index - 1].timestamp)) {
      throw new MarketDataError("Duplicate candle timestamps.", { provider: "twelve-data" });
    }

    return ordered;
  }

  /**
   * Type guard for quote objects.
   */
  private static isQuote(
    value: unknown
  ): value is TwelveDataQuote {
    if (
      typeof value !==
        "object" ||
      value === null
    ) {
      return false;
    }

    const candidate =
      value as TwelveDataQuote;

    return (
      typeof candidate.symbol ===
        "string" &&
      (
        typeof candidate.close ===
          "string" ||
        typeof candidate.close ===
          "number"
      )
    );
  }

  /**
   * Safely converts API numeric
   * values into JavaScript numbers.
   */
  private static toNumber(
    value:
      | string
      | number
      | undefined
  ): number | null {
    if (
      value === undefined || value === null || (typeof value === "string" && value.trim() === "")
    ) {
      return null;
    }

    const parsed =
      typeof value ===
      "number"
        ? value
        : Number(value);

    return Number.isFinite(
      parsed
    )
      ? parsed
      : null;
  }

  /**
   * Preserves useful API errors while
   * giving unexpected failures a
   * SmartPulse-specific message.
   */
  private static normalizeError(
    error: unknown,
    fallbackMessage: string
  ): MarketDataError {
    if (
      error instanceof
      MarketDataError
    ) {
      return error;
    }

    return new MarketDataError(
      fallbackMessage,
      { provider: "twelve-data", retryable: true }
    );
  }
}
