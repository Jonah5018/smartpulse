import { canonicalInstrumentId } from "@/lib/market/market-universe";
import { SharedCacheStore } from "@/lib/cache/shared-cache-store";
import { AnalysisCache as CoreCache } from "./analysis-cache";
import type { AnalysisSnapshot } from "./analysis-cache-types";

export interface CachedAIBrief {
  signature: string;
  brief: string;
}

export class AnalysisCacheService {
  /**
   * Keep institutional snapshots for 7 days.
   *
   * Weekend Study Mode and cross-instance "Save to journal" capture depend on
   * this persistence window.
   */
  private static readonly SNAPSHOT_TTL = 60 * 60 * 24 * 7;

  private static readonly LIVE_TTL_MS = 60 * 1000;

  private static readonly AI_BRIEF_TTL = 60;

  private static key(symbol: string) {
    return `snapshot:${canonicalInstrumentId(symbol)}`;
  }

  private static briefKey(symbol: string, timeframe: string) {
    return `ai-brief:${canonicalInstrumentId(symbol)}:${timeframe}`;
  }

  /**
   * Load the latest saved snapshot (L1 memory → L2 Supabase read-through).
   */
  static async get(symbol: string): Promise<AnalysisSnapshot | null> {
    const key = this.key(symbol);
    const local = CoreCache.get<AnalysisSnapshot>(key);
    if (local) return local;

    const remote = await SharedCacheStore.getAnalysisEntry<AnalysisSnapshot>(key);
    if (!remote) return null;

    const remainingSeconds = Math.max(
      1,
      Math.ceil((remote.expiresAt - Date.now()) / 1000),
    );
    CoreCache.set(key, remote.payload, remainingSeconds);
    return remote.payload;
  }

  /** Return only snapshots fresh enough to represent live conditions. */
  static async getLive(symbol: string): Promise<AnalysisSnapshot | null> {
    const snapshot = await this.get(symbol);
    if (!snapshot) return null;

    const age = Date.now() - Date.parse(snapshot.generatedAt);
    return age >= 0 && age < this.LIVE_TTL_MS ? snapshot : null;
  }

  /**
   * Save or overwrite a snapshot across L1 memory and L2 Supabase.
   */
  static async save(snapshot: AnalysisSnapshot): Promise<void> {
    const key = this.key(snapshot.symbol);
    CoreCache.set(key, snapshot, this.SNAPSHOT_TTL);

    await SharedCacheStore.setAnalysisEntry({
      cacheKey: key,
      kind: "institutional_snapshot",
      symbol: canonicalInstrumentId(snapshot.symbol),
      timeframe: snapshot.setup?.timeframe ?? null,
      payload: snapshot,
      generatedAt: snapshot.generatedAt,
      ttlSeconds: this.SNAPSHOT_TTL,
    });
  }

  /**
   * Determine whether a snapshot exists in L1 or L2.
   */
  static async has(symbol: string): Promise<boolean> {
    return (await this.get(symbol)) !== null;
  }

  /**
   * Delete one market snapshot from L1 and L2.
   */
  static async delete(symbol: string): Promise<void> {
    const key = this.key(symbol);
    CoreCache.delete(key);
    await SharedCacheStore.deleteAnalysisEntry(key);
  }

  /**
   * Load a cached AI market brief matching the prompt signature.
   */
  static async getAiBrief(
    symbol: string,
    timeframe: string,
  ): Promise<CachedAIBrief | null> {
    const key = this.briefKey(symbol, timeframe);
    const local = CoreCache.get<CachedAIBrief>(key);
    if (local) return local;

    const remote = await SharedCacheStore.getAnalysisEntry<CachedAIBrief>(key);
    if (!remote) return null;

    const remainingSeconds = Math.max(
      1,
      Math.ceil((remote.expiresAt - Date.now()) / 1000),
    );
    CoreCache.set(key, remote.payload, remainingSeconds);
    return remote.payload;
  }

  /**
   * Save an AI market brief to L1 and L2 so identical prompts reuse it across
   * serverless instances.
   */
  static async saveAiBrief(
    symbol: string,
    timeframe: string,
    value: CachedAIBrief,
    ttlSeconds = this.AI_BRIEF_TTL,
  ): Promise<void> {
    const key = this.briefKey(symbol, timeframe);
    CoreCache.set(key, value, ttlSeconds);

    await SharedCacheStore.setAnalysisEntry({
      cacheKey: key,
      kind: "ai_brief",
      symbol: canonicalInstrumentId(symbol),
      timeframe,
      payload: value,
      generatedAt: new Date().toISOString(),
      ttlSeconds,
    });
  }

  /**
   * Remove every saved study snapshot from local L1 memory (tests/maintenance).
   */
  static clear(): void {
    const keys = CoreCache.keys();

    for (const key of keys) {
      if (key.startsWith("snapshot:") || key.startsWith("ai-brief:")) {
        CoreCache.delete(key);
      }
    }
  }
}
