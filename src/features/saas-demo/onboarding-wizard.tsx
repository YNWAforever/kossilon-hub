import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/field";
import {
  canFinishSetup,
  columns,
  previewImport,
  type ImportStatus,
  type Mapping,
  type Sample,
  type Scenario,
} from "./scenario";

const steps = ["事務所資料", "團隊與權限", "客戶組合匯入", "流程設定", "就緒檢查"];
const labels = { cr: "登記編號欄", name: "公司名稱欄", due: "申報到期日欄" } as const;
const statusLabels: Record<ImportStatus, string> = {
  ready: "可預覽",
  existing: "已存在的公司",
  duplicate: "樣本內重複",
  invalid: "資料無效",
};
const problemLabels = {
  badRegistration: "登記編號無效",
  missingName: "欠缺公司名稱",
  badDate: "申報到期日無效",
};
const startingMapping: Mapping = { cr: "registration", name: "name", due: "deadline" };

export function OnboardingWizard({ demo }: { demo: Scenario }) {
  const [step, setStep] = useState(0);
  const [profile, setProfile] = useState(false);
  const [team, setTeam] = useState(false);
  const [workflow, setWorkflow] = useState(false);
  const [finished, setFinished] = useState(false);
  const [sample, setSample] = useState<Sample>("issues");
  const [mapping, setMapping] = useState<Mapping>(startingMapping);
  const preview = previewImport(demo, sample, mapping);
  const importReady = canFinishSetup(true, true, preview);
  const ready = workflow && canFinishSetup(profile, team, preview);
  const confirmed = [profile, team, importReady, workflow, finished];
  const readyRows = preview.rows.filter((row) => row.status === "ready").length;

  return (
    <section
      className="grid gap-5 rounded-xl border bg-card p-4 sm:p-6"
      aria-labelledby="setup-title"
    >
      <div>
        <h2 id="setup-title" className="text-xl font-semibold">
          新事務所設定演練
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          使用內置樣本。請勿輸入或上載真實客戶資料。
        </p>
      </div>
      <ol className="flex flex-wrap gap-2 text-sm" aria-label="設定進度">
        {steps.map((name, index) => (
          <li
            key={name}
            aria-current={index === step ? "step" : undefined}
            className={
              index === step
                ? "rounded-md bg-primary px-3 py-2 text-primary-foreground"
                : "rounded-md bg-muted px-3 py-2"
            }
          >
            {index + 1}. {name}
            {confirmed[index] && <span aria-label="已確認"> ✓</span>}
          </li>
        ))}
      </ol>
      <div className="grid gap-3" aria-labelledby="setup-step">
        <h3 id="setup-step" className="font-semibold" aria-live="polite">
          {steps[step]}
        </h3>
        {step === 0 && (
          <>
            <p>示例公司秘書事務所 · 香港 · 港元 · 香港時間</p>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={profile}
                onChange={(event) => setProfile(event.target.checked)}
              />
              確認示例事務所資料
            </label>
          </>
        )}
        {step === 1 && (
          <>
            <ul className="grid gap-1 text-sm">
              <li>職員 · 處理本人獲分派的工作</li>
              <li>經理 · 查看 A 組工作及分派內部跟進</li>
              <li>管理員 · 查看全所工作及管理報表</li>
            </ul>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={team}
                onChange={(event) => setTeam(event.target.checked)}
              />
              確認示例團隊與角色
            </label>
          </>
        )}
        {step === 2 && (
          <>
            <label className="grid max-w-sm gap-1">
              匯入樣本
              <Select value={sample} onChange={(event) => setSample(event.target.value as Sample)}>
                <option value="issues">含有問題的樣本</option>
                <option value="corrected">已修正的樣本</option>
              </Select>
            </label>
            <div className="grid gap-2 sm:grid-cols-3">
              {(Object.keys(labels) as (keyof Mapping)[]).map((field) => (
                <label className="grid min-w-0 gap-1 text-sm" key={field}>
                  {labels[field]}
                  <Select
                    value={mapping[field]}
                    onChange={(event) =>
                      setMapping({
                        ...mapping,
                        [field]: event.target.value as Mapping[typeof field],
                      })
                    }
                  >
                    <option value="">選擇樣本欄</option>
                    {Object.entries(columns).map(([id, label]) => (
                      <option value={id} key={id}>
                        {label}
                      </option>
                    ))}
                  </Select>
                </label>
              ))}
            </div>
            {!preview.mappingValid ? (
              <p role="alert">請為每個欄位選擇不同的樣本欄。</p>
            ) : (
              <>
                <p role="status">
                  {readyRows} 筆可預覽 · {preview.rows.length - readyRows} 筆需處理
                </p>
                <div
                  className="overflow-x-auto rounded-md border"
                  tabIndex={0}
                  role="region"
                  aria-label="匯入預覽"
                >
                  <table className="w-full min-w-[28rem] text-left text-sm">
                    <thead className="bg-muted">
                      <tr>
                        {["列", "登記編號", "公司", "到期日", "結果"].map((label) => (
                          <th key={label} scope="col" className="p-2">
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {preview.rows.map((row) => (
                        <tr key={row.line}>
                          {[
                            row.line,
                            row.cr,
                            row.name || "—",
                            row.due,
                            row.problem ? problemLabels[row.problem] : statusLabels[row.status],
                          ].map((value, index) => (
                            <td key={index} className="p-2">
                              {value}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
        {step === 3 && (
          <>
            <ul className="grid gap-1 text-sm">
              <li>所有提醒已暫停</li>
              <li>電郵及 WhatsApp 不會發送</li>
              <li>文件上載停用。正式環境須待掃描配置獲批。</li>
            </ul>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={workflow}
                onChange={(event) => setWorkflow(event.target.checked)}
              />
              確認流程維持暫停
            </label>
          </>
        )}
        {step === 4 && (
          <>
            <ul className="grid gap-1 text-sm">
              {steps.slice(0, 4).map((name, index) => (
                <li key={name}>
                  {name} · {confirmed[index] ? "通過" : "未完成"}
                </li>
              ))}
            </ul>
            {finished && (
              <p role="status" className="rounded-md bg-muted p-3 font-medium">
                示例設定完成。未建立事務所或匯入任何資料。
              </p>
            )}
          </>
        )}
      </div>
      <div className="flex flex-wrap justify-between gap-2 border-t pt-4">
        <Button
          disabled={step === 0}
          onClick={() => {
            setFinished(false);
            setStep(step - 1);
          }}
        >
          上一步
        </Button>
        {step < 4 ? (
          <Button variant="primary" disabled={!confirmed[step]} onClick={() => setStep(step + 1)}>
            下一步
          </Button>
        ) : (
          <Button variant="primary" disabled={!ready || finished} onClick={() => setFinished(true)}>
            完成演練
          </Button>
        )}
      </div>
    </section>
  );
}
