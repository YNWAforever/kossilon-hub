// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CreateCaseDialog } from "./create-case-dialog";

vi.mock("../server-fns", () => ({ createAnnualReturnCase: vi.fn() }));
afterEach(cleanup);

it("names each template once, with its service type in Chinese", () => {
  render(
    <CreateCaseDialog
      open
      isLoading={false}
      hasError={false}
      onOpenChange={() => {}}
      onCreated={() => {}}
      companies={[
        {
          id: "company-1",
          companyName: "Harbour Trading Ltd",
          crNumber: "1200001",
          annualReturnBasisDate: "2026-07-01",
          ownerId: "owner-1",
          teamId: "team-1",
          teamName: "Team",
        } as never,
      ]}
      templates={[
        {
          id: "template-1",
          name: "Annual return — Private Ltd",
          serviceType: "Annual Return — Private Ltd",
        } as never,
      ]}
      owners={[{ id: "owner-1", name: "Amy Chan", teamId: "team-1" } as never]}
    />,
  );
  expect(screen.getByLabelText("清單模板").textContent).toBe(
    "Annual return — Private Ltd（周年申報 — 私人有限公司）",
  );
});
