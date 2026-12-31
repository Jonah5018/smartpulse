import type { CandleInterval, MarketCandle } from "@/lib/market";
import type { MarketInstrument } from "@/lib/market/market-universe";
import type { LiveMarketQuote } from "./market-data-types";
import { MarketDataError } from "./market-data-errors";
import { RequestBudget } from "./request-budget";
import { ProviderCircuitBreaker } from "./circuit-breaker";
import type { MarketDataAdapter, MarketProviderName } from "./provider-types";
import { TwelveDataAdapter } from "./adapters/twelve-data-adapter";
import { BinanceAdapter } from "./adapters/binance-adapter";
import { FinnhubAdapter } from "./adapters/finnhub-adapter";
import { AlphaVantageAdapter } from "./adapters/alpha-vantage-adapter";
import { YahooFinanceAdapter } from "./adapters/yahoo-finance-adapter";

export interface RoutedCandlesResult {
  candles: MarketCandle[];
  provider: MarketProviderName;
  fetchedAt: string;
}

export interface RoutedQuotesResult {
  quotes: LiveMarketQuote[];
  provider: MarketProviderName;
  providers: MarketProviderName[];
  fetchedAt: string;
}

function isRateLimitError(error: unknown): boolean {
  if (error instanceof MarketDataError) {
    return (
      error.status === 429 ||
      /rate[- ]?limit|credit|too many requests/i.test(error.message)
    );
  }
  return false;
}

export class ProviderRouter {
  private readonly adapters: Record<MarketProviderName, MarketDataAdapter>;
  private readonly breaker: ProviderCircuitBreaker;
  private budget: RequestBudget;

  constructor(options?: {
    adapters?: Partial<Record<MarketProviderName, MarketDataAdapter>>;
    breaker?: ProviderCircuitBreaker;
    budget?: RequestBudget;
  }) {
    this.adapters = {
      "twelve-data": options?.adapters?.["twelve-data"] ?? new TwelveDataAdapter(),
      binance: options?.adapters?.binance ?? new BinanceAdapter(),
      finnhub: options?.adapters?.finnhub ?? new FinnhubAdapter(),
      "alpha-vantage":
        options?.adapters?.["alpha-vantage"] ?? new AlphaVantageAdapter(),
      "yahoo-finance":
        options?.adapters?.["yahoo-finance"] ?? new YahooFinanceAdapter(),
    };
    this.breaker = options?.breaker ?? new ProviderCircuitBreaker();
    this.budget = options?.budget ?? new RequestBudget();
  }

  getCircuitBreaker(): ProviderCircuitBreaker {
    return this.breaker;
  }

  getBudget(): RequestBudget {
    return this.budget;
  }

  reset(): void {
    this.breaker.reset();
    this.budget = new RequestBudget();
  }

  /**
   * Asset-class provider priority order:
   * - Crypto (BTC/USD, ETH/USD): Binance -> Twelve Data -> Yahoo Finance
   * - Forex & Metals: Twelve Data -> Finnhub -> Alpha Vantage -> Yahoo Finance
   */
  getChainForInstrument(instrument: MarketInstrument): MarketProviderName[] {
    if (instrument.assetClass === "crypto") {
      return ["binance", "twelve-data", "yahoo-finance"];
    }
    return ["twelve-data", "finnhub", "alpha-vantage", "yahoo-finance"];
  }

  async fetchCandles(
    instrument: MarketInstrument,
    interval: CandleInterval,
    outputsize: number,
  ): Promise<RoutedCandlesResult> {
    const chain = this.getChainForInstrument(instrument);
    let lastError: MarketDataError | null = null;

    for (const providerId of chain) {
      const adapter = this.adapters[providerId];
      if (!adapter.supports(instrument) || !adapter.isConfigured()) {
        continue;
      }

      if (this.breaker.isOpen(providerId)) {
        lastError ??= new MarketDataError(
          `${adapter.label} is in rate-limit cooldown (${this.breaker.remainingCooldownSeconds(providerId)}s remaining).`,
          { status: 429, provider: providerId, retryable: true },
        );
        continue;
      }

      try {
        const candles =
          providerId === "twelve-data"
            ? await this.budget.run(
                () => adapter.fetchCandles(instrument, interval, outputsize),
                1,
              )
            : await adapter.fetchCandles(instrument, interval, outputsize);

        if (!Array.isArray(candles) || candles.length === 0) {
          throw new MarketDataError(`${adapter.label} returned empty candles.`, {
            provider: providerId,
            retryable: true,
          });
        }

        this.breaker.recordSuccess(providerId);
        return {
          candles,
          provider: providerId,
          fetchedAt: new Date().toISOString(),
        };
      } catch (error) {
        const rateLimited = isRateLimitError(error);
        this.breaker.recordFailure(providerId, {
          isRateLimit: rateLimited,
          reason: error instanceof Error ? error.message : "unknown",
        });

        const normalized =
          error instanceof MarketDataError
            ? error
            : new MarketDataError(
                error instanceof Error
                  ? error.message
                  : `${adapter.label} failed.`,
                { provider: providerId, retryable: true },
              );

        // Preserve 429 status if all providers ultimately fail
        if (!lastError || normalized.status === 429) {
          lastError = normalized;
        }
      }
    }

    throw (
      lastError ??
      new MarketDataError(
        `All market data providers failed for ${instrument.symbol} (${interval}).`,
        { retryable: true },
      )
    );
  }

  async fetchQuotes(instruments: MarketInstrument[]): Promise<RoutedQuotesResult> {
    if (instruments.length === 0) {
      return {
        quotes: [],
        provider: "twelve-data",
        providers: [],
        fetchedAt: new Date().toISOString(),
      };
    }

    const crypto = instruments.filter((i) => i.assetClass === "crypto");
    const nonCrypto = instruments.filter((i) => i.assetClass !== "crypto");

    const resolved = new Map<string, LiveMarketQuote>();
    const usedProviders = new Set<MarketProviderName>();
    let firstError: MarketDataError | null = null;

    // 1. Crypto quotes: Binance primary -> Twelve Data -> Yahoo
    if (crypto.length > 0) {
      const cryptoResult = await this.fetchQuoteGroup(crypto, [
        "binance",
        "twelve-data",
        "yahoo-finance",
      ]);
      for (const quote of cryptoResult.quotes) {
        resolved.set(quote.symbol.trim().toUpperCase(), quote);
      }
      if (cryptoResult.provider) usedProviders.add(cryptoResult.provider);
      if (cryptoResult.error && !firstError) firstError = cryptoResult.error;
    }

    // 2. Forex & Metals quotes: Twelve Data primary -> Yahoo fallback
    if (nonCrypto.length > 0) {
      const fxResult = await this.fetchQuoteGroup(nonCrypto, [
        "twelve-data",
        "yahoo-finance",
      ]);
      for (const quote of fxResult.quotes) {
        resolved.set(quote.symbol.trim().toUpperCase(), quote);
      }
      if (fxResult.provider) usedProviders.add(fxResult.provider);
      if (fxResult.error && !firstError) firstError = fxResult.error;
    }

    const quotes: LiveMarketQuote[] = [];
    for (const instrument of instruments) {
      const hit = resolved.get(instrument.symbol.trim().toUpperCase());
      if (hit) quotes.push(hit);
    }

    if (quotes.length === 0 && firstError) {
      throw firstError;
    }

    const providerList = [...usedProviders];
    return {
      quotes,
      provider: providerList[0] ?? "twelve-data",
      providers: providerList,
      fetchedAt: new Date().toISOString(),
    };
  }

  private async fetchQuoteGroup(
    group: MarketInstrument[],
    chain: MarketProviderName[],
  ): Promise<{
    quotes: LiveMarketQuote[];
    provider: MarketProviderName | null;
    error: MarketDataError | null;
  }> {
    let lastError: MarketDataError | null = null;

    for (const providerId of chain) {
      const adapter = this.adapters[providerId];
      if (!adapter.fetchQuotes || !adapter.isConfigured()) continue;

      const supported = group.filter((item) => adapter.supports(item));
      if (supported.length === 0) continue;

      if (this.breaker.isOpen(providerId)) {
        lastError ??= new MarketDataError(
          `${adapter.label} is in rate-limit cooldown.`,
          { status: 429, provider: providerId, retryable: true },
        );
        continue;
      }

      try {
        const quotes =
          providerId === "twelve-data"
            ? await this.budget.run(
                () => adapter.fetchQuotes!(supported),
                supported.length,
              )
            : await adapter.fetchQuotes(supported);

        if (quotes.length > 0) {
          this.breaker.recordSuccess(providerId);
          return { quotes, provider: providerId, error: null };
        }
      } catch (error) {
        const rateLimited = isRateLimitError(error);
        this.breaker.recordFailure(providerId, {
          isRateLimit: rateLimited,
          reason: error instanceof Error ? error.message : "unknown",
        });

        const normalized =
          error instanceof MarketDataError
            ? error
            : new MarketDataError(
                error instanceof Error
                  ? error.message
                  : `${adapter.label} quote fetch failed.`,
                { provider: providerId, retryable: true },
              );

        if (!lastError || normalized.status === 429) {
          lastError = normalized;
        }
      }
    }

    return { quotes: [], provider: null, error: lastError };
  }
}
