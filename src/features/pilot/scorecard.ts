import { z } from "zod";

export type PilotScorecardMetrics = {
  firmLabel: string;
  onboardingActualMinutes: number | null;
  onboardingTargetMinutes: number;
  baselineMinutesPerFiling: number | null;
  actualMinutesPerFiling: number | null;
  targetReductionPercent: number;
  baselineResponseHours: number | null;
  targetResponseHours: number | null;
  handoverVerified: boolean;
  recoveryVerified: boolean;
  operatorUnauthorizedSends: number;
  willingness: "unknown" | "positive" | "negative";
  willingnessNote: string | null;
  revision: number;
};

export type PilotSystemMeasures = {
  missedDeadlines: number;
  activeCompanyReminders: number;
  unfinishedMessages: number;
  completedResponses: number;
  averageResponseHours: number | null;
};

export type PilotScoreStatus = "pass" | "fail" | "unknown";
export type PilotScoreCheck = {
  id:
    | "onboarding"
    | "staff-effort"
    | "client-response"
    | "handover"
    | "recovery"
    | "deadlines"
    | "reminders"
    | "outbox"
    | "unauthorized-sends"
    | "willingness";
  label: string;
  status: PilotScoreStatus;
  summary: string;
};
export type PilotScoreAssessment = {
  outcome: "continue" | "revise" | "stop";
  summary: string;
  checks: PilotScoreCheck[];
  blockers: PilotScoreCheck[];
};

const optionalPositive = z.number().positive().max(1_000_000).nullable();
const count = z.int().nonnegative().max(1_000_000);
export const pilotScorecardWriteSchema = z
  .strictObject({
    firmLabel: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine((value) => !/^[=+@-]/.test(value) && !/[\p{Cc}\p{Cf}]/u.test(value)),
    onboardingActualMinutes: z.int().positive().max(1_000_000).nullable(),
    onboardingTargetMinutes: z.int().positive().max(1_000_000),
    baselineMinutesPerFiling: optionalPositive,
    actualMinutesPerFiling: optionalPositive,
    targetReductionPercent: z.int().min(0).max(100),
    baselineResponseHours: optionalPositive,
    targetResponseHours: optionalPositive,
    handoverVerified: z.boolean(),
    recoveryVerified: z.boolean(),
    operatorUnauthorizedSends: count,
    willingness: z.enum(["unknown", "positive", "negative"]),
    willingnessNote: z.string().trim().max(500).nullable(),
    expectedRevision: z.int().nonnegative(),
  })
  .strict()
  .superRefine((value, context) => {
    const note = value.willingnessNote?.trim() ?? "";
    if (value.willingness === "unknown" && note) {
      context.addIssue({
        code: "custom",
        path: ["willingnessNote"],
        message: "Unknown willingness must not include a decision note.",
      });
    }
    if (value.willingness !== "unknown" && note.length < 2) {
      context.addIssue({
        code: "custom",
        path: ["willingnessNote"],
        message: "Record the source of the buying decision.",
      });
    }
    if (
      value.baselineResponseHours !== null &&
      value.targetResponseHours !== null &&
      value.targetResponseHours >= value.baselineResponseHours
    ) {
      context.addIssue({
        code: "custom",
        path: ["targetResponseHours"],
        message: "The response target must improve on the baseline.",
      });
    }
  });
export type PilotScorecardWrite = z.infer<typeof pilotScorecardWriteSchema>;

export function calculateImprovementPercent(baseline: number, actual: number) {
  if (!Number.isFinite(baseline) || !Number.isFinite(actual) || baseline <= 0) return null;
  return ((baseline - actual) / baseline) * 100;
}

function check(
  id: PilotScoreCheck["id"],
  label: string,
  status: PilotScoreStatus,
  summary: string,
): PilotScoreCheck {
  return { id, label, status, summary };
}

export function assessPilotScorecard(
  metrics: PilotScorecardMetrics,
  system: PilotSystemMeasures,
): PilotScoreAssessment {
  const checks: PilotScoreCheck[] = [];
  checks.push(
    metrics.onboardingActualMinutes === null
      ? check("onboarding", "上線時間", "unknown", "尚未記錄實際上線需時。")
      : metrics.onboardingActualMinutes <= metrics.onboardingTargetMinutes
        ? check("onboarding", "上線時間", "pass", "實際上線時間符合預設目標。")
        : check("onboarding", "上線時間", "fail", "實際上線時間超出預設目標。"),
  );
  const improvement =
    metrics.baselineMinutesPerFiling === null || metrics.actualMinutesPerFiling === null
      ? null
      : calculateImprovementPercent(
          metrics.baselineMinutesPerFiling,
          metrics.actualMinutesPerFiling,
        );
  checks.push(
    improvement === null
      ? check("staff-effort", "每宗申報人手時間", "unknown", "尚未齊備基準及實際人手時間。")
      : improvement >= metrics.targetReductionPercent
        ? check(
            "staff-effort",
            "每宗申報人手時間",
            "pass",
            `人手時間改善 ${improvement.toFixed(1)}%。`,
          )
        : check(
            "staff-effort",
            "每宗申報人手時間",
            "fail",
            `人手時間改善 ${improvement.toFixed(1)}%，未達目標。`,
          ),
  );
  checks.push(
    metrics.baselineResponseHours === null ||
      metrics.targetResponseHours === null ||
      system.completedResponses < 1 ||
      system.averageResponseHours === null
      ? check("client-response", "客戶回覆時間", "unknown", "尚無足夠的已提交客戶回覆證據。")
      : system.averageResponseHours <= metrics.targetResponseHours
        ? check(
            "client-response",
            "客戶回覆時間",
            "pass",
            `${system.completedResponses} 宗回覆平均 ${system.averageResponseHours.toFixed(1)} 小時。`,
          )
        : check(
            "client-response",
            "客戶回覆時間",
            "fail",
            `客戶回覆平均 ${system.averageResponseHours.toFixed(1)} 小時，超出目標。`,
          ),
  );
  checks.push(
    metrics.handoverVerified
      ? check("handover", "交接理解", "pass", "第二員工交接已核實。")
      : check("handover", "交接理解", "unknown", "尚未核實第二員工能接手。"),
  );
  checks.push(
    metrics.recoveryVerified
      ? check("recovery", "復原證據", "pass", "備份及隔離還原證據已核實。")
      : check("recovery", "復原證據", "unknown", "尚未核實備份及隔離還原。"),
  );
  checks.push(
    system.missedDeadlines === 0
      ? check("deadlines", "內部期限", "pass", "沒有逾期未完成申報。")
      : check("deadlines", "內部期限", "fail", `有 ${system.missedDeadlines} 宗申報逾期未完成。`),
  );
  checks.push(
    system.activeCompanyReminders === 0
      ? check("reminders", "公司提醒", "pass", "沒有任何公司啟用提醒。")
      : check(
          "reminders",
          "公司提醒",
          "fail",
          `仍有 ${system.activeCompanyReminders} 間公司啟用提醒。`,
        ),
  );
  checks.push(
    system.unfinishedMessages === 0
      ? check("outbox", "訊息隊列", "pass", "沒有未完成訊息。")
      : check("outbox", "訊息隊列", "fail", `有 ${system.unfinishedMessages} 則未完成訊息。`),
  );
  checks.push(
    metrics.operatorUnauthorizedSends === 0
      ? check("unauthorized-sends", "未授權發送", "pass", "操作者未報告未授權發送。")
      : check(
          "unauthorized-sends",
          "未授權發送",
          "fail",
          `操作者報告 ${metrics.operatorUnauthorizedSends} 次未授權發送。`,
        ),
  );
  checks.push(
    metrics.willingness === "positive"
      ? check("willingness", "付費及續用意願", "pass", "已記錄正面商業決定及來源。")
      : metrics.willingness === "negative"
        ? check("willingness", "付費及續用意願", "fail", "已記錄負面商業決定及來源。")
        : check("willingness", "付費及續用意願", "unknown", "尚未取得付費及續用決定。"),
  );
  const hardStop = new Set<PilotScoreCheck["id"]>([
    "deadlines",
    "reminders",
    "outbox",
    "unauthorized-sends",
    "willingness",
  ]);
  const stop = checks.some((item) => item.status === "fail" && hardStop.has(item.id));
  const blockers = checks.filter((item) => item.status !== "pass");
  const outcome: PilotScoreAssessment["outcome"] = stop
    ? "stop"
    : blockers.length === 0
      ? "continue"
      : "revise";
  return {
    outcome,
    summary:
      outcome === "stop"
        ? "出現安全或商業停止條件，不應繼續此試行。"
        : outcome === "continue"
          ? "所有衡量及安全閘門通過，可建議繼續。"
          : "尚有未達標或未知項目，先修訂並補齊證據。",
    checks,
    blockers,
  };
}
