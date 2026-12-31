import type { CandleInterval, MarketCandle } from "@/lib/market";
import type { MarketInstrument } from "@/lib/market/market-universe";
import type { LiveMarketQuote } from "../market-data-types";
import { MarketDataError } from "../market-data-errors";
import type { MarketDataAdapter } from "../provider-types";

const BINANCE_ENDPOINTS = [
  "https://api.binance.com",
  "https://data-api.binance.vision",
] as const;

const INTERVAL_MAP: Record<CandleInterval, string> = {
  "1min": "1m",
  "5min": "5m",
  "15min": "15m",
  "30min": "30m",
  "1h": "1h",
  "2h": "2h",
  "4h": "4h",
  "8h": "8h",
  "1day": "1d",
};

type BinanceKlineRow = [
  number, // 0: open time ms
  string, // 1: open
  string, // 2: high
  string, // 3: low
  string, // 4: close
  string, // 5: volume
  ...unknown[],
];

interface BinanceTicker24h {
  symbol?: string;
  lastPrice?: string;
  priceChangePercent?: string;
  closeTime?: number;
}

export class BinanceAdapter implements MarketDataAdapter {
  readonly id = "binance" as const;
  readonly label = "Binance";

  supports(instrument: MarketInstrument): boolean {
    return Boolean(
      instrument.enabled &&
        instrument.assetClass === "crypto" &&
        instrument.providerSymbols.binance,
    );
  }

  isConfigured(): boolean {
    // Public market data API — no API key required
    return true;
  }

  async fetchCandles(
    instrument: MarketInstrument,
    interval: CandleInterval,
    outputsize: number,
  ): Promise<MarketCandle[]> {
    const binanceSymbol = instrument.providerSymbols.binance;
    if (!binanceSymbol) {
      throw new MarketDataError("Instrument not mapped for Binance.", {
        provider: this.id,
        retryable: false,
      });
    }

    const binanceInterval = INTERVAL_MAP[interval];
    const limit = Math.min(Math.max(outputsize, 1), 1000);
    const data = await this.fetchJsonWithMirror<BinanceKlineRow[]>(
      `/api/v3/klines?symbol=${encodeURIComponent(binanceSymbol)}&interval=${encodeURIComponent(binanceInterval)}&limit=${limit}`,
    );

    if (!Array.isArray(data) || data.length === 0) {
      throw new MarketDataError("Binance returned no candle data.", {
        provider: this.id,
        retryable: true,
      });
    }

    const candles: MarketCandle[] = [];
    for (const row of data) {
      if (!Array.isArray(row) || row.length < 6) continue;
      const openTime = Number(row[0]);
      const open = Number(row[1]);
      const high = Number(row[2]);
      const low = Number(row[3]);
      const close = Number(row[4]);
      const volume = Number(row[5]);

      if (
        !Number.isFinite(openTime) ||
        !Number.isFinite(open) ||
        !Number.isFinite(high) ||
        !Number.isFinite(low) ||
        !Number.isFinite(close) ||
        low <= 0 ||
        high < low
      ) {
        continue;
      }

      candles.push({
        symbol: instrument.symbol,
        interval,
        timestamp: new Date(openTime).toISOString(),
        open,
        high: Math.max(high, open, close),
        low: Math.min(low, open, close),
        close,
        volume: Number.isFinite(volume) ? volume : null,
      });
    }

    if (candles.length === 0) {
      throw new MarketDataError("Binance returned malformed candle series.", {
        provider: this.id,
        retryable: true,
      });
    }

    return candles.sort(
      (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp),
    );
  }

  async fetchQuotes(instruments: MarketInstrument[]): Promise<LiveMarketQuote[]> {
    const supported = instruments.filter((item) =>
      Boolean(item.providerSymbols.binance),
    );
    if (supported.length === 0) return [];

    const byBinanceSymbol = new Map(
      supported.map((item) => [item.providerSymbols.binance!, item] as const),
    );

    const symbolsParam = JSON.stringify([...byBinanceSymbol.keys()]);
    const rows = await this.fetchJsonWithMirror<BinanceTicker24h[]>(
      `/api/v3/ticker/24hr?symbols=${encodeURIComponent(symbolsParam)}`,
    );

    if (!Array.isArray(rows) || rows.length === 0) {
      throw new MarketDataError("Binance returned no ticker data.", {
        provider: this.id,
        retryable: true,
      });
    }

    const quotes: LiveMarketQuote[] = [];
    for (const row of rows) {
      const instrument = row.symbol ? byBinanceSymbol.get(row.symbol) : undefined;
      const price = Number(row.lastPrice);
      const changePercent = Number(row.priceChangePercent);
      const closeTime = Number(row.closeTime);

      if (
        !instrument ||
        !Number.isFinite(price) ||
        price <= 0 ||
        !Number.isFinite(changePercent)
      ) {
        continue;
      }

      quotes.push({
        symbol: instrument.symbol,
        name: instrument.name,
        bid: null,
        ask: null,
        price,
        changePercent,
        timestamp: Number.isFinite(closeTime)
          ? new Date(closeTime).toISOString()
          : new Date().toISOString(),
      });
    }

    if (quotes.length === 0) {
      throw new MarketDataError("Binance returned no valid quotes.", {
        provider: this.id,
        retryable: true,
      });
    }

    return quotes;
  }

  private async fetchJsonWithMirror<T>(pathAndQuery: string): Promise<T> {
    let lastError: MarketDataError | null = null;

    for (const baseUrl of BINANCE_ENDPOINTS) {
      try {
        const response = await fetch(`${baseUrl}${pathAndQuery}`, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(8_000),
          cache: "no-store",
        });

        if (response.status === 451 || response.status === 403) {
          lastError = new MarketDataError(
            `Binance endpoint ${baseUrl} restricted (${response.status}).`,
            { status: response.status, provider: this.id, retryable: true },
          );
          continue;
        }

        if (!response.ok) {
          throw new MarketDataError(
            `Binance API error ${response.status}.`,
            {
              status: response.status,
              provider: this.id,
              retryable: response.status === 429 || response.status >= 500,
            },
          );
        }

        return (await response.json()) as T;
      } catch (error) {
        lastError =
          error instanceof MarketDataError
            ? error
            : new MarketDataError("Unable to reach Binance public API.", {
                provider: this.id,
                retryable: true,
              });
      }
    }

    throw (
      lastError ??
      new MarketDataError("Unable to load data from Binance.", {
        provider: this.id,
        retryable: true,
      })
    );
  }
}
