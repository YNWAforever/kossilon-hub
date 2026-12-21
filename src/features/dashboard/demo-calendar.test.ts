import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

it.each([
  ["2027-12-31T15:59:59Z", "2027-12-31"],
  ["2027-12-31T16:00:00Z", "2028-01-01"],
  ["2028-02-29T04:00:00Z", "2028-02-29"],
])("keeps the read-only filing journey coherent at %s", async (instant, businessDate) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(instant));
  const { demoDashboardDependencies } = await import("./demo-dashboard-data");
  const { getAnnualReturnCases, hongKongDaysUntil } = await import("@/lib/annual-return-store");
  const { getClientPortalSnapshot } = await import("@/lib/client-portal-store");
  const { clients } = await import("@/lib/app-data");
  const { calculateFilingDueDate } = await import("@/features/annual-return/workflow");
  const cases = getAnnualReturnCases();
  const metrics = await demoDashboardDependencies.getAnnualReturnDashboardMetrics();
  expect(metrics).toMatchObject({
    businessDate,
    activeCases: 4,
    overdueCases: 1,
    dueIn7: 1,
    dueIn30: 3,
  });
  const overdue = cases.filter((c) => c.status !== "filed" && hongKongDaysUntil(c.dueDate) < 0);
  expect(overdue.map((c) => c.id)).toEqual(["ar-crestview"]);
  for (const item of cases) {
    expect(item.basisDate <= businessDate && item.basisDate < item.dueDate).toBe(true);
    // A company secretary watching the demo checks this first: the statutory
    // deadline is 42 days after the return date, not an arbitrary offset.
    expect(item.dueDate).toBe(calculateFilingDueDate(item.basisDate));
    expect(item.timeline[0].createdAt <= instant).toBe(true);
    if (item.status === "filed") {
      expect(item.receipt!.acceptedAt <= instant).toBe(true);
      expect(item.submission!.submittedAt.slice(0, 10)).toBe(item.dueDate);
    }
  }
  for (const client of clients) {
    expect(client.dueDate).toBe(calculateFilingDueDate(client.basisDate));
    expect(cases.find((c) => c.id === client.annualReturnCaseId)).toMatchObject({
      dueDate: client.dueDate,
      basisDate: client.basisDate,
    });
  }
  const delta = cases.find((c) => c.id === "ar-delta")!;
  const snapshot = getClientPortalSnapshot();
  for (const record of [...snapshot.documents, ...snapshot.paymentProofs]) {
    const received = "uploadedAt" in record ? record.uploadedAt : record.createdAt;
    expect(received > delta.timeline[0].createdAt && received < record.reviewedAt!).toBe(true);
    expect(record.reviewedAt! < instant).toBe(true);
  }
});
