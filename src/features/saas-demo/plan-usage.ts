import { previewImport, type DemoRole, type Scenario } from "./scenario";

export const demoPlans = {
  starter: { label: "Starter", limit: 100 },
  professional: { label: "Professional", limit: 500 },
  business: { label: "Business", limit: 1500 },
} as const;

export type DemoPlan = keyof typeof demoPlans;
export type UsageScenario = "under" | "at" | "over";
export type UsageCompany = {
  companyId: string;
  state: "active" | "archived" | "import-preview";
};

function distinctCount(rows: readonly UsageCompany[], state: UsageCompany["state"]) {
  return new Set(rows.filter((row) => row.state === state).map((row) => row.companyId)).size;
}

export function summarizeUsage(rows: readonly UsageCompany[], limit: number) {
  const used = distinctCount(rows, "active");
  const status = used < limit ? "under" : used === limit ? "at" : "over";
  return {
    used,
    limit,
    remaining: Math.max(0, limit - used),
    overage: Math.max(0, used - limit),
    status,
  } as const;
}

export function demoPlanUsage(
  demo: Scenario,
  role: DemoRole,
  scenario: UsageScenario,
  plan: DemoPlan,
) {
  if (role !== "admin") return null;

  const rows = demo.companies.flatMap((company, index): UsageCompany[] => {
    const row: UsageCompany = {
      companyId: company.cr,
      state: scenario === "under" && index >= 82 ? "archived" : "active",
    };
    return company.renewal ? [row, row] : [row];
  });
  if (scenario === "over") {
    rows.push(
      ...Array.from(
        { length: 8 },
        (_, index): UsageCompany => ({
          companyId: `E00002${String(index + 1).padStart(2, "0")}`,
          state: "active",
        }),
      ),
    );
  }
  const portfolio = new Set(rows.map((row) => row.companyId)).size;
  const preview = previewImport(demo, "corrected", {
    cr: "registration",
    name: "name",
    due: "deadline",
  });
  rows.push(
    ...preview.rows.map((row): UsageCompany => ({ companyId: row.cr, state: "import-preview" })),
  );

  return {
    ...summarizeUsage(rows, demoPlans[plan].limit),
    portfolio,
    archived: distinctCount(rows, "archived"),
    pendingImport: distinctCount(rows, "import-preview"),
  };
}
