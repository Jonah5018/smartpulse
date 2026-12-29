import type {
  InstitutionalSetup,
} from "@/lib/institutional-setup";

import {
  AIContextBuilder,
} from "./context-builder";

import {
  PromptBuilder,
} from "./prompt-builder";

import {
  OpenAIProvider,
} from "../providers";

import { AnalysisCacheService } from "@/lib/analysis-cache";

export class AIIntelligenceService {
  static createPrompt(
    setup: InstitutionalSetup,
    macroAnalysis: Parameters<typeof AIContextBuilder.build>[1]
  ) {
    const context =
      AIContextBuilder.build(
        setup,
        macroAnalysis
      );

    return PromptBuilder.build(
      context
    );
  }

  static async generateBrief(
    setup: InstitutionalSetup,
    macroAnalysis: Parameters<typeof AIContextBuilder.build>[1]
  ) {
    const prompt =
      this.createPrompt(setup, macroAnalysis);

    const signature = JSON.stringify(prompt);
    const cached = await AnalysisCacheService.getAiBrief(
      setup.symbol,
      setup.timeframe,
    );
    if (cached?.signature === signature) return cached.brief;

    const brief = await OpenAIProvider.generate(
      prompt.system,
      prompt.user
    );
    if (brief) {
      await AnalysisCacheService.saveAiBrief(
        setup.symbol,
        setup.timeframe,
        { signature, brief },
        60,
      );
    }
    return brief;
  }
}
