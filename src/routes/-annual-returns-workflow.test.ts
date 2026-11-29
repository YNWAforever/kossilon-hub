import { readFileSync } from "node:fs";

import { QueryClient } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../styles.css?url", () => ({ default: "/styles.css" }));

vi.mock("@/features/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../features/auth/session")>();
  return {
    ...actual,
    getStoredSession: () => ({
      id: "test-admin",
      name: "Test Admin",
      email: "admin@example.com",
      role: "Admin",
      initials: "TA",
      team: "Operations",
      signedInAt: "2026-07-11T00:00:00.000Z",
    }),
  };
});

vi.mock("@/features/auth/neon-auth-rpc", () => ({
  getAuthenticatedActor: () => Promise.resolve({ authUserId: "test-admin" }),
}));

// This file pins the navigation/route structure, not capability provisioning.
// Report WhatsApp as configured so the nav assertions stay about layout; the
// hiding behaviour has its own tests.
vi.mock("@/features/operations/use-runtime-capabilities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../features/operations/use-runtime-capabilities")>()),
  useRuntimeCapabilities: () => ({
    loaded: true,
    configured: { whatsapp: true },
    dataMode: "production" as const,
  }),
}));

vi.mock("@/features/auth/auth-context-neon", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../features/auth/auth-context-neon")>();
  const session = {
    id: "test-admin",
    name: "Test Admin",
    email: "admin@example.com",
    role: "Admin" as const,
    initials: "TA",
    team: "Operations",
    signedInAt: "2026-07-11T00:00:00.000Z",
  };

  return {
    ...actual,
    AuthProvider: ({ children }: { children: ReactNode }) => children,
    useAuth: () => ({
      session,
      isHydrated: true,
      demoUsers: [],
      isCurrentUserAdmin: true,
      login: vi.fn(),
      loginDemo: vi.fn(),
      loginDemoUser: vi.fn(),
      signOut: vi.fn(),
    }),
  };
});

import { routeTree } from "../routeTree.gen";
import { resetAnnualReturnCasesForTest } from "../lib/annual-return-store";
import { resetClientPortalStoreForTest } from "../lib/client-portal-store";

const annualReturnsRouteSource = readFileSync(
  new URL("./annual-returns.tsx", import.meta.url),
  "utf8",
);
const annualReturnDetailRouteSource = readFileSync(
  new URL("../features/annual-return/components/demo-case-detail.tsx", import.meta.url),
  "utf8",
);
const whatsappAutomationRouteSource = readFileSync(
  new URL("./whatsapp.automation.tsx", import.meta.url),
  "utf8",
);
const documentsRouteSource = readFileSync(new URL("./documents.tsx", import.meta.url), "utf8");
const portalRouteSource = readFileSync(new URL("./portal.tsx", import.meta.url), "utf8");

async function renderRoute(pathname: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [pathname] }),
    context: { queryClient: new QueryClient(), dataMode: "demo", actor: null },
    defaultPreloadStaleTime: 0,
  });

  await router.load();

  return renderToString(createElement(RouterProvider, { router }));
}

describe("annual return workflow route regressions", () => {
  beforeEach(() => {
    resetAnnualReturnCasesForTest();
    resetClientPortalStoreForTest();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("renders the operational workflow routes in labeled desktop and mobile root navigation", async () => {
    const html = await renderRoute("/portal?caseId=ar-delta");
    const desktopNavigation = html.match(
      /<nav[^>]*aria-label="主要導覽"[^>]*>[\s\S]*?<\/nav>/,
    )?.[0];
    // Mobile navigation is now a drawer: its contents mount on open, so the shell
    // renders the trigger rather than a second inline <nav>.
    const mobileNavigationTrigger = html.match(/<button[^>]*aria-label="開啟導覽選單"[^>]*>/)?.[0];

    expect(desktopNavigation).toBeDefined();
    expect(mobileNavigationTrigger).toBeDefined();

    for (const [path, label] of [
      ["/portal", "客戶入口"],
      ["/payments", "付款"],
      ["/whatsapp/automation", "WhatsApp 追件"],
      ["/annual-returns", "周年申報"],
    ]) {
      expect(desktopNavigation).toContain(`href="${path}"`);
      expect(desktopNavigation).toContain(`>${label}</span>`);
    }

    expect(desktopNavigation?.indexOf('href="/portal"')).toBeLessThan(
      desktopNavigation?.indexOf('href="/whatsapp/automation"') ?? -1,
    );
    // Destinations are grouped rather than presented as one flat list. The
    // headings changed from Operations / Messaging / Administration to groups
    // named after what a staff member is doing: the old set had thirteen
    // destinations and nothing shaped like "what do I do today". Every previous
    // destination is still reachable, which the loop above checks.
    expect(desktopNavigation).toContain(">今日工作<");
    expect(desktopNavigation).toContain(">案件與客戶<");
    expect(desktopNavigation).toContain(">文件與付款<");
    expect(desktopNavigation).toContain(">通訊<");
    expect(desktopNavigation).toContain(">管理<");
  });

  it("keeps blockers, packet and follow-ups on every command-center row", async () => {
    // Grouped as Progress (case + packet) and Outstanding (blockers +
    // follow-ups) so the board fits a laptop without sideways scrolling.
    expect(annualReturnsRouteSource).toContain("<span>進度</span>");
    expect(annualReturnsRouteSource).toContain("<span>未完成事項</span>");

    const html = (await renderRoute("/annual-returns")).replaceAll("<!-- -->", "");

    expect(html).toContain("Signed NAR1 +");
    expect(html).toMatch(/交件套件：(未開始|已批准|已接納)/);
    // A filed return is not overdue, whatever its statutory date.
    expect(html).not.toMatch(/Summit Bamboo[\s\S]*?已逾期[\s\S]*?開啟 Summit/);
    expect(html).toMatch(/\d+ 項待跟進/);
  });

  it("renders the annual-return detail route instead of swallowing it in the parent list route", async () => {
    const html = await renderRoute("/annual-returns/ar-delta");

    expect(html).toContain("客戶入口活動");
    expect(html).toContain("Delta Bloom Ventures Limited");
    expect(html).not.toContain("搜尋公司或聯絡人");
  });

  it("renders the root not-found state for a route that no longer exists", async () => {
    // Pins that the router 404s gracefully rather than crashing for any route
    // it doesn't recognize, checked with a path guaranteed never to be real.
    const html = await renderRoute("/this-route-does-not-exist");

    expect(html).toContain("找不到頁面");
  });

  it("marks only WhatsApp Automation active on its nested route", async () => {
    const html = await renderRoute("/whatsapp/automation");
    const navigation = html.match(/<nav[^>]*aria-label="主要導覽"[^>]*>[\s\S]*?<\/nav>/)?.[0];
    const inboxLink = navigation?.match(/<a[^>]*href="\/whatsapp"[^>]*>/)?.[0];
    const automationLink = navigation?.match(/<a[^>]*href="\/whatsapp\/automation"[^>]*>/)?.[0];

    expect(inboxLink).toBeDefined();
    expect(automationLink).toBeDefined();
    expect(inboxLink).not.toContain('data-status="active"');
    expect(inboxLink).not.toContain("bg-sidebar-accent text-sidebar-accent-foreground");
    expect(automationLink).toContain('data-status="active"');
    expect(automationLink).toContain("bg-sidebar-accent text-sidebar-accent-foreground");
  });

  it("renders an explicit status column in WhatsApp automation", () => {
    expect(whatsappAutomationRouteSource).toContain("<span>狀態</span>");
    expect(whatsappAutomationRouteSource).toContain('label="狀態"');
    expect(whatsappAutomationRouteSource).toContain("statusToneClass(draft.status)");
  });

  // Superseded by demo-case-detail.interaction.test.tsx, which renders the screen
  // and asserts that every control is disabled — not just the filed-case ones this
  // used to check by matching `disabled={isFiled}` in the source.
  it("leaves the demo detail view with no live control and no stranded warning state", () => {
    expect(annualReturnDetailRouteSource).not.toContain("setPacketWarning");
    expect(annualReturnDetailRouteSource).not.toContain("setFollowUpWarning");
    expect(annualReturnDetailRouteSource).not.toContain("onChange");
    expect(annualReturnDetailRouteSource).not.toContain("onClick");
  });

  it("renders the client portal action center with mocked client actions", () => {
    expect(portalRouteSource).toContain('createFileRoute("/portal")');
    expect(portalRouteSource).toContain("caseId");
    expect(portalRouteSource).toContain('"上載"');
    expect(portalRouteSource).toContain('"更換"');
    expect(portalRouteSource).toContain("確認付款");
    expect(portalRouteSource).toContain("批核交件套件");
    expect(portalRouteSource).toContain("查看收據");
  });

  it("names the demo archive action as opening the case and keeps the case link", async () => {
    const html = await renderRoute("/documents");

    expect(html).toContain("ar-harbour-nar1-draft.pdf");
    expect(html).toContain('href="/annual-returns/ar-harbour"');
    expect(html).toContain(">開啟案件<");
    expect(html).toContain('aria-label="開啟「NAR1 draft prepared」的案件"');
    expect(html).not.toContain(">開啟<");
  });

  it("does not point a fixture portal upload at the formal file panel", async () => {
    const html = await renderRoute("/portal?caseId=ar-crestview");

    expect(html).toContain("此示範案件尚未連接正式的公司及案件 ID。");
    expect(html).not.toContain("請使用下方的正式文件上載功能提交此檔案。");
    expect(html).not.toContain("請使用正式文件上載功能提交私人證明檔案。");
    expect(html).not.toContain('type="file"');
  });

  it("keeps the portal and documents route contract aligned around case search and receipt access", () => {
    expect(documentsRouteSource).toContain('createFileRoute("/documents")');
    expect(documentsRouteSource).toContain("validateSearch");
    expect(documentsRouteSource).toContain("caseId");
    expect(portalRouteSource).toContain("search={{ caseId: selectedCase.id }}");
    expect(portalRouteSource).toContain('action.kind === "receipt"');
    expect(portalRouteSource).toContain('action.kind !== "receipt" && isReadOnly');
  });
});
