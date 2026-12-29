import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { setAdminClientForTesting } from "@/lib/supabase/admin";
import { SharedCacheStore } from "@/lib/cache/shared-cache-store";
import { AnalysisCache, AnalysisCacheService } from "@/lib/analysis-cache";
import type { AnalysisSnapshot } from "@/lib/analysis-cache";
import { createSetup } from "@/lib/testing/institutional-setup-fixture";
import { OpportunityService } from "@/lib/opportunity";
import { DecisionService } from "@/lib/decision";
import { TradeJournalService } from "@/lib/trade-journal";

function buildSnapshot(symbol: string, generatedAt: string): AnalysisSnapshot {
  const setup = createSetup({ symbol });
  return {
    symbol: setup.symbol,
    generatedAt,
    setup,
    opportunity: OpportunityService.fromInstitutionalSetup(setup),
    focus: null,
    decision: DecisionService.evaluate(setup),
    tradeJournal: TradeJournalService.fromInstitutionalSetup(setup),
  };
}

function createAnalysisSupabaseMock() {
  const rows = new Map<string, Record<string, unknown>>();

  const client = {
    from(table: string) {
      if (table !== "analysis_snapshot_cache") {
        throw new Error(`Unexpected table: ${table}`);
      }

      return {
        select() {
          let cacheKey = "";
          let gtMs = 0;
          const query = {
            eq(_col: string, value: string) {
              cacheKey = value;
              return query;
            },
            gt(_col: string, iso: string) {
              gtMs = Date.parse(iso);
              return query;
            },
            maybeSingle() {
              const row = rows.get(cacheKey);
              if (!row || Date.parse(String(row.expires_at)) <= gtMs) {
                return Promise.resolve({ data: null, error: null });
              }
              return Promise.resolve({ data: row, error: null });
            },
          };
          return query;
        },
        upsert(row: Record<string, unknown>) {
          rows.set(String(row.cache_key), row);
          return Promise.resolve({ error: null });
        },
        delete() {
          return {
            eq(_col: string, key: string) {
              rows.delete(key);
              return Promise.resolve({ error: null });
            },
          };
        },
      };
    },
  };

  return { client: client as unknown as SupabaseClient, rows };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-18T20:00:00Z"));
  AnalysisCache.clear();
  SharedCacheStore.resetCircuitBreaker();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  AnalysisCache.clear();
  setAdminClientForTesting(undefined);
  SharedCacheStore.resetCircuitBreaker();
});

describe("AnalysisCacheService shared persistence", () => {
  it("preserves 7-day weekend study snapshots and journal captures across cold starts", async () => {
    const { client } = createAnalysisSupabaseMock();
    setAdminClientForTesting(client);

    const snapshot = buildSnapshot("GBP/USD", "2026-09-18T20:00:00.000Z");
    await AnalysisCacheService.save(snapshot);

    // Simulate cold start on another serverless instance 2 days later (Sunday).
    AnalysisCache.clear();
    vi.setSystemTime(new Date("2026-09-20T14:00:00Z"));

    const studySnapshot = await AnalysisCacheService.get("gbp/usd");
    expect(studySnapshot).toEqual(snapshot);

    // Live freshness expires after 60s even while the 7-day study snapshot persists.
    const liveSnapshot = await AnalysisCacheService.getLive("GBP/USD");
    expect(liveSnapshot).toBeNull();
  });

  it("shares AI briefs across instances via L2 cache", async () => {
    const { client } = createAnalysisSupabaseMock();
    setAdminClientForTesting(client);

    await AnalysisCacheService.saveAiBrief("GBP/USD", "15min", {
      signature: "sig-1",
      brief: "Shared brief.",
    });

    AnalysisCache.clear();
    const hydrated = await AnalysisCacheService.getAiBrief("GBPUSD", "15min");
    expect(hydrated).toEqual({ signature: "sig-1", brief: "Shared brief." });
  });

  it("degrades safely to L1 cache when Supabase is unreachable", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const brokenClient = {
      from() {
        return {
          upsert: () => Promise.reject(new Error("database unavailable")),
          select: () => ({
            eq: () => ({
              gt: () => ({
                maybeSingle: () => Promise.reject(new Error("database unavailable")),
              }),
            }),
          }),
        };
      },
    } as unknown as SupabaseClient;
    setAdminClientForTesting(brokenClient);

    const snapshot = buildSnapshot("EUR/USD", "2026-09-18T20:00:00.000Z");
    await expect(AnalysisCacheService.save(snapshot)).resolves.toBeUndefined();
    expect(await AnalysisCacheService.getLive("EUR/USD")).toEqual(snapshot);
  });
});
