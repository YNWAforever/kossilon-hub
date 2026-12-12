export function pilotRequestPath(locale: "en" | "zh-HK") {
  return `${locale === "en" ? "/en" : ""}/request-access?intent=pilot`;
}

export function requestAccessSearch(search: Record<string, unknown>): { intent?: "pilot" } {
  return search.intent === "pilot" ? { intent: "pilot" } : {};
}

export const pilotGoals = [
  { id: "deadlines", en: "Tracking deadlines", zh: "申報期限" },
  { id: "documents", en: "Collecting documents", zh: "文件追收" },
  { id: "review", en: "Team review and handover", zh: "團隊覆核及交接" },
];

// The administrator reads the existing message field in zh-HK. This is
// applicant-supplied context only and never authorizes an invitation.
export function pilotMessage(goalId: string, note: string) {
  const goal = pilotGoals.find((item) => item.id === goalId);
  const heading = goal ? `試行查詢 · ${goal.zh}` : "試行查詢";
  return [heading, note.trim()].filter(Boolean).join("\n");
}

// Reserve the longest heading even if the goal changes after typing.
export const pilotNoteLimit =
  2000 - Math.max(...pilotGoals.map(({ id }) => pilotMessage(id, "").length)) - 1;
