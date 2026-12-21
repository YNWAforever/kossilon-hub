import { readFileSync, readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { navGroupsForRole } from "@/components/navigation";
import { marketingHead } from "@/features/marketing/seo";

const routesDir = new URL("./", import.meta.url);

// Thirteen screens shared one generic tab title, so open tabs and history
// entries could not be told apart (WCAG 2.4.2 Page Titled). Every page route
// now names itself through pageTitle().
describe("page title convention", () => {
  const routes = readdirSync(routesDir).filter(
    (name) =>
      name.endsWith(".tsx") &&
      !name.startsWith("-") &&
      name !== "__root.tsx" &&
      // Public documents have localized ComSec OS metadata, exercised by the
      // marketing browser suite, rather than internal pageTitle() branding.
      name !== "index.tsx" &&
      name !== "en.tsx",
  );

  it("finds the route files it polices", () => {
    expect(routes.length).toBeGreaterThan(15);
  });

  it("gives every route its own tab title", () => {
    const untitled = routes.filter(
      (name) => !/title: pageTitle\("[^"]+"\)/.test(readFileSync(new URL(name, routesDir), "utf8")),
    );

    expect(untitled).toEqual([]);
  });

  it("never gives two routes the same title", () => {
    const staffTitles = routes.map(
      (name) =>
        readFileSync(new URL(name, routesDir), "utf8").match(/title: pageTitle\("([^"]+)"\)/)?.[1],
    );
    const titles = [
      ...staffTitles,
      marketingHead("zh-HK").meta[0].title,
      marketingHead("en").meta[0].title,
    ];

    expect(new Set(titles).size).toBe(titles.length);
  });

  // The sidebar is 主頁 / 客戶 / 工作 / 管理 plus the tool list. A page reached
  // from a sidebar item is called what the item says, in the tab and in its
  // <h1>, so the user never clicks 「工作」 and lands on a page titled
  // something else.
  it("names every sidebar destination with its sidebar label", () => {
    const items = (["Admin", "Manager", "Staff"] as const).flatMap((role) =>
      navGroupsForRole(role).flatMap((group) => group.items),
    );
    const mismatches = items.flatMap((item) => {
      const file = `${item.to.slice(1).replaceAll("/", ".")}.tsx`;
      const source = readFileSync(new URL(file, routesDir), "utf8");
      const problems: string[] = [];
      if (!source.includes(`title: pageTitle("${item.label}")`))
        problems.push(`${file}: tab title is not ${item.label}`);
      // Routes that draw their own header must title it with the label too.
      if (/<(PageHeader|ActionHome)\b/.test(source) && !source.includes(`title="${item.label}"`))
        problems.push(`${file}: <h1> is not ${item.label}`);
      return problems;
    });

    expect([...new Set(mismatches)]).toEqual([]);
  });
});
