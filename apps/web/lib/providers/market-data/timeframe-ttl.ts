import type { CandleInterval } from "@/lib/market";

export type CanonicalTimeframe =
  | "M1"
  | "M5"
  | "M15"
  | "M30"
  | "H1"
  | "H2"
  | "H4"
  | "H8"
  | "D1";

const INTERVAL_TO_TIMEFRAME: Record<CandleInterval, CanonicalTimeframe> = {
  "1min": "M1",
  "5min": "M5",
  "15min": "M15",
  "30min": "M30",
  "1h": "H1",
  "2h": "H2",
  "4h": "H4",
  "8h": "H8",
  "1day": "D1",
};

/**
 * Smart freshness TTLs by timeframe so we avoid burning Twelve Data credits
 * re-fetching higher-timeframe candles that have not closed yet:
 *   - M15: 5 minutes (300s)
 *   - H1:  15 minutes (900s)
 *   - H4:  60 minutes (3600s)
 *   - D1:  4 hours (14400s)
 */
const INTERVAL_TTL_SECONDS: Record<CandleInterval, number> = {
  "1min": 60,
  "5min": 120,
  "15min": 300,
  "30min": 600,
  "1h": 900,
  "2h": 1800,
  "4h": 3600,
  "8h": 7200,
  "1day": 14400,
};

export function toCanonicalTimeframe(
  interval: CandleInterval,
): CanonicalTimeframe {
  return INTERVAL_TO_TIMEFRAME[interval];
}

export function getCandleTtlSeconds(interval: CandleInterval): number {
  return INTERVAL_TTL_SECONDS[interval];
}
