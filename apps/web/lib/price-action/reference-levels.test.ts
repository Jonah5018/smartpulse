import { describe, expect, it } from "vitest";
import { bar, structureFixture } from "@/lib/testing/ohlc-fixture";
import {
  calendarReferenceLevels,
  protectedSwing,
  sessionReferenceLevels,
} from "./reference-levels";

describe("evidence-backed reference levels", () => {
  it("only reports a complete UTC day and never fills a missing hour", () => {
    const candles = Array.from({ length: 24 }, (_, index) =>
      bar(index, {
        timestamp: new Date(Date.UTC(2026, 8, 28, index)).toISOString(),
        high: 101 + index,
      }),
    );
    const structure = structureFixture();
    const context = { candles, structure, external: structure };
    expect(
      calendarReferenceLevels({ "1h": context }, new Date("2026-09-29T12:00:00Z")),
    ).toEqual([
      expect.objectContaining({
        period: "previous_day",
        high: 124,
        low: 99,
        timezone: "UTC",
      }),
    ]);
    expect(
      calendarReferenceLevels(
        { "1h": { ...context, candles: candles.slice(1) } },
        new Date("2026-09-29T12:00:00Z"),
      ),
    ).toEqual([]);
  });

  it("reports a full crypto week when the existing H4 sample covers every bar", () => {
    const candles = Array.from({ length: 42 }, (_, index) =>
      bar(index, {
        timestamp: new Date(Date.UTC(2026, 8, 21) + index * 14_400_000).toISOString(),
      }),
    );
    const structure = structureFixture();
    const levels = calendarReferenceLevels(
      { "4h": { candles, structure, external: structure } },
      new Date("2026-09-29T12:00:00Z"),
    );
    expect(levels.some((level) => level.period === "previous_week")).toBe(true);
  });

  it("requires a structural consequence before labeling a low protected", () => {
    const candles = Array.from({ length: 20 }, (_, index) => bar(index));
    const structure = structureFixture({
      swings: [
        { type: "high", price: 110, index: 3, confirmedIndex: 5, time: bar(3).timestamp },
        { type: "low", price: 90, index: 8, confirmedIndex: 10, time: bar(8).timestamp },
      ],
    });
    expect(protectedSwing(candles, structure, "low")).toBeNull();
    candles[15] = bar(15, { high: 112, close: 111 });
    expect(protectedSwing(candles, structure, "low")).toBe(90);
    candles[19] = bar(19, { low: 88, close: 89 });
    expect(protectedSwing(candles, structure, "low")).toBeNull();
  });
});

describe("DST-aware ICT session levels (America/New_York)", () => {
  it("computes Asia, London, and New York killzones in EDT (UTC-4) and detects post-session sweeps", () => {
    // 2026-09-29 is in EDT (UTC-4):
    // Asian Range 20:00-00:00 NY (2026-09-28 NY) => 00:00-04:00 UTC on 2026-09-29
    // London      02:00-05:00 NY (2026-09-29 NY) => 06:00-09:00 UTC on 2026-09-29
    // New York    07:00-10:00 NY (2026-09-29 NY) => 11:00-14:00 UTC on 2026-09-29
    const baseMs = Date.UTC(2026, 8, 29, 0, 0);
    const candles = Array.from({ length: 64 }, (_, index) => {
      const ts = new Date(baseMs + index * 900_000).toISOString();
      if (index < 16) {
        // Asia 00:00-04:00 UTC -> high 110, low 100
        return bar(index, { timestamp: ts, high: 110, low: 100, close: 105 });
      }
      if (index >= 24 && index < 36) {
        // London 06:00-09:00 UTC -> sweeps Asia high (112), low 102
        return bar(index, { timestamp: ts, high: 112, low: 102, close: 108 });
      }
      if (index >= 44 && index < 56) {
        // New York 11:00-14:00 UTC -> stays inside London high (111), sweeps London low (101)
        return bar(index, { timestamp: ts, high: 111, low: 101, close: 106 });
      }
      return bar(index, { timestamp: ts, high: 106, low: 104, close: 105 });
    });

    const structure = structureFixture();
    const levels = sessionReferenceLevels(
      { "15min": { candles, structure, external: structure } },
      new Date(Date.UTC(2026, 8, 29, 16, 0)),
    );

    expect(levels).toHaveLength(3);
    expect(levels.find((l) => l.session === "asia")).toMatchObject({
      timezone: "America/New_York",
      sessionDate: "2026-09-28",
      start: "2026-09-29T00:00:00.000Z",
      end: "2026-09-29T04:00:00.000Z",
      high: 110,
      low: 100,
      sweptHigh: true,
      sweptLow: false,
    });
    expect(levels.find((l) => l.session === "london")).toMatchObject({
      sessionDate: "2026-09-29",
      start: "2026-09-29T06:00:00.000Z",
      end: "2026-09-29T09:00:00.000Z",
      high: 112,
      low: 102,
      sweptHigh: false,
      sweptLow: true,
    });
    expect(levels.find((l) => l.session === "new_york")).toMatchObject({
      sessionDate: "2026-09-29",
      start: "2026-09-29T11:00:00.000Z",
      end: "2026-09-29T14:00:00.000Z",
      high: 111,
      low: 101,
      sweptHigh: false,
      sweptLow: false,
    });
  });

  it("shifts UTC windows automatically during EST (UTC-5)", () => {
    // 2026-01-15 is in EST (UTC-5):
    // Asian Range 20:00-00:00 NY (2026-01-14 NY) => 01:00-05:00 UTC on 2026-01-15
    // London      02:00-05:00 NY (2026-01-15 NY) => 07:00-10:00 UTC on 2026-01-15
    // New York    07:00-10:00 NY (2026-01-15 NY) => 12:00-15:00 UTC on 2026-01-15
    const baseMs = Date.UTC(2026, 0, 15, 0, 0);
    const candles = Array.from({ length: 18 }, (_, hour) =>
      bar(hour, {
        timestamp: new Date(baseMs + hour * 3_600_000).toISOString(),
        high: 200 + hour,
        low: 100 - hour,
      }),
    );

    const structure = structureFixture({ timeframe: "1h" });
    const levels = sessionReferenceLevels(
      { "1h": { candles, structure, external: structure } },
      new Date(Date.UTC(2026, 0, 15, 18, 0)),
    );

    expect(levels).toHaveLength(3);
    expect(levels.find((l) => l.session === "asia")).toMatchObject({
      start: "2026-01-15T01:00:00.000Z",
      end: "2026-01-15T05:00:00.000Z",
    });
    expect(levels.find((l) => l.session === "london")).toMatchObject({
      start: "2026-01-15T07:00:00.000Z",
      end: "2026-01-15T10:00:00.000Z",
    });
    expect(levels.find((l) => l.session === "new_york")).toMatchObject({
      start: "2026-01-15T12:00:00.000Z",
      end: "2026-01-15T15:00:00.000Z",
    });
  });

  it("rejects incomplete or in-progress sessions without interpolating gaps", () => {
    const baseMs = Date.UTC(2026, 8, 29, 6, 0);
    // Full London EDT session (12 bars of 15min: 06:00-09:00 UTC)
    const fullLondon = Array.from({ length: 12 }, (_, index) =>
      bar(index, {
        timestamp: new Date(baseMs + index * 900_000).toISOString(),
      }),
    );
    const structure = structureFixture();

    // Missing one bar inside London -> rejected
    const withGap = [...fullLondon.slice(0, 5), ...fullLondon.slice(6)];
    expect(
      sessionReferenceLevels(
        { "15min": { candles: withGap, structure, external: structure } },
        new Date(Date.UTC(2026, 8, 29, 10, 0)),
      ),
    ).toEqual([]);

    // In-progress London (now is 08:30 UTC, session ends 09:00 UTC) -> rejected
    expect(
      sessionReferenceLevels(
        { "15min": { candles: fullLondon, structure, external: structure } },
        new Date(Date.UTC(2026, 8, 29, 8, 30)),
      ),
    ).toEqual([]);
  });
});
