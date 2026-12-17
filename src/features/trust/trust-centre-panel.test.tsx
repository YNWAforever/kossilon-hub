// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const pauseAll = vi.hoisted(() => vi.fn());
vi.mock("./server-fns", () => ({ pauseAllCompanyReminders: pauseAll }));

import type { MaintenanceHealth } from "@/features/operations/health";
import type { QueueDepths } from "@/features/operations/repository";
import type { SchemaHealth } from "@/features/operations/schema-health";
import { assessTrustOperations } from "./controls";
import type { ReminderSafetySnapshot } from "./reminders";
import { TrustCentrePanel } from "./trust-centre-panel";

const NOW = "2026-12-15T12:00:00.000Z";
const schema: SchemaHealth = {
  state: "current",
  missing: [],
  ahead: [],
  appliedCount: 56,
  expectedCount: 56,
  summary: "結構一致",
};
const maintenance: MaintenanceHealth = {
  state: "healthy",
  lastRunAt: "2026-12-15T11:59:00.000Z",
  lastSuccessAt: "2026-12-15T11:59:00.000Z",
  lagSeconds: 60,
  toleranceSeconds: 600,
  failedPasses: [],
  summary: "排程按時執行",
};
const emptyDepth = {
  pending: 0,
  processing: 0,
  retrying: 0,
  failed: 0,
  dueNow: 0,
  oldestPendingAt: null,
};
const queues: QueueDepths = {
  documentScans: emptyDepth,
  documentAnalysis: emptyDepth,
  notifications: emptyDepth,
  handoffsAwaitingTransmission: 0,
};
const healthyTrust = assessTrustOperations({
  now: NOW,
  schema,
  maintenance,
  queues,
  schedulerLeases: { startedUnknown: 0, claimedExpired: 0, lastStartedAt: null },
  recovery: {
    capture: { at: NOW, passed: true, maxAgeHours: 24 },
    restore: { at: NOW, passed: true, maxAgeHours: 72 },
    storage: { at: NOW, passed: true, maxAgeHours: 72 },
  },
});
const paused: ReminderSafetySnapshot = {
  activeCompanies: 0,
  queuedUnstartedReminders: 0,
  inFlightReminders: 0,
  cancelledByPause: 0,
};

afterEach(() => {
  cleanup();
  pauseAll.mockReset();
});

function renderPanel(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false, gcTime: Infinity } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe("TrustCentrePanel", () => {
  it("renders live controls, clear paused counts and no action for non-Admin staff", () => {
    renderPanel(
      <TrustCentrePanel
        trust={healthyTrust}
        reminderSafety={paused}
        canPauseAll={false}
        onChanged={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: "信任控制與即時警報" })).toBeTruthy();
    expect(screen.getAllByText("控制正常", { exact: true }).length).toBeGreaterThan(0);
    expect(screen.getByText("目前沒有需要升級的警報。")).toBeTruthy();
    expect(screen.getByText("私密檔案還原核對")).toBeTruthy();
    expect(screen.getAllByText(/2026-12-15 20:00/).length).toBeGreaterThan(0);
    expect(screen.getByText("公司自動提醒：緊急暫停控制")).toBeTruthy();
    expect(screen.getByText("只有有效管理員可執行全域緊急暫停。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "緊急暫停所有公司提醒" })).toBeNull();
  });

  it("renders critical alerts before warnings and keeps missing evidence visibly unknown", () => {
    const trust = assessTrustOperations({
      now: NOW,
      schema: { ...schema, state: "diverged", summary: "歷史結構分歧" },
      maintenance,
      queues: { ...queues, documentScans: { ...emptyDepth, retrying: 2 } },
      schedulerLeases: null,
    });
    renderPanel(
      <TrustCentrePanel
        trust={trust}
        reminderSafety={null}
        canPauseAll={false}
        onChanged={vi.fn()}
      />,
    );
    const alerts = screen.getByRole("list", { name: "需要跟進的警報" });
    const items = within(alerts).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain("嚴重");
    expect(items[0].textContent).toContain("資料庫結構與本版本不一致");
    expect(items[1].textContent).toContain("警告");
    expect(items[1].textContent).toContain("文件掃描有工作正在重試");
    expect(screen.getAllByText("控制未知", { exact: true }).length).toBeGreaterThan(0);
    expect(screen.getByText(/未能讀取公司提醒安全數量/).textContent).toContain("未知不代表零");
  });

  it("requires a second explicit confirmation and cancels without calling the server", () => {
    renderPanel(
      <TrustCentrePanel
        trust={healthyTrust}
        reminderSafety={paused}
        canPauseAll
        onChanged={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "緊急暫停所有公司提醒" }));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText(/已開始傳送的訊息不能撤回/)).toBeTruthy();
    expect(pauseAll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(pauseAll).not.toHaveBeenCalled();
  });

  it("executes only the typed confirmation, reports in-flight limits and asks the screen to refresh", async () => {
    pauseAll.mockResolvedValue({
      pausedCompanies: 2,
      cancelledQueuedReminders: 4,
      inFlightRemindersNotCancelled: 1,
    });
    const onChanged = vi.fn();
    renderPanel(
      <TrustCentrePanel
        trust={healthyTrust}
        reminderSafety={{ ...paused, activeCompanies: 2, queuedUnstartedReminders: 4 }}
        canPauseAll
        onChanged={onChanged}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "緊急暫停所有公司提醒" }));
    fireEvent.click(screen.getByRole("button", { name: "確認暫停所有公司提醒" }));
    const outcome = await screen.findByText(/已暫停 2 間公司，取消 4 項未開始提醒/);
    expect(outcome.textContent).toContain("另有 1 項可能已開始傳送，不能撤回，請人工跟進");
    expect(pauseAll).toHaveBeenCalledTimes(1);
    expect(pauseAll).toHaveBeenCalledWith({ data: { confirm: "pause-all" } });
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("shows a generic failure instead of raw server details and does not claim a refresh", async () => {
    pauseAll.mockRejectedValue(new Error("SELECT secret_token FROM notification_outbox failed"));
    const onChanged = vi.fn();
    renderPanel(
      <TrustCentrePanel
        trust={healthyTrust}
        reminderSafety={paused}
        canPauseAll
        onChanged={onChanged}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "緊急暫停所有公司提醒" }));
    fireEvent.click(screen.getByRole("button", { name: "確認暫停所有公司提醒" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("暫停操作未能確認");
    expect(alert.textContent).not.toContain("secret_token");
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("prevents a second mutation while the first is still pending", async () => {
    let resolve!: (value: {
      pausedCompanies: number;
      cancelledQueuedReminders: number;
      inFlightRemindersNotCancelled: number;
    }) => void;
    pauseAll.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    renderPanel(
      <TrustCentrePanel
        trust={healthyTrust}
        reminderSafety={paused}
        canPauseAll
        onChanged={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "緊急暫停所有公司提醒" }));
    const confirm = screen.getByRole("button", { name: "確認暫停所有公司提醒" });
    fireEvent.click(confirm);
    const pending = await screen.findByRole("button", { name: "正在暫停…" });
    expect((pending as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(pending);
    expect(pauseAll).toHaveBeenCalledTimes(1);
    resolve({ pausedCompanies: 0, cancelledQueuedReminders: 0, inFlightRemindersNotCancelled: 0 });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });
});
