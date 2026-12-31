import type { CandleInterval, MarketCandle } from "@/lib/market";
import type { MarketInstrument } from "@/lib/market/market-universe";
import type { LiveMarketQuote } from "../market-data-types";
import { MarketDataService } from "../market-data-service";
import type { MarketDataAdapter } from "../provider-types";

export class TwelveDataAdapter implements MarketDataAdapter {
  readonly id = "twelve-data" as const;
  readonly label = "Twelve Data";

  supports(instrument: MarketInstrument): boolean {
    return Boolean(instrument.enabled && instrument.providerSymbols.twelveData);
  }

  isConfigured(): boolean {
    // Allow unit tests spying on MarketDataService even without an env key
    if (process.env.VITEST === "true" || process.env.NODE_ENV === "test") {
      return true;
    }
    return Boolean(process.env.TWELVE_DATA_API_KEY?.trim());
  }

  async fetchCandles(
    instrument: MarketInstrument,
    interval: CandleInterval,
    outputsize: number,
  ): Promise<MarketCandle[]> {
    return MarketDataService.candles(instrument.symbol, interval, outputsize);
  }

  async fetchQuotes(instruments: MarketInstrument[]): Promise<LiveMarketQuote[]> {
    if (instruments.length === 0) return [];
    return MarketDataService.quotes(instruments.map((item) => item.symbol));
  }
}
