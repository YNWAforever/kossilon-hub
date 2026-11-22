import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const rootRouteSource = readFileSync(new URL("./__root.tsx", import.meta.url), "utf8");
const sidebarSource = readFileSync(
  new URL("../components/app-sidebar.tsx", import.meta.url),
  "utf8",
);
// Destinations are defined once here and rendered by both the desktop sidebar and
// the mobile drawer, so the two can no longer expose different routes or labels.
const navigationSource = readFileSync(
  new URL("../components/navigation.ts", import.meta.url),
  "utf8",
);
const mobileNavSource = readFileSync(
  new URL("../components/app-mobile-nav.tsx", import.meta.url),
  "utf8",
);
const startSource = readFileSync(new URL("../start.ts", import.meta.url), "utf8");
const dashboardSource = readFileSync(new URL("./dashboard.tsx", import.meta.url), "utf8");
const settingsSource = readFileSync(new URL("./settings.tsx", import.meta.url), "utf8");
const knowledgeBaseSectionSource = readFileSync(
  new URL("../components/knowledge-base-section.tsx", import.meta.url),
  "utf8",
);

describe("final review architecture restorations", () => {
  it("keeps the authenticated query-backed root shell and error boundaries wired", () => {
    expect(rootRouteSource).toContain("createRootRouteWithContext<RouterContext>()");
    expect(rootRouteSource).toContain("beforeLoad: async ({ context, location }) =>");
    expect(rootRouteSource).toContain("isPublicRoute(location.pathname)");
    expect(rootRouteSource).toContain("await readAuthWithTimeout(() => getAuthenticatedActor())");
    expect(rootRouteSource).toContain("const { dataMode } = context;");
    expect(rootRouteSource).toContain("throw redirect({");
    expect(rootRouteSource).toContain("<QueryClientProvider client={queryClient}>");
    expect(rootRouteSource).toContain("<AuthSessionBoundary queryClient={queryClient}>");
    expect(rootRouteSource).toContain(
      "<AuthProvider key={JSON.stringify(actor)} queryClient={queryClient}>",
    );
    expect(rootRouteSource).toContain("<ProtectedAppShell />");
    expect(rootRouteSource).toContain("<Toaster />");
    expect(rootRouteSource).toContain("notFoundComponent: NotFoundComponent");
    expect(rootRouteSource).toContain("errorComponent: ErrorComponent");
    expect(rootRouteSource).toContain('import appCss from "../styles.css?url"');
    expect(rootRouteSource).toContain('{ rel: "stylesheet", href: appCss }');
    expect(rootRouteSource).toContain("PRODUCT_NAME");
  });

  it("exposes the operational routes in labeled desktop and mobile navigation", () => {
    expect(sidebarSource).toContain('<nav aria-label="主要導覽"');
    expect(mobileNavSource).toContain('aria-label="開啟導覽選單"');
    expect(mobileNavSource).toContain('<nav aria-label="主要導覽"');
    expect(rootRouteSource).toContain("<AppMobileNav />");

    // Desktop and mobile render the same NavList, so the shared config is the
    // only place a destination or label can be defined.
    expect(sidebarSource).toContain("<NavList");
    expect(mobileNavSource).toContain("<NavList");

    for (const [path, label] of [
      ["/portal", "客戶入口"],
      ["/payments", "付款"],
      ["/whatsapp/automation", "WhatsApp 追件"],
      ["/annual-returns", "周年申報"],
    ]) {
      expect(navigationSource).toContain(`to: "${path}", label: "${label}"`);
    }

    expect(navigationSource.indexOf('to: "/portal"')).toBeLessThan(
      navigationSource.indexOf('to: "/whatsapp/automation"'),
    );
  });

  it("applies CSRF before error handling for server functions", () => {
    expect(startSource).toContain("createCsrfMiddleware");
    expect(startSource).toContain('filter: (ctx) => ctx.handlerType === "serverFn"');
    expect(startSource).toContain("requestMiddleware: [csrfMiddleware, errorMiddleware]");
    expect(startSource).toContain("defaultSsr: false");
  });

  it("restores the dashboard loader and priority queue", () => {
    // The loader now picks its dependency set from route context rather than
    // always calling the production server functions. -dashboard-modes.test.tsx
    // renders both modes; this only pins that the branch is still there.
    expect(dashboardSource).toContain("loadDashboardData(");
    expect(dashboardSource).toContain('context.dataMode === "demo"');
    expect(dashboardSource).toContain("digest.headline");
    expect(dashboardSource).toContain("digest.items.map");
    expect(dashboardSource).toContain("優先處理");
    // Phase C: no AI claim over a deterministic ranker.
    expect(dashboardSource).not.toContain("AI daily digest");
    expect(dashboardSource).toContain("annualReturnDataAvailable");
  });

  it("restores editable settings while retaining the knowledge base", () => {
    expect(settingsSource).toContain("updateChecklistTemplate");
    expect(settingsSource).toContain("createChecklistTemplate");
    expect(settingsSource).toContain("服務套餐");
    expect(settingsSource).toContain("WOZTELL WhatsApp API");
    expect(settingsSource).toContain("<KnowledgeBaseSection />");
  });

  it("keeps local knowledge ingestion, import, editing, and indexed previews wired", () => {
    expect(knowledgeBaseSectionSource).toContain("kbStore.uploadDoc(file)");
    expect(knowledgeBaseSectionSource).toContain("onDrop=");
    expect(knowledgeBaseSectionSource).toContain('type="file"');
    expect(knowledgeBaseSectionSource).toContain("parseFaqImport");
    expect(knowledgeBaseSectionSource).toContain("kbStore.importFaqs");
    expect(knowledgeBaseSectionSource).toContain("索引內容預覽");
  });
});
