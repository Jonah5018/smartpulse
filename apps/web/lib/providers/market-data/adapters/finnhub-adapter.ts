import type { CandleInterval, MarketCandle } from "@/lib/market";
import type { MarketInstrument } from "@/lib/market/market-universe";
import { MarketDataError } from "../market-data-errors";
import type { MarketDataAdapter } from "../provider-types";

const RESOLUTION_MAP: Partial<Record<CandleInterval, { res: string; seconds: number }>> = {
  "1min": { res: "1", seconds: 60 },
  "5min": { res: "5", seconds: 300 },
  "15min": { res: "15", seconds: 900 },
  "30min": { res: "30", seconds: 1800 },
  "1h": { res: "60", seconds: 3600 },
  "4h": { res: "240", seconds: 14400 },
  "1day": { res: "D", seconds: 86400 },
};

interface FinnhubCandleResponse {
  s?: string;
  t?: number[];
  o?: number[];
  h?: number[];
  l?: number[];
  c?: number[];
  v?: number[];
}

export class FinnhubAdapter implements MarketDataAdapter {
  readonly id = "finnhub" as const;
  readonly label = "Finnhub";

  supports(instrument: MarketInstrument): boolean {
    return Boolean(instrument.enabled && instrument.providerSymbols.finnhub);
  }

  isConfigured(): boolean {
    return Boolean(process.env.FINNHUB_API_KEY?.trim());
  }

  async fetchCandles(
    instrument: MarketInstrument,
    interval: CandleInterval,
    outputsize: number,
  ): Promise<MarketCandle[]> {
    const apiKey = process.env.FINNHUB_API_KEY?.trim();
    const providerSymbol = instrument.providerSymbols.finnhub;
    const mapping = RESOLUTION_MAP[interval];

    if (!apiKey || !providerSymbol || !mapping) {
      throw new MarketDataError("Finnhub is unavailable for this request.", {
        provider: this.id,
        retryable: false,
      });
    }

    const toSec = Math.floor(Date.now() / 1000);
    // Pad lookback 1.8x to account for FX weekend closures
    const fromSec = toSec - Math.ceil(outputsize * mapping.seconds * 1.8);

    const url = new URL("https://finnhub.io/api/v1/forex/candle");
    url.searchParams.set("symbol", providerSymbol);
    url.searchParams.set("resolution", mapping.res);
    url.searchParams.set("from", String(fromSec));
    url.searchParams.set("to", String(toSec));
    url.searchParams.set("token", apiKey);

    const response = await fetch(url.toString(), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });

    if (!response.ok) {
      throw new MarketDataError(`Finnhub API error ${response.status}.`, {
        status: response.status,
        provider: this.id,
        retryable: response.status === 429 || response.status >= 500,
      });
    }

    const data = (await response.json()) as FinnhubCandleResponse;
    if (
      data.s !== "ok" ||
      !Array.isArray(data.t) ||
      !Array.isArray(data.o) ||
      !Array.isArray(data.h) ||
      !Array.isArray(data.l) ||
      !Array.isArray(data.c)
    ) {
      throw new MarketDataError("Finnhub returned no candle data.", {
        provider: this.id,
        retryable: true,
      });
    }

    const candles: MarketCandle[] = [];
    for (let i = 0; i < data.t.length; i++) {
      const ts = Number(data.t[i]);
      const open = Number(data.o[i]);
      const high = Number(data.h[i]);
      const low = Number(data.l[i]);
      const close = Number(data.c[i]);
      const volume = Array.isArray(data.v) ? Number(data.v[i]) : Number.NaN;

      if (
        !Number.isFinite(ts) ||
        !Number.isFinite(open) ||
        !Number.isFinite(high) ||
        !Number.isFinite(low) ||
        !Number.isFinite(close) ||
        low <= 0
      ) {
        continue;
      }

      candles.push({
        symbol: instrument.symbol,
        interval,
        timestamp: new Date(ts * 1000).toISOString(),
        open,
        high: Math.max(high, open, close),
        low: Math.min(low, open, close),
        close,
        volume: Number.isFinite(volume) ? volume : null,
      });
    }

    if (candles.length === 0) {
      throw new MarketDataError("Finnhub returned an empty candle series.", {
        provider: this.id,
        retryable: true,
      });
    }

    return candles
      .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
      .slice(-outputsize);
  }
}
