import type { CandleInterval, MarketCandle } from "@/lib/market";
import type { MarketInstrument } from "@/lib/market/market-universe";
import type { LiveMarketQuote } from "./market-data-types";

export type MarketProviderName =
  | "twelve-data"
  | "binance"
  | "finnhub"
  | "alpha-vantage"
  | "yahoo-finance";

export interface DataFreshnessMeta {
  provider: MarketProviderName;
  isStale: boolean;
  fetchedAt: string;
}

export interface CandleSeriesResult extends DataFreshnessMeta {
  candles: MarketCandle[];
  expiresAt: string;
}

export interface QuoteBatchResult extends DataFreshnessMeta {
  quotes: LiveMarketQuote[];
  providers: MarketProviderName[];
}

export interface MarketDataAdapter {
  readonly id: MarketProviderName;
  readonly label: string;
  supports(instrument: MarketInstrument): boolean;
  isConfigured(): boolean;
  fetchCandles(
    instrument: MarketInstrument,
    interval: CandleInterval,
    outputsize: number,
  ): Promise<MarketCandle[]>;
  fetchQuotes?(instruments: MarketInstrument[]): Promise<LiveMarketQuote[]>;
}

export const PROVIDER_DISPLAY_NAMES: Record<MarketProviderName, string> = {
  "twelve-data": "Twelve Data",
  binance: "Binance",
  finnhub: "Finnhub",
  "alpha-vantage": "Alpha Vantage",
  "yahoo-finance": "Yahoo",
};

export function formatProviderDisplayName(provider: string): string {
  if (provider in PROVIDER_DISPLAY_NAMES) {
    return PROVIDER_DISPLAY_NAMES[provider as MarketProviderName];
  }
  return provider;
}

export function isFallbackProvider(provider: MarketProviderName): boolean {
  return (
    provider === "yahoo-finance" ||
    provider === "finnhub" ||
    provider === "alpha-vantage"
  );
}
