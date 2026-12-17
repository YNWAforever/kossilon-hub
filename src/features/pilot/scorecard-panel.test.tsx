// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assessPilotScorecard } from "./scorecard";

const api = vi.hoisted(() => ({ getPilotScorecard: vi.fn(), savePilotScorecard: vi.fn() }));
vi.mock("./scorecard-server", () => api);
import { PilotScorecardPanel } from "./scorecard-panel";

const scorecard = {
  id: "scorecard-1",
  firmLabel: "Paper Lantern Design Partner",
  onboardingActualMinutes: 300,
  onboardingTargetMinutes: 480,
  baselineMinutesPerFiling: 20,
  actualMinutesPerFiling: 12,
  targetReductionPercent: 30,
  baselineResponseHours: 48,
  targetResponseHours: 24,
  handoverVerified: true,
  recoveryVerified: true,
  operatorUnauthorizedSends: 0,
  willingness: "positive" as const,
  willingnessNote: "Principal confirmed a paid continuation.",
  revision: 1,
  updatedAt: "2026-12-16T00:00:00.000Z",
};
const system = {
  missedDeadlines: 0,
  activeCompanyReminders: 0,
  unfinishedMessages: 0,
  completedResponses: 2,
  averageResponseHours: 18,
};
function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PilotScorecardPanel />
    </QueryClientProvider>,
  );
}
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("PilotScorecardPanel", () => {
  it("shows system safety measures and saved assessment, then saves with the current revision", async () => {
    api.getPilotScorecard.mockResolvedValue({
      scorecard,
      system,
      assessment: assessPilotScorecard(scorecard, system),
    });
    api.savePilotScorecard.mockResolvedValue({ revision: 2 });
    renderPanel();
    expect(await screen.findByText(/建議繼續/)).toBeTruthy();
    expect(screen.getByText("逾期申報：0")).toBeTruthy();
    expect(screen.getByText(/平均回覆時間：18.0/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("實際上線分鐘"), { target: { value: "360" } });
    fireEvent.click(screen.getByRole("button", { name: "保存試行評分卡" }));
    await waitFor(() =>
      expect(api.savePilotScorecard).toHaveBeenCalledWith({
        data: expect.objectContaining({
          firmLabel: "Paper Lantern Design Partner",
          onboardingActualMinutes: 360,
          expectedRevision: 1,
        }),
      }),
    );
  });

  it("shows a generic unavailable error when the scorecard cannot be read", async () => {
    api.getPilotScorecard.mockResolvedValue(null);
    renderPanel();
    expect((await screen.findByRole("alert")).textContent).toContain("未能讀取");
    expect(screen.queryByRole("button", { name: "保存試行評分卡" })).toBeNull();
  });

  it("does not report success when saving fails", async () => {
    api.getPilotScorecard.mockResolvedValue({
      scorecard,
      system,
      assessment: assessPilotScorecard(scorecard, system),
    });
    api.savePilotScorecard.mockResolvedValue(null);
    renderPanel();
    await screen.findByText(/建議繼續/);
    fireEvent.click(screen.getByRole("button", { name: "保存試行評分卡" }));
    expect((await screen.findByRole("alert")).textContent).toContain("未能保存");
  });
});
