const ADMINISTRATOR_EMAIL = "willylai@fimmick.com";

export function administratorMailto(
  locale: "zh-HK" | "en",
  reason: "access" | "sign-in" | "pilot",
): string {
  const subjects = {
    access: { "zh-HK": "工作空間開通申請", en: "Workspace access request" },
    pilot: { "zh-HK": "試行查詢", en: "Pilot enquiry" },
    "sign-in": { "zh-HK": "登入支援", en: "Sign-in help" },
  };
  return `mailto:${ADMINISTRATOR_EMAIL}?subject=${encodeURIComponent(`ComSec OS ${subjects[reason][locale]}`)}`;
}
