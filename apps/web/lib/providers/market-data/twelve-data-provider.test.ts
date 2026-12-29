import { afterEach, describe, expect, it, vi } from "vitest";
import { TwelveDataProvider } from "./twelve-data-provider";

const sampleQuote = (symbol: string) => ({
  symbol,
  name: symbol,
  close: "1.275",
  percent_change: "0.25",
  datetime: "2026-09-28 12:00:00",
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("TwelveDataProvider errors", () => {
  it("returns a typed error when the API key is missing", async () => {
    vi.stubEnv("TWELVE_DATA_API_KEY", "");
    await expect(TwelveDataProvider.candles("GBP/USD", "15min")).rejects.toMatchObject({
      name: "MarketDataError", provider: "twelve-data", retryable: false,
    });
  });

  it("normalizes network failures without exposing request credentials", async () => {
    vi.stubEnv("TWELVE_DATA_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Fetch failed with apikey=test-key")));
    await expect(TwelveDataProvider.candles("GBP/USD", "15min")).rejects.toMatchObject({
      name: "MarketDataError", provider: "twelve-data", retryable: true,
      message: "Unable to load 15min candle data for GBP/USD.",
    });
  });
});

describe("TwelveDataProvider quote batching", () => {
  it("deduplicates aliases and chunks requests by TWELVE_DATA_MAX_QUOTE_BATCH", async () => {
    vi.stubEnv("TWELVE_DATA_API_KEY", "test-key");
    vi.stubEnv("TWELVE_DATA_MAX_QUOTE_BATCH", "2");

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            "GBP/USD": sampleQuote("GBP/USD"),
            "EUR/USD": sampleQuote("EUR/USD"),
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(sampleQuote("USD/JPY")), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const quotes = await TwelveDataProvider.quotes([
      "GBPUSD",
      "GBP/USD",
      "EUR/USD",
      "USDJPY",
    ]);

    expect(quotes.map((quote) => quote.symbol)).toEqual([
      "GBP/USD",
      "EUR/USD",
      "USD/JPY",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get("symbol")).toBe(
      "GBP/USD,EUR/USD",
    );
    expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get("symbol")).toBe(
      "USD/JPY",
    );
  });

  it("returns valid quotes when a batch contains an isolated non-429 symbol error", async () => {
    vi.stubEnv("TWELVE_DATA_API_KEY", "test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            "GBP/USD": sampleQuote("GBP/USD"),
            "EUR/USD": { status: "error", code: 404, message: "Symbol temporarily missing" },
          }),
          { status: 200 },
        ),
      ),
    );

    const quotes = await TwelveDataProvider.quotes(["GBP/USD", "EUR/USD"]);
    expect(quotes.map((quote) => quote.symbol)).toEqual(["GBP/USD"]);
  });

  it("surfaces a retryable 429 error when any symbol in a batch hits rate limits", async () => {
    vi.stubEnv("TWELVE_DATA_API_KEY", "test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            "GBP/USD": sampleQuote("GBP/USD"),
            "EUR/USD": { status: "error", code: 429, message: "Minute credits exceeded" },
          }),
          { status: 200 },
        ),
      ),
    );

    await expect(TwelveDataProvider.quotes(["GBP/USD", "EUR/USD"])).rejects.toMatchObject({
      name: "MarketDataError",
      status: 429,
      retryable: true,
    });
  });
});
