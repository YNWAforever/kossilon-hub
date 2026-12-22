import { readFileSync, readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

const srcDir = new URL("../", import.meta.url);

function tsxSourcesUnder(dir: URL): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return tsxSourcesUnder(new URL(`${entry.name}/`, dir));
    if (!entry.name.endsWith(".tsx") || entry.name.includes(".test.")) return [];
    return [new URL(entry.name, dir).pathname];
  });
}

const relativeToSrc = (path: string) => path.slice(path.lastIndexOf("/src/") + "/src/".length);
const read = (relativePath: string) => readFileSync(new URL(relativePath, srcDir), "utf8");

const appSources = tsxSourcesUnder(srcDir).map(relativeToSrc);
const routeSources = tsxSourcesUnder(new URL("routes/", srcDir)).map(relativeToSrc);

// Screens used to split between a sticky `TopBar` and hand-rolled `<h1>` blocks,
// so the same product showed two different page headers depending on which route
// you were on. PageHeader is now the only one, and it owns the `<h1>`.
describe("page header convention", () => {
  it("finds the app sources it is meant to police", () => {
    // A typo in the traversal would make every assertion below vacuously pass.
    expect(appSources).toContain("components/page-header.tsx");
    expect(routeSources.length).toBeGreaterThan(10);
  });

  it("is the only source of <h1> in the app", () => {
    // These render their own full-screen layout instead of a page inside the app
    // shell, so their headings are not page titles.
    const ownsItsOwnHeading = new Set([
      "routes/__root.tsx", // 404 and error screens
      "features/auth/login-page.tsx", // unauthenticated layout
      "features/auth/demo-entry-page.tsx", // public demo landing layout
      "features/auth/request-access-page.tsx", // public request-access layout
      "features/marketing/page.tsx", // public marketing layout, outside the staff shell
      "components/page-header.tsx", // the convention itself
    ]);

    const offenders = appSources
      .filter((path) => !ownsItsOwnHeading.has(path))
      .filter((path) => read(path).includes("<h1"));

    expect(offenders).toEqual([]);
  });

  it("is rendered by every route that draws a page", () => {
    const passThroughRoutes = new Set([
      "routes/__root.tsx",
      "routes/login.tsx",
      "routes/en_.login.tsx", // pass-through to the shared login page component
      "routes/request-access.tsx", // pass-through to the public request-access component
      "routes/en_.request-access.tsx", // English version of the same
      "routes/respond.tsx", // public response page owns its own layout heading
      "routes/demo.tsx", // pass-through to the public demo landing
      "routes/index.tsx", // public marketing page owns its hero heading
      "routes/en.tsx", // English version of the same public layout
      // A pass-through to the demo and production case-detail components, which
      // render the header themselves.
      "routes/annual-returns.$id.tsx",
      // A pass-through to DemoClientNotice / ProductionClientRegister(/Detail), same reason.
      "routes/clients.tsx",
      "routes/clients.$id.tsx",
      // A pass-through to ProductionIncorporationList / DemoIncorporationNotice, same reason.
      "routes/incorporation.tsx",
      // A pass-through to ProductionIncorporationDetail / DemoIncorporationNotice, same reason.
      "routes/incorporation.$id.tsx",
      // A pass-through to ProductionCorporateChangeList / DemoCorporateChangeNotice, same reason.
      "routes/corporate-changes.tsx",
      // A pass-through to ProductionCorporateChangeDetail / DemoCorporateChangeNotice, same reason.
      "routes/corporate-changes.$id.tsx",
      // Renders PageHeader inside the shared ActionHome workspace shell.
      "routes/today.tsx",
    ]);

    const missing = routeSources
      .filter((path) => !passThroughRoutes.has(path))
      .filter((path) => !read(path).includes("<PageHeader"));

    expect(missing).toEqual([]);
  });

  it("has fully replaced the sticky top bar", () => {
    const survivors = appSources.filter((path) => read(path).includes("top-bar"));

    expect(survivors).toEqual([]);
  });

  // The sidebar groups were renamed to 主頁 / 客戶 / 工作 / 管理, and about 50
  // eyebrows kept naming groups that no longer existed (案件與客戶, 今日工作,
  // 文件與付款, 通訊). An eyebrow names the sidebar section a screen sits
  // under; the client portal keeps its own. The section pages themselves
  // (主頁, 客戶, 工作, 管理) carry no eyebrow, since it would repeat the title.
  it("only uses current sidebar sections as eyebrows", () => {
    const allowed = new Set(["客戶", "工作", "管理", "客戶入口"]);
    const literals = appSources.flatMap((path) =>
      [...read(path).matchAll(/eyebrow(?:=|\s*=\s*)"([^"]+)"/g)].map(
        (match) => `${path}: ${match[1]}`,
      ),
    );

    expect(literals.length).toBeGreaterThan(20);
    expect(literals.filter((entry) => !allowed.has(entry.split(": ")[1]!))).toEqual([]);
  });
});
