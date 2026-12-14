import { z } from "zod";
import type { AuthenticatedActor } from "@/features/auth/types";
import { hongKongBusinessDate } from "@/lib/hong-kong-time";

export const reportKinds = [
  "weekly",
  "monthly",
  "workload",
  "renewals",
  "exceptions",
  "payments",
] as const;
export type ReportKind = (typeof reportKinds)[number];
export const REPORT_LIMIT = 1000;
export const PREVIEW_SIZE = 8;
export const reportInput = z
  .strictObject({
    kind: z.enum(reportKinds),
    q: z
      .string()
      .trim()
      .max(200)
      .regex(/^[^\p{Cc}]*$/u)
      .default(""),
    month: z
      .string()
      .regex(/^(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])$/)
      .optional(),
  })
  .refine((x) => x.kind === "monthly" || x.month === undefined);
export type ReportInput = z.infer<typeof reportInput>;
export const accessKey = z.string().regex(/^[a-f0-9]{64}$/);
export const reportRequest = z.union([
  z.strictObject({ input: reportInput, intent: z.literal("preview") }),
  z.strictObject({ input: reportInput, intent: z.enum(["excel", "pdf"]), access: accessKey }),
]);
export type ReportRequest = z.infer<typeof reportRequest>;
export type Intent = z.infer<typeof reportRequest>["intent"];
export function reportScope(actor: AuthenticatedActor) {
  if (!actor.active || !actor.userId || !actor.authUserId) throw Error("Forbidden");
  if (actor.role === "Admin") return "全公司";
  if (actor.role === "Manager" && actor.teamId) return "我的團隊";
  throw Error("Forbidden");
}
export const definitions = {
  weekly: {
    title: "每週待辦申報",
    hint: "已逾期、今日或往後七日內到期的未結申報",
    columns: ["公司", "年度", "到期日", "負責人", "待辦及例外", "內部跟進"],
    widths: [28, 9, 15, 16, 32, 25],
  },
  monthly: {
    title: "每月申報進度",
    hint: "所選月份到期的申報，按目前狀態統計",
    columns: ["公司", "年度", "到期日", "負責人", "目前狀態", "完成日"],
    widths: [31, 10, 16, 18, 20, 16],
  },
  workload: {
    title: "職員工作量",
    hint: "現有申報及續期按負責人分組，內部跟進另計",
    columns: ["負責人", "進行中", "已逾期", "7 日內到期", "有例外", "內部跟進", "待接手"],
    widths: [24, 13, 12, 16, 12, 14, 12],
  },
  renewals: {
    title: "服務續期一覽",
    hint: "已逾期及未來九十日內（含今天）到期的有效服務",
    columns: ["公司", "服務", "續期日", "負責人", "例外", "內部跟進"],
    widths: [27, 20, 15, 15, 30, 25],
  },
  exceptions: {
    title: "逾期及未解決例外",
    hint: "尚未解決的例外、受阻工作、待交接、待主管覆核及到期跟進",
    columns: ["公司", "工作", "到期日", "負責人", "例外", "內部跟進"],
    widths: [26, 21, 15, 15, 32, 25],
  },
  payments: {
    title: "收款概覽",
    hint: "有效客戶的已發單申報，僅計入仍符合核實條件的付款憑證（港元）",
    columns: ["公司", "年度", "付款到期日", "應收 HKD", "已核實 HKD", "未收 HKD"],
    widths: [29, 10, 17, 18, 18, 18],
  },
} satisfies Record<
  ReportKind,
  { title: string; hint: string; columns: string[]; widths: number[] }
>;
export type Cell = string | number;
export type Report = {
  kind: ReportKind;
  scope: string;
  period: string;
  businessDate: string;
  generated: string;
  total: number;
  metrics: { label: string; value: number }[];
  rows: Cell[][];
};
export type ReportResponse =
  | { ok: true; report: Report; access: string }
  | { ok: false; reason: "limit" | "unavailable" };
export class ReportLimitError extends Error {}
export function reportWindow(input: ReportInput, now: Date) {
  const today = hongKongBusinessDate(now);
  const month = input.month ?? today.slice(0, 7);
  if (month > today.slice(0, 7)) throw Error("Future month");
  const monthly = input.kind === "monthly";
  const start = monthly ? month + "-01" : today;
  const last = new Date(start + "T00:00:00Z");
  if (monthly) last.setUTCMonth(last.getUTCMonth() + 1, 0);
  else
    last.setUTCDate(
      last.getUTCDate() + (input.kind === "weekly" ? 7 : input.kind === "renewals" ? 89 : 0),
    );
  const end = last.toISOString().slice(0, 10);
  const period = monthly
    ? month + " 到期"
    : input.kind === "weekly" || input.kind === "renewals"
      ? "到期日 ≤ " + end
      : "截至 " + today;
  return { today, start, end, period };
}

export function makeReport(input: ReportInput, now: Date, scope: string, rows: Cell[][]): Report {
  if (rows.length > REPORT_LIMIT) throw new ReportLimitError();
  const { today, period } = reportWindow(input, now);
  const { kind } = input;
  const money = kind === "payments";
  const sum = (column: number) =>
    rows.reduce((n, r) => n + Math.round(Number(r[column]) * 100), 0) / 100;
  const count = (column: number, value: string) => rows.filter((r) => r[column] === value).length;
  const overdue = rows.filter((r) => r[2] !== "—" && String(r[2]) < today).length;
  const metrics: Report["metrics"] = [];
  function add(label: string, value: number) {
    metrics.push({ label, value });
  }
  if (money) {
    add("應收 HKD", sum(3));
    add("已核實 HKD", sum(4));
    add("未收 HKD", sum(5));
  } else if (kind === "workload") {
    add("進行中", sum(1));
    add("已逾期", sum(2));
    add("內部跟進", sum(5));
  } else if (kind === "monthly") {
    add("到期申報", rows.length);
    add("已遞交", count(4, "已遞交"));
    add("已完成", count(4, "已完成"));
  } else {
    add("工作項目", rows.length);
    add("已逾期", overdue);
    add("未有負責人", count(3, "待指派"));
  }
  const generated = new Date(now.getTime() + 8 * 3600000)
    .toISOString()
    .slice(0, 16)
    .replace("T", " ");
  return {
    kind,
    period,
    scope: input.q ? scope + " · 已篩選公司" : scope,
    businessDate: today,
    generated,
    total: rows.length,
    metrics,
    rows,
  };
}
export const displayCell = (value: Cell, kind: ReportKind) =>
  typeof value === "number" && kind === "payments"
    ? value.toLocaleString("en-HK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : String(value);
export function reportCaption(r: Report) {
  return [r.scope, r.period, "香港時間 " + r.generated, r.total + " 筆"].join("   /   ");
}
