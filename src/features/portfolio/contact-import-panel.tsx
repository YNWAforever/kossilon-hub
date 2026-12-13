import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import type { ContactPreview, ContactSource, ImportStatus } from "./contact-import";
import { previewPortfolioContacts, applyPortfolioContacts } from "./server-fns";
import { refreshReminderViews } from "./invalidate";
import templateUrl from "./primary-contacts.xlsx?url";

const labels: Record<ImportStatus, string> = {
  ready: "可匯入",
  duplicate: "CR 重複，請合併後再試",
  unmapped: "找不到相符的公司",
  invalid: "請檢查四欄文字及電郵格式",
  existing: "已有主要聯絡人或相同電郵",
  unavailable: "公司不適用或已啟用提醒",
};
async function readFile(file: File): Promise<ContactSource> {
  if (file.size > 1048576 || !file.name.toLowerCase().endsWith(".xlsx"))
    throw new Error("Invalid file");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { workbook: btoa(text) };
}

export function ContactImportPanel({ initialPaste = "" }: { initialPaste?: string }) {
  const client = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [paste, setPaste] = useState(initialPaste);
  const [pending, setPending] = useState(false);
  const [batch, setBatch] = useState<{ source: ContactSource; review: ContactPreview }>();
  const [selected, setSelected] = useState<number[]>([]);
  const [saved, setSaved] = useState<{ companyId: string; companyName: string }[]>([]);
  const [error, setError] = useState("");
  const ready = batch?.review.items.filter((item) => item.status === "ready").length ?? 0;
  function clearReview() {
    setBatch(undefined);
    setSelected([]);
    setError("");
    setSaved([]);
  }
  function resetFile() {
    if (fileInput.current) fileInput.current.value = "";
    setFile(undefined);
  }
  async function preview() {
    if (pending) return;
    clearReview();
    setPending(true);
    try {
      const source = file ? await readFile(file) : { paste };
      const review = await previewPortfolioContacts({ data: { source } });
      setBatch({ source, review });
    } catch {
      setError("無法預覽。請核對欄名、工作表數目、檔案大小及管理員權限。");
    } finally {
      setPending(false);
    }
  }
  async function apply() {
    if (pending || !batch || !selected.length) return;
    setPending(true);
    try {
      const result = await applyPortfolioContacts({
        data: { source: batch.source, selected, token: batch.review.token, confirmed: true },
      });
      clearReview();
      if (result.length === batch.review.items.length) {
        setPaste("");
        resetFile();
      }
      setSaved(result);
    } catch {
      clearReview();
      setError("未能確認匯入結果。請核對現有聯絡人，再重新預覽。");
    } finally {
      void refreshReminderViews(client);
      setPending(false);
    }
  }
  return (
    <details open={!!initialPaste} className="min-w-0 rounded-lg border bg-card p-4 text-sm">
      <summary className="cursor-pointer font-semibold">匯入主要聯絡人</summary>
      <div className="mt-3 space-y-4" aria-busy={pending}>
        <p>只為尚未設定主要聯絡人的現有公司新增聯絡人。匯入後提醒維持暫停，不會寄出電郵。</p>
        <fieldset disabled={pending} className="min-w-0 space-y-3">
          <p className="text-muted-foreground">
            首列依次為 CR、Name、Role、Email。四欄均須為文字，最多 100 行。請保留 CR 開頭的零。{" "}
            <a
              className="inline-block font-medium text-primary underline underline-offset-4"
              href={templateUrl}
              download="Primary-contacts.xlsx"
            >
              下載 Excel 範本
            </a>
          </p>
          <label className="grid min-w-0 gap-1 font-medium">
            從 Excel 貼上四欄，連同欄名
            <Textarea
              className="w-full overflow-x-auto whitespace-pre font-mono text-sm font-normal [tab-size:12]"
              wrap="off"
              rows={4}
              value={paste}
              maxLength={100000}
              placeholder={"CR\tName\tRole\tEmail"}
              onChange={(e) => {
                clearReview();
                resetFile();
                setPaste(e.target.value);
              }}
            />
          </label>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <label className="grid min-w-0 gap-1">
              或選擇單一工作表（.xlsx，最多 1 MB）
              <input
                type="file"
                accept=".xlsx"
                className="max-w-full text-sm file:mr-2 file:cursor-pointer file:rounded-md file:border file:bg-background file:px-3 file:py-2"
                ref={fileInput}
                onChange={(e) => {
                  clearReview();
                  setFile(e.target.files?.[0]);
                  setPaste("");
                }}
              />
            </label>
            <Button disabled={!file && !paste.trim()} onClick={() => void preview()}>
              預覽聯絡人
            </Button>
          </div>
        </fieldset>
        {error && (
          <p role="alert" className="text-status-red-text">
            {error}
          </p>
        )}
        {batch && (
          <div className="space-y-3 border-t pt-3">
            <p role="status" className="font-medium">
              {ready} 行可匯入 · {batch.review.items.length - ready} 行待處理
            </p>
            {ready > 1 && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  disabled={pending}
                  checked={selected.length === ready}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked
                        ? batch.review.items
                            .filter((row) => row.status === "ready")
                            .map((row) => row.line)
                        : [],
                    )
                  }
                />
                選取所有可匯入行
              </label>
            )}
            <ul className="divide-y">
              {batch.review.items.map((row) => (
                <li
                  key={row.line}
                  className="grid gap-2 py-3 [overflow-wrap:anywhere] sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(8rem,auto)] sm:items-center"
                >
                  <div>
                    <p className="font-medium">{row.companyName ?? "未對應公司"}</p>
                    <p className="text-xs text-muted-foreground">
                      第 {row.line} 行 · CR {row.cr || "—"}
                    </p>
                  </div>
                  <div>
                    {row.name} · {row.role}
                    <p>{row.email}</p>
                  </div>
                  {row.status === "ready" ? (
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        aria-label={`選取第 ${row.line} 行 ${row.companyName}`}
                        disabled={pending}
                        checked={selected.includes(row.line)}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked
                              ? [...selected, row.line]
                              : selected.filter((line) => line !== row.line),
                          )
                        }
                      />
                      選取匯入
                    </label>
                  ) : (
                    <span className="text-status-orange-text">{labels[row.status]}</span>
                  )}
                </li>
              ))}
            </ul>
            {ready > 0 && (
              <Button
                variant="primary"
                disabled={pending || !selected.length}
                onClick={() => void apply()}
              >
                確認匯入 {selected.length} 位聯絡人
              </Button>
            )}
          </div>
        )}
        {saved.length > 0 && (
          <div role="status" className="space-y-2 border-t pt-3">
            <p className="font-medium">已新增 {saved.length} 位主要聯絡人，提醒維持暫停。</p>
            {saved.map((c) => (
              <Link
                key={c.companyId}
                to="/clients/$id"
                params={{ id: c.companyId }}
                hash="contacts"
                className="block text-primary underline underline-offset-4 [overflow-wrap:anywhere]"
              >
                {c.companyName}
              </Link>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}
