import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import type {
  GuidedMigrationPreview,
  GuidedMigrationSource,
  GuidedMigrationStatus,
} from "./migration";
import { GUIDED_MIGRATION_HEADERS } from "./migration";
import { applyGuidedMigration, previewGuidedMigration } from "./migration-server";

const statusLabel: Record<GuidedMigrationStatus, string> = {
  ready: "可匯入",
  duplicate: "檔案內重複",
  existing: "公司已存在",
  invalid: "資料無效",
  "owner-missing": "找不到在職負責人",
  "owner-ambiguous": "負責人不明確",
};
const statusTone: Record<GuidedMigrationStatus, string> = {
  ready: "text-status-green-text",
  duplicate: "text-status-red-text",
  existing: "text-muted-foreground",
  invalid: "text-status-red-text",
  "owner-missing": "text-status-yellow-text",
  "owner-ambiguous": "text-status-red-text",
};

const issueLabel: Record<string, string> = {
  "unsafe-cell": "欄數不符，或儲存格不是文字",
  "invalid-identifier": "CR 或 BR 號碼不正確",
  "invalid-text": "公司名稱、地址、秘書或負責人電郵缺漏或格式不符",
  "invalid-date": "日期無效，或成立日期遲於基準日",
  "invalid-filing": "申報三欄不完整，或不符基準日及 42 日到期規則",
  "duplicate-cr": "CR 號碼重複",
  "duplicate-br": "BR 號碼重複",
};
const describeIssues = (issues: string[]) =>
  issues
    .map((issue) => issueLabel[issue])
    .filter(Boolean)
    .join("；");

function missingPastedHeaders(paste: string): string[] {
  const present = new Set(
    (
      paste
        .replace(/^\uFEFF/, "")
        .split(/\r\n?|\n/)
        .find((line) => line.trim()) ?? ""
    )
      .split("\t")
      .map((name) => name.trim().toLowerCase()),
  );
  return GUIDED_MIGRATION_HEADERS.filter((name) => !present.has(name.toLowerCase()));
}

async function sourceFromFile(file: File): Promise<GuidedMigrationSource> {
  if (file.size > 1_048_576 || !file.name.toLowerCase().endsWith(".xlsx"))
    throw new Error("Invalid workbook");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return { workbook: btoa(binary) };
}

export function GuidedMigrationPanel({ initialPaste = "" }: { initialPaste?: string }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const [file, setFile] = useState<File>();
  const [paste, setPaste] = useState(initialPaste);
  const [pending, setPending] = useState(false);
  const [batch, setBatch] = useState<{
    source: GuidedMigrationSource;
    review: GuidedMigrationPreview;
  }>();
  const [selected, setSelected] = useState<number[]>([]);
  const [saved, setSaved] = useState<{ companiesCreated: number; filingsCreated: number }>();
  const [error, setError] = useState("");
  function clearReview() {
    setBatch(undefined);
    setSelected([]);
    setError("");
    setSaved(undefined);
  }
  function resetFile() {
    if (fileInput.current) fileInput.current.value = "";
    setFile(undefined);
  }
  async function preview() {
    if (busy.current) return;
    clearReview();
    const missing = file ? [] : missingPastedHeaders(paste);
    if (missing.length > 0) {
      setError(`未能預覽。首列缺少欄名：${missing.join("、")}。`);
      return;
    }
    busy.current = true;
    setPending(true);
    try {
      const source = file ? await sourceFromFile(file) : { paste };
      const review = await previewGuidedMigration({ data: { source } });
      if (!review) throw new Error("Unavailable");
      setBatch({ source, review });
      setSelected(review.items.filter((item) => item.status === "ready").map((item) => item.line));
    } catch {
      setError("未能預覽。請核對欄名、文字格式、檔案大小及管理員權限。");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  async function apply() {
    if (busy.current || !batch || selected.length === 0) return;
    busy.current = true;
    setPending(true);
    try {
      const result = await applyGuidedMigration({
        data: {
          source: batch.source,
          selected: [...selected].sort((a, b) => a - b),
          token: batch.review.token,
          confirmed: true,
        },
      });
      if (!result) throw new Error("Unavailable");
      setBatch(undefined);
      setSelected([]);
      setPaste("");
      resetFile();
      setSaved(result);
    } catch {
      clearReview();
      setError("未能確認匯入結果。沒有部分寫入；請重新核對公司及負責人後再預覽。");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  const ready = batch?.review.items.filter((item) => item.status === "ready").length ?? 0;
  return (
    <details className="min-w-0 rounded-lg border bg-card p-4 text-sm">
      <summary className="cursor-pointer font-semibold">引導公司匯入</summary>
      <div className="mt-3 space-y-4" aria-busy={pending}>
        <p>
          只新增公司和可選的首宗周年申報，不更新現有公司或聯絡人。匯入後公司自動提醒維持暫停，不會建立聯絡人或寄出電郵。
        </p>
        <p className="text-muted-foreground">
          使用單一工作表，首列為 {GUIDED_MIGRATION_HEADERS.join("、")}。最多 500
          間公司，所有欄位須為文字，日期用 YYYY-MM-DD；申報三欄可留空，否則須符合基準日及 42
          日到期規則。
        </p>
        <fieldset disabled={pending} className="min-w-0 space-y-3">
          <label className="grid min-w-0 gap-1 font-medium">
            從工作表貼上，連同欄名（Tab 分隔）
            <Textarea
              className="w-full overflow-x-auto whitespace-pre font-mono text-sm font-normal"
              wrap="off"
              rows={4}
              maxLength={250_000}
              value={paste}
              placeholder={GUIDED_MIGRATION_HEADERS.join("\t")}
              onChange={(event) => {
                clearReview();
                resetFile();
                setPaste(event.target.value);
              }}
            />
          </label>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <label className="grid min-w-0 gap-1">
              或選擇單一 .xlsx 工作表（最多 1 MB）
              <input
                type="file"
                accept=".xlsx"
                className="max-w-full text-sm"
                ref={fileInput}
                onChange={(event) => {
                  clearReview();
                  setFile(event.target.files?.[0]);
                  setPaste("");
                }}
              />
            </label>
            <Button disabled={!file && !paste.trim()} onClick={() => void preview()}>
              預覽公司匯入
            </Button>
          </div>
        </fieldset>
        {error ? (
          <p role="alert" className="text-status-red-text">
            {error}
          </p>
        ) : null}
        {saved ? (
          <p role="status">
            已匯入 {saved.companiesCreated} 間公司及 {saved.filingsCreated}{" "}
            宗周年申報；提醒維持暫停。
          </p>
        ) : null}
        {batch ? (
          <div className="space-y-3 border-t pt-3">
            <div className="flex flex-wrap items-center gap-3">
              <p role="status" className="font-medium">
                {ready} 行可匯入 · {batch.review.items.length - ready} 行待處理
              </p>
              {ready > 1 ? (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={selected.length === ready}
                    disabled={pending}
                    onChange={(event) =>
                      setSelected(
                        event.target.checked
                          ? batch.review.items
                              .filter((item) => item.status === "ready")
                              .map((item) => item.line)
                          : [],
                      )
                    }
                  />
                  全選可匯入項目
                </label>
              ) : null}
              <Button disabled={pending || selected.length === 0} onClick={() => void apply()}>
                確認匯入所選公司
              </Button>
            </div>
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b">
                    <th className="p-2">選取</th>
                    <th className="p-2">行</th>
                    <th className="p-2">公司</th>
                    <th className="p-2">CR / BR</th>
                    <th className="p-2">負責人</th>
                    <th className="p-2">狀態</th>
                  </tr>
                </thead>
                <tbody>
                  {batch.review.items.map((item) => (
                    <tr key={item.line} className="border-t">
                      <td className="p-2">
                        <input
                          type="checkbox"
                          aria-label={`選取第 ${item.line} 行`}
                          disabled={pending || item.status !== "ready"}
                          checked={selected.includes(item.line)}
                          onChange={(event) =>
                            setSelected((current) =>
                              event.target.checked
                                ? [...current, item.line]
                                : current.filter((line) => line !== item.line),
                            )
                          }
                        />
                      </td>
                      <td className="p-2 tabular-nums">{item.line}</td>
                      <td className="p-2">{item.companyName}</td>
                      <td className="p-2">
                        {item.cr} / {item.br}
                      </td>
                      <td className="p-2">{item.ownerEmail}</td>
                      <td className={`p-2 ${statusTone[item.status]}`}>
                        {statusLabel[item.status]}
                        {describeIssues(item.issues) ? (
                          <span className="block text-xs text-muted-foreground">
                            {describeIssues(item.issues)}
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-muted-foreground">
              確認前可取消個別行。此交易要麼全部成功，要麼不建立任何公司或申報。
            </p>
          </div>
        ) : null}
      </div>
    </details>
  );
}
