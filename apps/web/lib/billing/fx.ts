import {
  DISPLAY_CURRENCIES,
  type FxRateMap,
  type FxRatesSnapshot,
} from "./pricing";

export const FALLBACK_USD_FX_RATES: FxRateMap = {
  USD: 1,
  NGN: 1550,
  GHS: 15.5,
  ZAR: 18.5,
  CAD: 1.4,
  GBP: 0.79,
  EUR: 0.92,
};

const DEFAULT_FX_API_URL = "https://open.er-api.com/v6/latest/USD";
const FX_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const FX_FETCH_TIMEOUT_MS = 3500;

interface CachedEntry {
  snapshot: FxRatesSnapshot;
  expiresAt: number;
}

let memoryCache: CachedEntry | null = null;

function isValidRate(currency: string, value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return false;
  }

  if (currency === "NGN") {
    return value >= 100 && value <= 20000;
  }

  return value >= 0.05 && value <= 100000;
}

function buildFallbackSnapshot(): FxRatesSnapshot {
  return {
    base: "USD",
    rates: { ...FALLBACK_USD_FX_RATES },
    source: "fallback",
    fetchedAt: new Date().toISOString(),
  };
}

/**
 * Fetches and caches live USD FX rates for local currency display and
 * Paystack NGN settlement conversion, with a deterministic safe fallback
 * whenever the upstream FX endpoint is unavailable.
 */
export async function getUsdFxRates(
  options: { forceRefresh?: boolean } = {},
): Promise<FxRatesSnapshot> {
  const now = Date.now();
  if (!options.forceRefresh && memoryCache && memoryCache.expiresAt > now) {
    return memoryCache.snapshot;
  }

  // Avoid outbound network calls during unit tests unless explicitly mocked
  if (
    (process.env.VITEST === "true" || process.env.NODE_ENV === "test") &&
    !options.forceRefresh
  ) {
    return buildFallbackSnapshot();
  }

  const endpoint = process.env.FX_RATES_API_URL?.trim() || DEFAULT_FX_API_URL;

  try {
    const response = await fetch(endpoint, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(FX_FETCH_TIMEOUT_MS),
      next: { revalidate: 21600 },
    });

    if (!response.ok) {
      return buildFallbackSnapshot();
    }

    const payload = (await response.json()) as {
      rates?: Record<string, unknown>;
      conversion_rates?: Record<string, unknown>;
    };

    const rawRates = payload.rates ?? payload.conversion_rates;
    if (!rawRates || typeof rawRates !== "object") {
      return buildFallbackSnapshot();
    }

    const resolved: FxRateMap = { ...FALLBACK_USD_FX_RATES };
    let allLive = true;

    for (const currency of DISPLAY_CURRENCIES) {
      if (currency === "USD") {
        resolved.USD = 1;
        continue;
      }

      const candidate = rawRates[currency];
      if (isValidRate(currency, candidate)) {
        resolved[currency] = Number(candidate.toFixed(6));
      } else {
        allLive = false;
      }
    }

    const snapshot: FxRatesSnapshot = {
      base: "USD",
      rates: resolved,
      source: allLive ? "live" : "fallback",
      fetchedAt: new Date().toISOString(),
    };

    memoryCache = {
      snapshot,
      expiresAt: now + FX_CACHE_TTL_MS,
    };

    return snapshot;
  } catch {
    return buildFallbackSnapshot();
  }
}

export function resetFxCacheForTesting(): void {
  memoryCache = null;
}
