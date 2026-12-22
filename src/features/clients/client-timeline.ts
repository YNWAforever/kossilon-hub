import { OFFICER_TYPE_LABELS } from "./labels";
import type { OfficerType } from "./types";

const FIELD_LABELS: Record<string, string> = {
  companyName: "公司名稱",
  registeredOffice: "註冊辦事處",
  status: "狀態",
  ownerId: "負責同事",
  teamId: "團隊",
};

const officer = (type: string) => OFFICER_TYPE_LABELS[type as OfficerType] ?? type;

/**
 * The repository writes timeline entries in English, once, as a record. The
 * screen words the known shapes in the UI language and shows anything else as
 * stored, the same way case-history.ts does for a case.
 */
const PATTERNS: [RegExp, (...match: string[]) => string][] = [
  [/^Client (.+) added to the register\.$/, (name) => `已將 ${name} 加入客戶名冊。`],
  [/^Added contact (.+) \((.+)\)\.$/, (name, role) => `已新增聯絡人 ${name}（${role}）。`],
  [/^Updated contact (.+) \((.+)\)\.$/, (name, role) => `已更新聯絡人 ${name}（${role}）。`],
  [/^Removed contact (.+) \((.+)\)\.$/, (name, role) => `已移除聯絡人 ${name}（${role}）。`],
  [/^Appointed (.+) as (\w+)\.$/, (name, type) => `已委任 ${name} 為${officer(type)}。`],
  [
    /^Updated details for (.+) \((\w+)\)\.$/,
    (name, type) => `已更新 ${name}（${officer(type)}）的資料。`,
  ],
  [
    /^Recorded shareholding for (.+) \((\d+) (.+) shares\)\.$/,
    (name, count, shareClass) => `已記錄 ${name} 的股權（${count} 股 ${shareClass}）。`,
  ],
  [/^Ceased shareholding for (.+)\.$/, (name) => `已終止 ${name} 的股權。`],
  [/^Recorded significant controller (.+)\.$/, (name) => `已記錄重要控制人 ${name}。`],
  [
    /^Updated particulars for significant controller (.+)\.$/,
    (name) => `已更新重要控制人 ${name} 的資料。`,
  ],
  [/^Ceased significant controller (.+)\.$/, (name) => `已終止重要控制人 ${name}。`],
  [/^Ceased (.+) as (\w+)\.$/, (name, type) => `已終止 ${name} 的${officer(type)}任職。`],
  [
    /^Recorded inspection request from (.+) \((.+)\)\.$/,
    (name, authority) => `已記錄 ${name}（${authority}）的查閱要求。`,
  ],
  [/^Resolved inspection request from (.+)\.$/, (name) => `已處理 ${name} 的查閱要求。`],
];

export function describeClientTimeline(description: string): string {
  for (const [pattern, describe] of PATTERNS) {
    const match = pattern.exec(description);
    if (match) return describe(...match.slice(1));
  }
  const fields = /^Updated ([\w, ]+)\.$/.exec(description)?.[1].split(", ");
  if (fields?.every((field) => field in FIELD_LABELS))
    return `已更新${fields.map((field) => FIELD_LABELS[field]).join("、")}。`;
  return description;
}
