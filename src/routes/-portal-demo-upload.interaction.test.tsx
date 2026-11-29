// @vitest-environment jsdom

import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (options: { component?: () => ReactNode }) => ({
    options,
    useRouteContext: () => ({ dataMode: "demo" as const, actor: null }),
    useSearch: () => ({ caseId: "ar-crestview" }),
  }),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));

import { Route } from "./portal";

const Page = Route.options.component!;

afterEach(cleanup);

it("does not send a fixture case to the formal upload panel", async () => {
  await Page.preload?.();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Page />
    </QueryClientProvider>,
  );

  expect(screen.getByText("此示範案件尚未連接正式的公司及案件 ID。")).toBeTruthy();
  expect(screen.queryByLabelText("要上載的文件")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "上載「上載 Signed NAR1」" }));

  expect(screen.getAllByText("此示範案件尚未連接正式的公司及案件 ID。").length).toBeGreaterThan(0);
  expect(screen.queryByText("請使用下方的正式文件上載功能提交此檔案。")).toBeNull();
  expect(screen.queryByText("請使用正式文件上載功能提交私人證明檔案。")).toBeNull();

  fireEvent.click(
    screen.getByRole("button", { name: "為 Crestview Logistics Limited 上載付款證明" }),
  );

  expect(screen.queryByText("請使用正式文件上載功能提交私人證明檔案。")).toBeNull();
  expect(screen.queryByText("請使用下方的正式文件上載功能提交此檔案。")).toBeNull();
});
