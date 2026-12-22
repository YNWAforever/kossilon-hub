// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GuidedMigrationPreview } from "./migration";
import { GUIDED_MIGRATION_HEADERS } from "./migration";

const api = vi.hoisted(() => ({ previewGuidedMigration: vi.fn(), applyGuidedMigration: vi.fn() }));
vi.mock("./migration-server", () => api);
import { GuidedMigrationPanel } from "./migration-panel";

const baseRow = {
  companyName: "Paper Lantern Limited",
  cr: "1234567",
  br: "12345678",
  incorporationDate: "2021-01-01",
  basisDate: "2026-01-01",
  registeredOffice: "Room 9, Example Tower",
  companySecretary: "Example Secretary Limited",
  ownerEmail: "owner@example.test",
  returnYear: 2026,
  madeUpDate: "2026-01-01",
  filingDueDate: "2026-02-12",
  ownerId: "owner-1",
  companyId: null,
  valid: true,
  issues: [],
};
const review: GuidedMigrationPreview = {
  token: "a".repeat(64),
  readyCount: 1,
  items: [
    { ...baseRow, line: 2, status: "ready" },
    {
      ...baseRow,
      line: 3,
      status: "invalid",
      valid: false,
      issues: ["invalid-row"],
      ownerId: null,
    },
  ],
};
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

async function preview(paste = GUIDED_MIGRATION_HEADERS.join("\t")) {
  api.previewGuidedMigration.mockResolvedValue(review);
  render(<GuidedMigrationPanel initialPaste={paste} />);
  fireEvent.click(screen.getByRole("button", { name: "預覽公司匯入" }));
  await screen.findByText(/1 行可匯入/);
}

describe("GuidedMigrationPanel", () => {
  it("names the missing columns without asking the server", async () => {
    render(<GuidedMigrationPanel initialPaste={"CR\tBR\tCompanyName\n1234567\t12345678\tA"} />);
    fireEvent.click(screen.getByRole("button", { name: "預覽公司匯入" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "首列缺少欄名：IncorporationDate、BasisDate、RegisteredOffice、CompanySecretary、OwnerEmail、ReturnYear、MadeUpDate、FilingDueDate",
    );
    expect(api.previewGuidedMigration).not.toHaveBeenCalled();
  });

  it("says what is wrong with an invalid row", async () => {
    api.previewGuidedMigration.mockResolvedValue({
      ...review,
      items: [
        {
          ...review.items[1],
          issues: ["invalid-identifier", "invalid-date", "invalid-row"],
        },
      ],
    });
    render(<GuidedMigrationPanel initialPaste={GUIDED_MIGRATION_HEADERS.join("\t")} />);
    fireEvent.click(screen.getByRole("button", { name: "預覽公司匯入" }));
    expect(await screen.findByText(/CR 或 BR 號碼不正確/)).toBeTruthy();
    expect(screen.getByText(/日期無效/)).toBeTruthy();
  });

  it("previews additions and skipped rows, then imports only selected ready rows", async () => {
    await preview();
    expect(screen.getByText("資料無效")).toBeTruthy();
    expect(
      (screen.getByRole("checkbox", { name: "選取第 2 行" }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(screen.getByRole("checkbox", { name: "選取第 3 行" }).hasAttribute("disabled")).toBe(
      true,
    );
    api.applyGuidedMigration.mockResolvedValue({
      batchId: "batch-1",
      companiesCreated: 1,
      filingsCreated: 1,
    });
    fireEvent.click(screen.getByRole("button", { name: "確認匯入所選公司" }));
    expect(await screen.findByText(/已匯入 1 間公司及 1 宗周年申報/)).toBeTruthy();
    expect(api.applyGuidedMigration).toHaveBeenCalledWith({
      data: {
        source: { paste: GUIDED_MIGRATION_HEADERS.join("\t") },
        selected: [2],
        token: "a".repeat(64),
        confirmed: true,
      },
    });
  });

  it("prevents duplicate submission and discards stale rows after a failed apply", async () => {
    await preview();
    let reject!: (reason: Error) => void;
    api.applyGuidedMigration.mockReturnValue(
      new Promise((_, rejectPromise) => {
        reject = rejectPromise;
      }),
    );
    const button = screen.getByRole("button", { name: "確認匯入所選公司" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(api.applyGuidedMigration).toHaveBeenCalledTimes(1);
    reject(new Error("private sql detail"));
    expect((await screen.findByRole("alert")).textContent).not.toContain("private sql detail");
    expect(screen.queryByText("Paper Lantern Limited")).toBeNull();
  });

  it("shows generic preview failure and does not expose source data in URLs", async () => {
    api.previewGuidedMigration.mockRejectedValue(new Error("secret detail"));
    render(<GuidedMigrationPanel initialPaste="CR\tBR" />);
    fireEvent.click(screen.getByRole("button", { name: "預覽公司匯入" }));
    expect((await screen.findByRole("alert")).textContent).not.toContain("secret detail");
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("");
  });
});
