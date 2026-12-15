import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/field";
import {
  type PilotScoreAssessment,
  type PilotScorecardWrite,
  type PilotSystemMeasures,
} from "./scorecard";
import { getPilotScorecard, savePilotScorecard } from "./scorecard-server";

const outcomeLabels: Record<PilotScoreAssessment["outcome"], string> = {
  continue: "建議繼續",
  revise: "先修訂及補齊證據",
  stop: "停止試行",
};
const statusLabels = { pass: "通過", fail: "未達標", unknown: "未知" } as const;
const outcomeTones: Record<PilotScoreAssessment["outcome"], string> = {
  continue: "text-status-green-text",
  revise: "text-status-yellow-text",
  stop: "text-status-red-text",
};

type FormState = Omit<PilotScorecardWrite, "expectedRevision">;
const emptyForm: FormState = {
  firmLabel: "",
  onboardingActualMinutes: null,
  onboardingTargetMinutes: 480,
  baselineMinutesPerFiling: null,
  actualMinutesPerFiling: null,
  targetReductionPercent: 30,
  baselineResponseHours: null,
  targetResponseHours: null,
  handoverVerified: false,
  recoveryVerified: false,
  operatorUnauthorizedSends: 0,
  willingness: "unknown",
  willingnessNote: null,
};

function numberOrNull(value: string) {
  return value.trim() === "" ? null : Number(value);
}

export function PilotScorecardPanel() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["pilot", "scorecard"],
    queryFn: () => getPilotScorecard(),
    retry: false,
  });
  const [form, setForm] = useState<FormState>(emptyForm);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const mutation = useMutation({
    mutationFn: (input: PilotScorecardWrite) => savePilotScorecard({ data: input }),
  });
  const savedScorecard = query.data?.scorecard;

  useEffect(() => {
    if (!savedScorecard) return;
    setForm({
      firmLabel: savedScorecard.firmLabel,
      onboardingActualMinutes: savedScorecard.onboardingActualMinutes,
      onboardingTargetMinutes: savedScorecard.onboardingTargetMinutes,
      baselineMinutesPerFiling: savedScorecard.baselineMinutesPerFiling,
      actualMinutesPerFiling: savedScorecard.actualMinutesPerFiling,
      targetReductionPercent: savedScorecard.targetReductionPercent,
      baselineResponseHours: savedScorecard.baselineResponseHours,
      targetResponseHours: savedScorecard.targetResponseHours,
      handoverVerified: savedScorecard.handoverVerified,
      recoveryVerified: savedScorecard.recoveryVerified,
      operatorUnauthorizedSends: savedScorecard.operatorUnauthorizedSends,
      willingness: savedScorecard.willingness,
      willingnessNote: savedScorecard.willingnessNote,
    });
  }, [savedScorecard]);

  async function save() {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const result = await mutation.mutateAsync({
        ...form,
        expectedRevision: query.data?.scorecard?.revision ?? 0,
      });
      if (!result) throw new Error("Unavailable");
      await client.invalidateQueries({ queryKey: ["pilot", "scorecard"] });
    } catch {
      setError("未能保存評分卡。請重新載入，核對數字、版本及管理員權限。");
    } finally {
      setPending(false);
    }
  }

  const savedAssessment = query.data?.assessment ?? null;
  const system: PilotSystemMeasures | null = query.data?.system ?? null;
  return (
    <section className="rounded-lg border bg-card p-4 text-sm" aria-labelledby="scorecard-heading">
      <h2 id="scorecard-heading" className="text-base font-semibold">
        試行評分卡
      </h2>
      <p className="mt-1 text-muted-foreground">
        系統只讀取安全及回覆數據；人手時間、交接、復原及商業意願由管理員按證據記錄。此頁不會啟動試行、發送訊息或部署。
      </p>
      {query.isPending ? <p className="mt-3 text-muted-foreground">正在讀取評分卡…</p> : null}
      {query.isError || query.data === null ? (
        <p role="alert" className="mt-3 text-status-red-text">
          未能讀取試行評分卡。請核對管理員權限及資料庫遷移。
        </p>
      ) : null}
      {system ? (
        <div className="mt-3 grid grid-cols-2 gap-3 rounded-md border p-3 md:grid-cols-5">
          <p>逾期申報：{system.missedDeadlines}</p>
          <p>啟用提醒公司：{system.activeCompanyReminders}</p>
          <p>未完成訊息：{system.unfinishedMessages}</p>
          <p>已提交回覆：{system.completedResponses}</p>
          <p>
            平均回覆時間：
            {system.averageResponseHours === null ? "未有" : system.averageResponseHours.toFixed(1)}
          </p>
        </div>
      ) : null}
      {savedAssessment ? (
        <div className="mt-4 space-y-2">
          <h3 className="font-semibold">已保存的評估</h3>
          <p className={`font-medium ${outcomeTones[savedAssessment.outcome]}`}>
            {outcomeLabels[savedAssessment.outcome]} · {savedAssessment.summary}
          </p>
          <ul className="grid gap-1">
            {savedAssessment.checks.map((item) => (
              <li key={item.id}>
                {item.label}：<strong>{statusLabels[item.status]}</strong> · {item.summary}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {query.data ? (
        <fieldset disabled={pending} className="mt-4 grid gap-3 md:grid-cols-2">
          <legend className="mb-2 font-semibold">評分資料</legend>
          <label className="grid gap-1 md:col-span-2">
            設計夥伴名稱
            <Input
              value={form.firmLabel}
              maxLength={120}
              onChange={(event) => setForm({ ...form, firmLabel: event.target.value })}
            />
          </label>
          <label className="grid gap-1">
            實際上線分鐘
            <Input
              type="number"
              min={1}
              value={form.onboardingActualMinutes ?? ""}
              onChange={(event) =>
                setForm({ ...form, onboardingActualMinutes: numberOrNull(event.target.value) })
              }
            />
          </label>
          <label className="grid gap-1">
            上線目標分鐘
            <Input
              type="number"
              min={1}
              value={form.onboardingTargetMinutes}
              onChange={(event) =>
                setForm({ ...form, onboardingTargetMinutes: Number(event.target.value) })
              }
            />
          </label>
          <label className="grid gap-1">
            基準每宗申報分鐘
            <Input
              type="number"
              min={0.01}
              step="0.01"
              value={form.baselineMinutesPerFiling ?? ""}
              onChange={(event) =>
                setForm({ ...form, baselineMinutesPerFiling: numberOrNull(event.target.value) })
              }
            />
          </label>
          <label className="grid gap-1">
            實際每宗申報分鐘
            <Input
              type="number"
              min={0.01}
              step="0.01"
              value={form.actualMinutesPerFiling ?? ""}
              onChange={(event) =>
                setForm({ ...form, actualMinutesPerFiling: numberOrNull(event.target.value) })
              }
            />
          </label>
          <label className="grid gap-1">
            人手時間目標減幅（%）
            <Input
              type="number"
              min={0}
              max={100}
              value={form.targetReductionPercent}
              onChange={(event) =>
                setForm({ ...form, targetReductionPercent: Number(event.target.value) })
              }
            />
          </label>
          <label className="grid gap-1">
            基準回覆小時
            <Input
              type="number"
              min={0.01}
              step="0.01"
              value={form.baselineResponseHours ?? ""}
              onChange={(event) =>
                setForm({ ...form, baselineResponseHours: numberOrNull(event.target.value) })
              }
            />
          </label>
          <label className="grid gap-1">
            回覆時間目標小時
            <Input
              type="number"
              min={0.01}
              step="0.01"
              value={form.targetResponseHours ?? ""}
              onChange={(event) =>
                setForm({ ...form, targetResponseHours: numberOrNull(event.target.value) })
              }
            />
          </label>
          <label className="grid gap-1">
            未授權發送（操作者報告）
            <Input
              type="number"
              min={0}
              value={form.operatorUnauthorizedSends}
              onChange={(event) =>
                setForm({ ...form, operatorUnauthorizedSends: Number(event.target.value) })
              }
            />
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="size-4"
              checked={form.handoverVerified}
              onChange={(event) => setForm({ ...form, handoverVerified: event.target.checked })}
            />
            第二員工交接已核實
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="size-4"
              checked={form.recoveryVerified}
              onChange={(event) => setForm({ ...form, recoveryVerified: event.target.checked })}
            />
            備份及隔離還原已核實
          </label>
          <label className="grid gap-1">
            商業意願
            <Select
              value={form.willingness}
              onChange={(event) =>
                setForm({
                  ...form,
                  willingness: event.target.value as FormState["willingness"],
                  willingnessNote:
                    event.target.value === "unknown" ? null : (form.willingnessNote ?? ""),
                })
              }
            >
              <option value="unknown">尚未決定</option>
              <option value="positive">願意付費／續用</option>
              <option value="negative">不願意付費／續用</option>
            </Select>
          </label>
          <label className="grid gap-1 md:col-span-2">
            商業意願來源或補充
            <Textarea
              rows={3}
              maxLength={500}
              disabled={form.willingness === "unknown"}
              value={form.willingnessNote ?? ""}
              onChange={(event) =>
                setForm({ ...form, willingnessNote: event.target.value || null })
              }
            />
          </label>
          <div className="flex flex-wrap items-center gap-3 md:col-span-2">
            <Button disabled={pending || !form.firmLabel.trim()} onClick={() => void save()}>
              保存試行評分卡
            </Button>
            {error ? (
              <p role="alert" className="text-status-red-text">
                {error}
              </p>
            ) : null}
          </div>
        </fieldset>
      ) : null}
    </section>
  );
}
