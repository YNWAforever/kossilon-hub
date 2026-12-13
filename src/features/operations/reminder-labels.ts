import type { ReminderPreviewSkipReason } from "./reminder-preview";

export const SKIP_REASON_LABEL: Record<ReminderPreviewSkipReason, string> = {
  automation_paused: "公司自動提醒已暫停",
  no_primary_contact: "沒有主要聯絡人",
  unreachable_primary_contact: "主要聯絡人沒有電話或電郵",
  no_configured_channel: "未設定通知頻道",
  no_portal_origin: "未設定客戶網站網址",
};
