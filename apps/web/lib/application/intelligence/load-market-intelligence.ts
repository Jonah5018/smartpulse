import { discoverySymbols } from "@/lib/market-scanner/scan-schedule";
import { normalizeMarketSymbol, findInstrument } from "@/lib/market/market-universe";
import {
  MarketDataError,
  type DataFreshnessMeta,
} from "@/lib/providers/market-data";
import { InstitutionalSetupService } from "@/lib/institutional-setup";
import { OpportunityService } from "@/lib/opportunity";
import { FocusScoreService } from "@/lib/focus-score";
import { DecisionService } from "@/lib/decision";
import { MarketSessionService } from "@/lib/market-session";
import { MarketAvailabilityService } from "@/lib/market-session/market-availability-service";
import { getActiveMarketSymbols } from "@/lib/market/market-universe";
import { MarketSelectionService } from "@/lib/market-selection";
import { AIIntelligenceService } from "@/lib/ai/intelligence";
import { AnalysisCacheService, type AnalysisSnapshot } from "@/lib/analysis-cache";
import { TradeJournalService } from "@/lib/trade-journal";
import { LoadMacroIntelligence } from "@/lib/application/macro/load-macro-intelligence";
import { MacroContextBuilder, type MacroAnalysisResult } from "@/lib/macro";
import { RegimeEngine, type RegimeAnalysis } from "@/lib/market-regime";
import type { LiquidityAnalysis } from "@/lib/institutional/liquidity";
import type { ConfluenceResult } from "@/lib/institutional/confluence";

export interface MarketIntelligenceResult {
  symbol: string;
  session: ReturnType<typeof MarketSessionService.current>;
  generatedAt: string | null;
  setup: AnalysisSnapshot["setup"] | null;
  opportunity: AnalysisSnapshot["opportunity"] | null;
  focus: AnalysisSnapshot["focus"];
  decision: AnalysisSnapshot["decision"] | null;
  tradeJournal: AnalysisSnapshot["tradeJournal"] | null;
  marketSelection: ReturnType<typeof MarketSelectionService.select> | null;
  aiBrief: string | null;
  macroAnalysis: MacroAnalysisResult | null;
  liquidityAnalysis: LiquidityAnalysis | null;
  regime: RegimeAnalysis | null;
  confluence: ConfluenceResult | null;
  unavailableSections: string[];
  marketClosed: boolean;
  marketAvailability: ReturnType<typeof MarketAvailabilityService.current>;
  dataFreshness: DataFreshnessMeta | null;
}

export class LoadMarketIntelligence {
  static async execute(
    symbol: string,
    watchlist: string[] = []
  ): Promise<MarketIntelligenceResult> {

    const normalizedSymbol = normalizeMarketSymbol(symbol);
    if (!findInstrument(normalizedSymbol)?.enabled) {
      throw new MarketDataError("Unsupported or unavailable instrument.");
    }
    const session = MarketSessionService.current();
    const availability = MarketAvailabilityService.current(normalizedSymbol);
    const result: MarketIntelligenceResult = {
      symbol: normalizedSymbol,
      session,
      generatedAt: null,
      setup: null,
      opportunity: null,
      focus: null,
      decision: null,
      tradeJournal: null,
      marketSelection: null,
      aiBrief: null,
      macroAnalysis: null,
      liquidityAnalysis: null,
      regime: null,
      confluence: null,
      unavailableSections: [],
      marketClosed: !availability.isOpen,
      marketAvailability: availability,
      dataFreshness: null,
    };

    // Study snapshots have a separate lifetime from live analysis. Check the
    // market calendar before consulting either cache or requesting providers.
    if (!availability.isOpen) {
      const snapshot = await AnalysisCacheService.get(normalizedSymbol);
      return snapshot
        ? {
            ...result,
            ...snapshot,
            dataFreshness: {
              provider: snapshot.setup.dataFreshness?.provider ?? "twelve-data",
              isStale: true,
              fetchedAt: snapshot.generatedAt,
            },
          }
        : result;
    }

    if (!getActiveMarketSymbols().includes(normalizedSymbol)) {
      return result;
    }

    // Give the inspected market priority over discovery requests. If all live
    // providers fail, fall back to the last saved institutional snapshot with
    // `isStale: true` instead of showing an empty "unavailable" dead-end.
    let requested: AnalysisSnapshot;
    try {
      requested = await this.analyze(normalizedSymbol);
      result.dataFreshness = requested.setup.dataFreshness ?? {
        provider: "twelve-data",
        isStale: false,
        fetchedAt: requested.generatedAt,
      };
    } catch (error) {
      if (error instanceof MarketDataError) {
        const cachedSnapshot = await AnalysisCacheService.get(normalizedSymbol);
        if (cachedSnapshot) {
          requested = cachedSnapshot;
          result.dataFreshness = {
            provider:
              cachedSnapshot.setup.dataFreshness?.provider ?? "twelve-data",
            isStale: true,
            fetchedAt: cachedSnapshot.generatedAt,
          };
        } else {
          throw error;
        }
      } else {
        throw error;
      }
    }
    Object.assign(result, requested);
    if (!requested.focus) result.unavailableSections.push("Focus score");

    const candidates = discoverySymbols(normalizedSymbol, watchlist);

    const [discovery] = await Promise.all([
      Promise.allSettled(candidates.map((candidate) => this.analyze(candidate))),
      this.loadContext(result, requested),
    ]);

    const opportunities = { [normalizedSymbol]: requested.opportunity };
    for (const entry of discovery) {
      if (entry.status === "fulfilled") {
        opportunities[entry.value.symbol] = entry.value.opportunity;
      }
    }
    if (discovery.some((entry) => entry.status === "rejected")) {
      result.unavailableSections.push("Some market rankings");
    }

    // Watchlist preferences are request-specific and must never be saved in
    // the shared market snapshot or discarded on a cache hit.
    result.marketSelection = MarketSelectionService.select(watchlist, opportunities);
    return result;
  }

  private static async analyze(symbol: string): Promise<AnalysisSnapshot> {
    const cached = await AnalysisCacheService.getLive(symbol);
    if (cached) return cached;

    const setup = await InstitutionalSetupService.current(symbol, "15min", 200);
    const opportunity = OpportunityService.fromInstitutionalSetup(setup);
    const focus = await FocusScoreService.fromOpportunity(opportunity).catch(() => {
      console.warn("Focus score unavailable for %s: calendar data could not be loaded.", symbol);
      return null;
    });
    const snapshot: AnalysisSnapshot = {
      symbol: setup.symbol,
      generatedAt: new Date().toISOString(),
      setup,
      opportunity,
      focus,
      decision: DecisionService.evaluate(setup),
      tradeJournal: TradeJournalService.fromInstitutionalSetup(setup),
    };
    await AnalysisCacheService.save(snapshot);
    return snapshot;
  }

  private static async loadContext(
    result: MarketIntelligenceResult,
    snapshot: AnalysisSnapshot
  ): Promise<void> {
    // Drive Liquidity Ladder and Confluence Matrix from the single canonical setup.
    result.liquidityAnalysis = snapshot.setup.liquidity;
    result.confluence = snapshot.setup.confluence;

    const technicalRegime = {
      contextTrend: snapshot.setup.contextTrend,
      marketStructure: snapshot.setup.marketStructure,
      multiTimeframeAlignment: snapshot.setup.multiTimeframeAlignment,
      candlePhase: snapshot.setup.priceAction?.candleContext.phase,
      breakoutState: snapshot.setup.priceAction?.breakout.state,
      displacementDetected: snapshot.setup.displacement?.detected ?? false,
    };

    const [macro] = await Promise.allSettled([
      LoadMacroIntelligence.execute(),
    ]);

    if (macro.status === "rejected") {
      result.unavailableSections.push("Macro context and AI brief");
      const emptyMacro = MacroContextBuilder.build({
        insights: [],
        overallBias: "neutral",
        confidence: 0,
        generatedAt: new Date(),
      });
      result.regime = RegimeEngine.analyze(emptyMacro, technicalRegime);
      return;
    }

    // Reuse one macro result for the AI brief and regime (with structural fallback).
    result.macroAnalysis = macro.value;
    const macroContext = MacroContextBuilder.build(macro.value);
    result.regime = RegimeEngine.analyze(macroContext, technicalRegime);

    result.aiBrief = await AIIntelligenceService.generateBrief(snapshot.setup, macro.value)
      .catch(() => {
        console.warn("AI brief unavailable for %s.", snapshot.symbol);
        return null;
      });
  }
}
