import { useLayoutEffect, useRef, useState } from "react";
import { PRODUCT_NAME } from "@/lib/brand";
import { useQuery } from "@tanstack/react-query";
import { FileChartColumn, FileSpreadsheet, FileText, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
  DialogDescription,
  DialogHeader,
} from "@/components/ui/dialog";
import type { AuthenticatedActor } from "@/features/auth/types";
import { getManagementReport, confirmReportAccess } from "../portfolio-server";
import {
  definitions,
  displayCell,
  reportKinds,
  reportCaption,
  REPORT_LIMIT,
  type Report,
  type ReportKind,
  type ReportInput,
} from "./report";
import { workbook } from "./excel";
import { reportPdf, PdfGlyphError } from "./pdf";

function Preview({ report }: { report: Report }) {
  const def = definitions[report.kind];
  return (
    <div className="min-w-0 space-y-3">
      <p className="text-xs text-muted-foreground">{reportCaption(report)}</p>
      <div className="grid grid-cols-3 gap-2">
        {report.metrics.map(({ label, value }) => (
          <div className="min-w-0 rounded-md bg-muted px-2.5 py-3 sm:px-4" key={label}>
            <div className="text-xs text-muted-foreground">{label}</div>
            <strong className="mt-1 block break-words text-base tabular-nums sm:text-xl">
              {displayCell(value, report.kind)}
            </strong>
          </div>
        ))}
      </div>
      {report.total === 0 ? (
        <p role="status" className="rounded-md border p-6 text-center text-sm">
          沒有符合條件的資料。
        </p>
      ) : (
        <div
          className="max-h-[23dvh] overflow-auto rounded-md border sm:max-h-[34dvh]"
          tabIndex={0}
          role="region"
          aria-label="報表預覽"
        >
          <table className="w-full min-w-[670px] text-left text-sm tabular-nums">
            <caption className="sr-only">{def.title}</caption>
            <thead className="sticky top-0 bg-muted">
              <tr>
                {def.columns.map((h, i) => (
                  <th
                    className="whitespace-nowrap px-3 py-2 text-xs font-medium"
                    scope="col"
                    key={h}
                    style={{ minWidth: Math.max(def.widths[i] * 6, 118) }}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {report.rows.map((values, i) => (
                <tr key={i}>
                  {values.map((v, j) => (
                    <td
                      className={
                        typeof v === "number"
                          ? "whitespace-nowrap px-3 py-2 text-right"
                          : "px-3 py-2 [overflow-wrap:anywhere]"
                      }
                      key={j}
                    >
                      {displayCell(v, report.kind)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
type Settings = { actor: AuthenticatedActor; today: string; search: string };
function ReportEditor({ actor, today, search }: Settings) {
  const [input, setInput] = useState<ReportInput>({ kind: "weekly", q: search });
  const [q, setQ] = useState(search);
  const [busy, setBusy] = useState<"excel" | "pdf" | null>(null);
  const [failure, setFailure] = useState<"unavailable" | "limit" | null>(null);
  const [saved, setSaved] = useState("");
  const [glyphError, setGlyphError] = useState(false);
  const active = useRef<AbortController | null>(null);
  const dirty = q.trim() !== input.q;
  const preview = useQuery({
    queryKey: ["manager-report", actor, today, input],
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: true,
    queryFn: ({ signal }) => getManagementReport({ data: { input, intent: "preview" }, signal }),
  });
  const access =
    preview.isSuccess && preview.data.ok && preview.fetchStatus === "idle"
      ? preview.data.access
      : null;
  useLayoutEffect(
    () => () => {
      active.current?.abort();
    },
    [input, access],
  );
  const reason =
    failure ??
    (preview.isError || preview.fetchStatus === "paused"
      ? "unavailable"
      : preview.data?.ok === false
        ? preview.data.reason
        : null);
  const report =
    !reason && !dirty && preview.isSuccess && preview.data.ok && !preview.isFetching
      ? preview.data.report
      : null;
  const change = (next: ReportInput) => {
    setGlyphError(false);
    setSaved("");
    setFailure(null);
    setInput(next);
  };
  async function download(intent: "excel" | "pdf") {
    if (!report?.total || active.current || !access) return;
    const guard = new AbortController();
    active.current = guard;
    setGlyphError(false);
    setBusy(intent);
    setSaved("");
    try {
      const response = await getManagementReport({
        data: { input, intent, access },
        signal: guard.signal,
      });
      if (guard.signal.aborted) return;
      if (!response.ok) {
        setFailure(response.reason);
        return;
      }
      const fresh = response.report;
      if (
        response.access !== access ||
        fresh.total === 0 ||
        fresh.total !== fresh.rows.length ||
        fresh.kind !== input.kind ||
        fresh.businessDate !== report.businessDate ||
        fresh.scope !== report.scope
      )
        throw Error("Report changed");
      const bytes =
        intent === "excel" ? await workbook(fresh) : await reportPdf(fresh, guard.signal);
      if (guard.signal.aborted) return;
      const authorised = await confirmReportAccess({ data: access, signal: guard.signal });
      if (guard.signal.aborted) return;
      if (!authorised) throw Error("Access changed");
      const mime =
        intent === "excel"
          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          : "application/pdf";
      const link = document.createElement("a");
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
      link.href = url;
      link.download =
        PRODUCT_NAME.replaceAll(" ", "-") +
        "-" +
        fresh.kind +
        "-" +
        (input.month ?? fresh.businessDate) +
        "." +
        (intent === "excel" ? "xlsx" : "pdf");
      try {
        link.click();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
      setSaved("已產生 " + fresh.total + " 筆資料");
    } catch (error) {
      if (!guard.signal.aborted) {
        if (error instanceof PdfGlyphError) setGlyphError(true);
        else setFailure("unavailable");
      }
    } finally {
      if (active.current === guard) {
        active.current = null;
        setBusy(null);
      }
    }
  }
  return (
    <>
      <form
        className="flex min-w-0 flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) change({ ...input, q: q.trim() });
        }}
      >
        <label className="grid min-w-0 flex-[1_1_12rem] gap-1.5 text-sm">
          報表類別
          <Select
            disabled={!!busy}
            value={input.kind}
            onChange={(e) => {
              const kind = e.target.value as ReportKind;
              change({
                kind,
                q: q.trim(),
                ...(kind === "monthly" ? { month: today.slice(0, 7) } : {}),
              });
            }}
          >
            {reportKinds.map((k) => (
              <option key={k} value={k}>
                {definitions[k].title}
              </option>
            ))}
          </Select>
        </label>
        {input.kind === "monthly" && (
          <label className="grid gap-1.5 text-sm">
            到期月份
            <Input
              type="month"
              disabled={!!busy}
              max={today.slice(0, 7)}
              value={input.month}
              onChange={(e) => {
                if (e.target.value) change({ ...input, month: e.target.value });
              }}
            />
          </label>
        )}
        <label className="grid min-w-0 flex-[2_1_12rem] gap-1.5 text-sm">
          公司名稱或 CR
          <Input
            value={q}
            maxLength={200}
            placeholder="所有可見客戶"
            disabled={!!busy}
            onChange={(e) => {
              setSaved("");
              setQ(e.target.value);
            }}
          />
        </label>
        <Button type="submit" disabled={!!busy || !dirty}>
          套用
        </Button>
      </form>
      <p className="text-sm text-muted-foreground">{definitions[input.kind].hint}</p>
      {dirty ? (
        <p role="status">請套用搜尋條件後再下載。</p>
      ) : reason ? (
        <div role="alert" className="space-y-2 rounded-md border p-4 text-sm">
          <p>
            {reason === "limit"
              ? "結果超過 " + REPORT_LIMIT + " 筆，請縮小搜尋範圍。"
              : "未能產生報表，請核對權限及連線後再試。"}
          </p>
          <Button
            type="button"
            onClick={() => {
              setFailure(null);
              void preview.refetch();
            }}
          >
            <RefreshCw aria-hidden="true" />
            重新讀取
          </Button>
        </div>
      ) : report ? (
        <Preview report={report} />
      ) : (
        <p role="status" className="py-6">
          正在讀取報表…
        </p>
      )}
      {report && glyphError && (
        <p role="alert" className="text-sm text-destructive">
          PDF 缺少所需字形，請改用 Excel。
        </p>
      )}
      <div className="sticky bottom-0 flex min-w-0 flex-wrap items-center justify-between gap-2 border-t bg-background pt-3">
        <span className="text-xs text-muted-foreground" role="status">
          {busy
            ? "正在產生檔案…"
            : saved ||
              (report?.total ? "預覽 " + report.rows.length + " 筆 · 下載時重新核對全部結果" : "")}
        </span>
        <div className="flex flex-wrap gap-2">
          <Button
            className="min-h-11"
            disabled={!report?.total || !!busy}
            onClick={() => void download("excel")}
          >
            <FileSpreadsheet aria-hidden="true" />
            下載 Excel
          </Button>
          <Button
            className="min-h-11"
            variant="primary"
            disabled={!report?.total || !!busy}
            onClick={() => void download("pdf")}
          >
            <FileText aria-hidden="true" />
            下載 PDF
          </Button>
        </div>
      </div>
    </>
  );
}

export function ManagementReports(props: Settings) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="primary">
          <FileChartColumn aria-hidden="true" />
          管理報表
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] w-[calc(100%-1.5rem)] max-w-5xl grid-cols-[minmax(0,1fr)] gap-3 overflow-y-auto p-4 sm:gap-4 sm:p-6">
        <DialogHeader className="pr-6 text-left">
          <DialogTitle>管理報表</DialogTitle>
          <DialogDescription>
            僅限內部使用。按報表類別及公司搜尋統計，不受清單分頁或其他篩選限制。
          </DialogDescription>
        </DialogHeader>
        {open && <ReportEditor {...props} />}
      </DialogContent>
    </Dialog>
  );
}
