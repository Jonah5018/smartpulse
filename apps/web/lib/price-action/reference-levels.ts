import type {
  AnalysisContext,
  TimeframeAnalysisContext,
} from "@/lib/institutional-setup/analysis-context";
import type { MarketCandle } from "@/lib/market";
import type { MarketStructureAnalysis } from "@/lib/market-structure";

export interface CalendarReferenceLevel {
  period: "previous_day" | "previous_week";
  high: number;
  low: number;
  start: string;
  end: string;
  timezone: "UTC";
}

export type NamedSession = "asia" | "london" | "new_york";

export interface SessionReferenceLevel {
  session: NamedSession;
  label: string;
  timezone: "America/New_York";
  sessionDate: string;
  high: number;
  low: number;
  start: string;
  end: string;
  sweptHigh: boolean;
  sweptLow: boolean;
}

const NY_TIMEZONE = "America/New_York" as const;

const nyPartsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: NY_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

interface LocalDateParts {
  date: string;
  hour: number;
  minute: number;
}

function nyDateParts(timestampMs: number): LocalDateParts {
  const parts = nyPartsFormatter.formatToParts(new Date(timestampMs));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "00";

  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    hour: Number(get("hour")),
    minute: Number(get("minute")),
  };
}

interface SessionWindowSpec {
  session: NamedSession;
  label: string;
  startHour: number;
  endHour: number;
}

const ICT_SESSION_WINDOWS: readonly SessionWindowSpec[] = [
  { session: "asia", label: "Asian Range (20:00–00:00 NY)", startHour: 20, endHour: 24 },
  { session: "london", label: "London Killzone (02:00–05:00 NY)", startHour: 2, endHour: 5 },
  { session: "new_york", label: "New York Killzone (07:00–10:00 NY)", startHour: 7, endHour: 10 },
];

function extractSessionLevel(
  spec: SessionWindowSpec,
  candles: MarketCandle[],
  duration: number,
  nowMs: number,
): SessionReferenceLevel | null {
  const byDate = new Map<string, MarketCandle[]>();

  for (const candle of candles) {
    const time = Date.parse(candle.timestamp);
    if (!Number.isFinite(time) || time + duration > nowMs) continue;

    const ny = nyDateParts(time);
    if (ny.hour >= spec.startHour && ny.hour < spec.endHour) {
      const bucket = byDate.get(ny.date);
      if (bucket) {
        bucket.push(candle);
      } else {
        byDate.set(ny.date, [candle]);
      }
    }
  }

  const dates = [...byDate.keys()].sort().reverse();

  for (const sessionDate of dates) {
    const group = byDate
      .get(sessionDate)!
      .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));

    const firstTime = Date.parse(group[0].timestamp);
    const lastEnd = Date.parse(group[group.length - 1].timestamp) + duration;

    if (lastEnd > nowMs) continue;

    const startNy = nyDateParts(firstTime);
    const endNy = nyDateParts(lastEnd);
    const expectedEndHour = spec.endHour % 24;

    if (
      startNy.hour !== spec.startHour ||
      startNy.minute !== 0 ||
      endNy.hour !== expectedEndHour ||
      endNy.minute !== 0
    ) {
      continue;
    }

    const expectedBars = (lastEnd - firstTime) / duration;
    const contiguous =
      Number.isInteger(expectedBars) &&
      expectedBars > 0 &&
      group.length === expectedBars &&
      group.every(
        (candle, index) => Date.parse(candle.timestamp) === firstTime + index * duration,
      );

    if (!contiguous) continue;

    const high = Math.max(...group.map((candle) => candle.high));
    const low = Math.min(...group.map((candle) => candle.low));
    const postSession = candles.filter((candle) => {
      const time = Date.parse(candle.timestamp);
      return Number.isFinite(time) && time >= lastEnd && time + duration <= nowMs;
    });

    return {
      session: spec.session,
      label: spec.label,
      timezone: NY_TIMEZONE,
      sessionDate,
      high,
      low,
      start: new Date(firstTime).toISOString(),
      end: new Date(lastEnd).toISOString(),
      sweptHigh: postSession.some((candle) => candle.high > high),
      sweptLow: postSession.some((candle) => candle.low < low),
    };
  }

  return null;
}

/**
 * DST-aware ICT session liquidity levels anchored to America/New_York.
 * Only completed, gap-free sessions qualify; no missing bars are interpolated.
 */
export function sessionReferenceLevels(
  context: AnalysisContext,
  now = new Date(),
): SessionReferenceLevel[] {
  const nowMs = now.getTime();
  const candidates: Array<[TimeframeAnalysisContext | undefined, number]> = [
    [context["15min"], 900_000],
    [context["1h"], 3_600_000],
  ];

  return ICT_SESSION_WINDOWS.flatMap((spec) => {
    for (const [source, duration] of candidates) {
      if (!source || source.candles.length === 0) continue;
      const level = extractSessionLevel(spec, source.candles, duration, nowMs);
      if (level) return [level];
    }

    return [];
  });
}

/** Only complete UTC periods qualify. Gaps/closed sessions are not interpolated. */
export function calendarReferenceLevels(
  context: AnalysisContext,
  now = new Date(),
): CalendarReferenceLevel[] {
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const weekStart = dayStart - ((now.getUTCDay() + 6) % 7) * 86_400_000;
  const periods = [
    { period: "previous_day" as const, start: dayStart - 86_400_000, end: dayStart },
    {
      period: "previous_week" as const,
      start: weekStart - 7 * 86_400_000,
      end: weekStart,
    },
  ];
  const candidates: Array<[TimeframeAnalysisContext | undefined, number]> = [
    [context["1h"], 3_600_000],
    [context["4h"], 14_400_000],
    [context["15min"], 900_000],
  ];

  return periods.flatMap((period) => {
    for (const [source, duration] of candidates) {
      if (!source) continue;
      const candles = source.candles.filter((candle) => {
        const time = Date.parse(candle.timestamp);
        return time >= period.start && time < period.end;
      });
      const expected = (period.end - period.start) / duration;
      const complete =
        candles.length === expected &&
        candles.every(
          (candle, index) =>
            Date.parse(candle.timestamp) === period.start + index * duration,
        );

      if (complete) {
        return [
          {
            period: period.period,
            high: Math.max(...candles.map((candle) => candle.high)),
            low: Math.min(...candles.map((candle) => candle.low)),
            start: new Date(period.start).toISOString(),
            end: new Date(period.end).toISOString(),
            timezone: "UTC" as const,
          },
        ];
      }
    }

    return [];
  });
}

/** A protected pivot must precede a confirmed break of an opposing pivot. */
export function protectedSwing(
  candles: MarketCandle[],
  structure: MarketStructureAnalysis,
  side: "high" | "low",
): number | null {
  const swings = structure.swings ?? [];
  const candidate = [...swings].reverse().find((swing) => swing.type === side);
  if (!candidate) return null;

  const opposing = swings
    .filter((swing) => swing.type !== side && swing.index < candidate.index)
    .at(-1);
  if (!opposing) return null;

  const later = candles.slice(candidate.confirmedIndex + 1);
  const brokenOpposite = later.some((candle) =>
    side === "low" ? candle.close > opposing.price : candle.close < opposing.price,
  );
  const violated = later.some((candle) =>
    side === "low" ? candle.close < candidate.price : candle.close > candidate.price,
  );

  return brokenOpposite && !violated ? candidate.price : null;
}
