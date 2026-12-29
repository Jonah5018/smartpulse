import { describe, expect, it } from "vitest";
import { DecisionEngine } from "./decision-engine";
import { OpportunityEngine } from "@/lib/opportunity/opportunity-engine";
import { createSetup } from "@/lib/testing/institutional-setup-fixture";

describe("DecisionEngine signal accuracy", () => {
  it("confirms aligned ready setups only when displacement is detected in the setup direction", () => {
    const confirmed = DecisionEngine.evaluate(createSetup());

    expect(confirmed.state).toBe("confirmed");
    expect(confirmed.action).toBe("confirm");
    expect(confirmed.hasDisplacement).toBe(true);
    expect(confirmed.warnings).not.toContain(
      "Directional displacement has not yet been confirmed.",
    );
  });

  it("does not confirm a setup when displacement is an undetected object", () => {
    const setup = createSetup({
      displacement: {
        detected: false,
        direction: null,
        strength: 0,
        bodyRatio: 0.3,
        impulseSize: 0.001,
        candleIndex: null,
      },
    });

    const decision = DecisionEngine.evaluate(setup);

    expect(decision.state).toBe("ready");
    expect(decision.action).toBe("prepare");
    expect(decision.hasDisplacement).toBe(false);
    expect(decision.warnings).toContain(
      "Directional displacement has not yet been confirmed.",
    );
  });

  it("does not confirm a setup when displacement opposes the setup direction", () => {
    const setup = createSetup({
      direction: "buy",
      displacement: {
        detected: true,
        direction: "bearish",
        strength: 85,
        bodyRatio: 0.82,
        impulseSize: 0.004,
        candleIndex: 191,
      },
    });

    const decision = DecisionEngine.evaluate(setup);

    expect(decision.state).toBe("ready");
    expect(decision.hasDisplacement).toBe(false);
    expect(decision.warnings).toContain(
      "Directional displacement has not yet been confirmed.",
    );
  });
});

describe("OpportunityEngine higher-timeframe bias mapping", () => {
  it("derives higherTimeframeBias from contextTrend instead of mirroring setup direction", () => {
    const rangeOpp = OpportunityEngine.fromInstitutionalSetup(
      createSetup({ direction: "buy", contextTrend: "range" }),
    );
    const countertrendOpp = OpportunityEngine.fromInstitutionalSetup(
      createSetup({ direction: "buy", contextTrend: "bearish" }),
    );

    expect(rangeOpp.higherTimeframeBias).toBe("neutral");
    expect(countertrendOpp.higherTimeframeBias).toBe("bearish");
  });
});
