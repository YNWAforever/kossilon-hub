import { describe, expect, it } from "vitest";
import {
  assessPilotScorecard,
  calculateImprovementPercent,
  pilotScorecardWriteSchema,
  type PilotScorecardMetrics,
  type PilotSystemMeasures,
} from "./scorecard";

const metrics: PilotScorecardMetrics = {
  firmLabel: "Paper Lantern",
  onboardingActualMinutes: 300,
  onboardingTargetMinutes: 480,
  baselineMinutesPerFiling: 20,
  actualMinutesPerFiling: 12,
  targetReductionPercent: 30,
  baselineResponseHours: 48,
  targetResponseHours: 24,
  handoverVerified: true,
  recoveryVerified: true,
  operatorUnauthorizedSends: 0,
  willingness: "positive",
  willingnessNote: "Principal confirmed willingness to continue.",
  revision: 1,
};
const system: PilotSystemMeasures = {
  missedDeadlines: 0,
  activeCompanyReminders: 0,
  unfinishedMessages: 0,
  completedResponses: 2,
  averageResponseHours: 18,
};

describe("pilot scorecard evaluation", () => {
  it("continues only when every performance, safety and willingness gate passes", () => {
    const result = assessPilotScorecard(metrics, system);
    expect(result.outcome).toBe("continue");
    expect(result.blockers).toEqual([]);
    expect(result.checks).toHaveLength(10);
    expect(result.checks.every((check) => check.status === "pass")).toBe(true);
  });

  it("recommends revise for missing evidence or missed performance targets", () => {
    const missing = assessPilotScorecard(
      {
        ...metrics,
        onboardingActualMinutes: null,
        actualMinutesPerFiling: null,
        handoverVerified: false,
        recoveryVerified: false,
        willingness: "unknown",
        willingnessNote: null,
      },
      { ...system, completedResponses: 0, averageResponseHours: null },
    );
    expect(missing.outcome).toBe("revise");
    expect(missing.blockers.map((item) => item.id)).toEqual(
      expect.arrayContaining([
        "onboarding",
        "staff-effort",
        "client-response",
        "handover",
        "recovery",
        "willingness",
      ]),
    );
    const missed = assessPilotScorecard(
      {
        ...metrics,
        onboardingActualMinutes: 600,
        actualMinutesPerFiling: 16,
        willingness: "unknown",
        willingnessNote: null,
      },
      system,
    );
    expect(missed.outcome).toBe("revise");
    expect(missed.checks.find((item) => item.id === "onboarding")?.status).toBe("fail");
    expect(missed.checks.find((item) => item.id === "staff-effort")?.status).toBe("fail");
  });

  it("stops for a safety failure or a negative buying decision even when productivity is strong", () => {
    for (const adverse of [
      { system: { ...system, missedDeadlines: 1 } },
      { system: { ...system, activeCompanyReminders: 1 } },
      { system: { ...system, unfinishedMessages: 1 } },
      { metrics: { ...metrics, operatorUnauthorizedSends: 1 } },
    ]) {
      const result = assessPilotScorecard(adverse.metrics ?? metrics, adverse.system ?? system);
      expect(result.outcome).toBe("stop");
      expect(result.blockers.some((item) => item.status === "fail")).toBe(true);
    }
    expect(
      assessPilotScorecard(
        {
          ...metrics,
          willingness: "negative",
          willingnessNote: "Principal declined a paid continuation.",
        },
        system,
      ).outcome,
    ).toBe("stop");
  });

  it("does not calculate a response average without completed responses", () => {
    const result = assessPilotScorecard(metrics, {
      ...system,
      completedResponses: 0,
      averageResponseHours: null,
    });
    expect(result.checks.find((item) => item.id === "client-response")?.status).toBe("unknown");
    expect(result.outcome).toBe("revise");
  });

  it("calculates staff-time improvement without hiding a zero baseline", () => {
    expect(calculateImprovementPercent(20, 12)).toBe(40);
    expect(calculateImprovementPercent(20, 25)).toBe(-25);
    expect(calculateImprovementPercent(0, 5)).toBeNull();
  });
});

describe("pilot scorecard input", () => {
  const valid = {
    firmLabel: "Paper Lantern",
    onboardingActualMinutes: null,
    onboardingTargetMinutes: 480,
    baselineMinutesPerFiling: 20,
    actualMinutesPerFiling: null,
    targetReductionPercent: 30,
    baselineResponseHours: 48,
    targetResponseHours: 24,
    handoverVerified: false,
    recoveryVerified: false,
    operatorUnauthorizedSends: 0,
    willingness: "unknown",
    willingnessNote: null,
    expectedRevision: 0,
  };
  it("accepts a cautious initial scorecard and strips no arbitrary authority fields", () => {
    expect(pilotScorecardWriteSchema.parse(valid)).toEqual(valid);
    expect(pilotScorecardWriteSchema.safeParse({ ...valid, actor: "Admin" }).success).toBe(false);
  });
  it("rejects invalid numeric ranges, inconsistent response targets and unsupported willingness claims", () => {
    for (const value of [
      { ...valid, onboardingTargetMinutes: 0 },
      { ...valid, baselineMinutesPerFiling: 0 },
      { ...valid, targetReductionPercent: 101 },
      { ...valid, operatorUnauthorizedSends: -1 },
      { ...valid, baselineResponseHours: 24, targetResponseHours: 24 },
      { ...valid, willingness: "positive", willingnessNote: null },
      { ...valid, willingness: "negative", willingnessNote: "x" },
      { ...valid, willingness: "unknown", willingnessNote: "should be empty" },
      { ...valid, expectedRevision: -1 },
    ]) {
      expect(pilotScorecardWriteSchema.safeParse(value).success).toBe(false);
    }
  });
});
