// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReminderPreview } from "./reminder-preview";

const serverFns = vi.hoisted(() => ({ getReminderPreview: vi.fn() }));

vi.mock("./server-fns", () => ({ getReminderPreview: serverFns.getReminderPreview }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Link: ({
    children,
    to,
    params,
    hash,
  }: {
    children: ReactNode;
    to: string;
    params?: { id?: string };
    hash?: string;
  }) => <a href={`${to.replace("$id", params?.id ?? "")}${hash ? `#${hash}` : ""}`}>{children}</a>,
}));

import { ReminderPreviewPanel } from "./reminder-preview-card";

const EMPTY_REASONS = {
  no_primary_contact: 0,
  unreachable_primary_contact: 0,
  no_configured_channel: 0,
  no_portal_origin: 0,
  automation_paused: 0,
} as const;

function preview(overrides: Partial<ReminderPreview> = {}): ReminderPreview {
  return {
    businessDate: "2026-11-29",
    counts: { eligible: 0, skipped: 0, requiresReview: 0, total: 0 },
    bySkipReason: { ...EMPTY_REASONS },
    rows: [],
    truncated: { annual: false, subscriptions: false },
    ...overrides,
  };
}

function renderPanel(dataMode: "production" | "demo" = "production") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ReminderPreviewPanel dataMode={dataMode} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  serverFns.getReminderPreview.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("reminder preview panel", () => {
  it("says an unknown read is not the same as no reminders", async () => {
    serverFns.getReminderPreview.mockRejectedValue(new Error("database unavailable"));
    renderPanel();

    expect((await screen.findByRole("alert")).textContent).toContain("未知並不等於沒有提醒");
  });

  it("shows the counts and calls an empty backlog empty", async () => {
    serverFns.getReminderPreview.mockResolvedValue(preview());
    renderPanel();

    expect(await screen.findByText("目前沒有到期的自動提醒。")).toBeTruthy();
    expect(screen.getByTestId("reminder-preview-eligible").textContent).toBe("0");
    expect(screen.getByTestId("reminder-preview-skipped").textContent).toBe("0");
    expect(screen.getByTestId("reminder-preview-review").textContent).toBe("0");
  });

  it("separates skipped, held and eligible rows and links each fix to the right screen", async () => {
    serverFns.getReminderPreview.mockResolvedValue(
      preview({
        counts: { eligible: 1, skipped: 1, requiresReview: 1, total: 3 },
        bySkipReason: { ...EMPTY_REASONS, no_primary_contact: 1 },
        rows: [
          {
            kind: "service_subscription",
            companyId: "company-held",
            companyName: "Jade Peak Services Limited",
            referenceId: "subscription-1",
            dueDate: "2026-12-15",
            milestone: "1_month",
            status: "requires_review",
            review: "legacy_hold",
            reviewTarget: "service-subscriptions",
          },
          {
            kind: "annual_return",
            companyId: "company-skipped",
            companyName: "Harbour Trading Limited",
            referenceId: "case-1",
            dueDate: "2026-12-15",
            milestone: "1_month",
            status: "skipped",
            reason: "no_primary_contact",
            reviewTarget: "contacts",
          },
          {
            kind: "annual_return",
            companyId: "company-eligible",
            companyName: "Victoria Audit Limited",
            referenceId: "case-2",
            dueDate: "2026-12-15",
            milestone: "1_month",
            status: "eligible",
            channel: "email",
            reviewTarget: null,
          },
        ],
      }),
    );
    renderPanel();

    expect(await screen.findByText("舊有續期紀錄待核對")).toBeTruthy();
    expect(screen.getByText("沒有主要聯絡人")).toBeTruthy();
    expect(screen.getByText("Victoria Audit Limited")).toBeTruthy();
    expect(screen.getByTestId("reminder-preview-eligible").textContent).toBe("1");
    expect(screen.getByTestId("reminder-preview-skipped").textContent).toBe("1");
    expect(screen.getByTestId("reminder-preview-review").textContent).toBe("1");

    expect(screen.getByRole("link", { name: "到服務續期" }).getAttribute("href")).toBe(
      "/clients/company-held#service-subscriptions",
    );
    expect(screen.getByRole("link", { name: "到聯絡人" }).getAttribute("href")).toBe(
      "/clients/company-skipped#contacts",
    );
  });

  it("admits when the read stopped at its scan limit", async () => {
    serverFns.getReminderPreview.mockResolvedValue(
      preview({
        counts: { eligible: 5000, skipped: 0, requiresReview: 0, total: 5000 },
        truncated: { annual: true, subscriptions: false },
      }),
    );
    renderPanel();

    expect(await screen.findByText(/已達讀取上限/)).toBeTruthy();
  });

  it("renders nothing in demo mode and never asks the server", () => {
    const { container } = renderPanel("demo");

    expect(container.textContent).toBe("");
    expect(serverFns.getReminderPreview).not.toHaveBeenCalled();
  });
});
