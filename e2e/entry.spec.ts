import { expect, test } from "@playwright/test";
import { openNavigation } from "./read-only-demo-journey";

/**
 * Critical entry journeys for the read-only local demo.
 *
 * The fixture site offers roles only. Production credentials and provider
 * controls are covered separately in the login component tests.
 */
test("entry surfaces are usable at 390 and 1280", async ({ page }, info) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "選擇示範身份" })).toBeVisible();
  await expect(page.locator("form, input")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("demo-picker-zh-HK.png"), fullPage: true });
  await expect(page.getByRole("link", { name: "申請試行開通" })).toHaveAttribute(
    "href",
    "https://kossilon-hub.vercel.app/request-access?intent=pilot",
  );
  await page.goto("/request-access");
  const requestName = page.getByLabel("姓名");
  const adminEmail = page.getByRole("link", { name: "電郵公司管理員" });
  // Migration 0083 is applied, so CI renders the persisted form; the fallback is
  // still accepted by the same journey for environments where the table is absent.
  await expect(requestName.or(adminEmail)).toBeVisible();
  if (await requestName.isVisible()) {
    await expect(page.getByLabel("工作電郵")).toBeVisible();
    await expect(page.getByRole("checkbox")).toBeVisible();
  } else {
    await expect(adminEmail).toHaveAttribute("href", /^mailto:/);
  }

  // Deep-linkable back link, no client-side dead end.
  await page.getByRole("link", { name: "返回 ComSec OS" }).click();
  await expect(page).toHaveURL(/\/$/);

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("entry-zh-HK.png"), fullPage: true });
  expect(pageErrors).toEqual([]);
});

test("English entry mirrors the journey", async ({ page }, info) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto("/en/login");
  await expect(page.getByRole("heading", { name: "Choose a demo role" })).toBeVisible();
  await expect(page.locator("form, input")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Mei Lam Staff/ })).toBeEnabled();
  await page.screenshot({ path: info.outputPath("demo-picker-en.png"), fullPage: true });
  await page.goto("/en/request-access");
  await expect(page).toHaveURL(/\/en\/request-access$/);
  await expect(page.getByRole("heading", { name: "Request workspace access" })).toBeVisible();
  const requestName = page.getByLabel("Name");
  const adminEmail = page.getByRole("link", { name: "Email the administrator" });
  await expect(requestName.or(adminEmail)).toBeVisible();
  if (await requestName.isVisible()) {
    await expect(page.getByLabel("Work email")).toBeVisible();
  } else {
    await expect(adminEmail).toBeVisible();
  }
  await page.getByRole("link", { name: "Back to ComSec OS" }).click();
  await expect(page).toHaveURL(/\/en$/);

  expect(pageErrors).toEqual([]);
});

for (const [prefix, title, member, general] of [
  ["", "申請試行開通", "申請加入現有工作空間", "申請工作空間開通"],
  [
    "/en",
    "Request pilot access",
    "Request access to an existing workspace",
    "Request workspace access",
  ],
]) {
  test(`${title} stays separate from member access`, async ({ page }, info) => {
    await page.goto(`${prefix}/request-access?intent=pilot`, { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    const goal = page.getByRole("combobox");
    if (await goal.isVisible()) {
      await goal.selectOption("review");
      await expect(goal).toHaveValue("review");
    } else {
      await expect(page.locator("a[href^='mailto:']")).toHaveAttribute("href", /Pilot|%E8%A9%A6/);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: info.outputPath("pilot.png"), fullPage: true });
    await page.getByRole("link", { name: member }).click();
    await expect(page.getByRole("heading", { name: general, exact: true })).toBeVisible();
    await expect(goal).toHaveCount(0);
  });
}

test("English demo entry reaches the Crestview filing and client preview", async ({ page }) => {
  await page.goto("/en");
  await page.locator(".comsec-hero").getByRole("link", { name: "Try the demo" }).click();
  await expect(page).toHaveURL(/\/en\/login$/);
  await expect(page.getByRole("link", { name: "Request pilot access" })).toHaveAttribute(
    "href",
    "https://kossilon-hub.vercel.app/en/request-access?intent=pilot",
  );
  await page.getByRole("button", { name: /Amy Chan/ }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "今日工作", exact: true }),
  ).toBeVisible();

  const pilot = page.getByRole("link", { name: "申請試行開通" });
  await expect(pilot).toHaveAttribute(
    "href",
    "https://kossilon-hub.vercel.app/en/request-access?intent=pilot",
  );
  await page.reload();
  await expect(pilot).toHaveAttribute(
    "href",
    "https://kossilon-hub.vercel.app/en/request-access?intent=pilot",
  );
  const company = "Crestview Logistics Limited";
  const annualReturns = await openNavigation(page);
  await annualReturns.getByRole("link", { name: "周年申報", exact: true }).click();
  await page.getByRole("textbox", { name: "搜尋公司或聯絡人" }).fill("Crestview");
  await page.getByRole("link", { name: `開啟 ${company}`, exact: true }).click();
  await expect(page).toHaveURL(/\/annual-returns\/ar-crestview$/);
  const heading = page.getByRole("heading", { level: 1, name: company });
  await expect(heading).toBeVisible();

  const portal = await openNavigation(page);
  await portal.getByRole("link", { name: "客戶入口", exact: true }).click();
  await expect(page).toHaveURL(/\/portal\?caseId=ar-crestview$/);
  await expect(heading).toBeVisible();
});

test("a restored demo session follows the entry language in each tab", async ({
  page,
  context,
}) => {
  await page.goto("/login");
  await page.getByRole("button", { name: /Mei Lam/ }).click();
  await expect(page).toHaveURL(/\/today(?:\?|$)/);
  const other = await context.newPage();
  // The banner only: the login page has the same link until the session is restored.
  const request = other.locator("[data-demo-banner]").getByRole("link", { name: "申請試行開通" });
  for (const prefix of ["/en", ""]) {
    await other.goto(`${prefix}/login`);
    await expect(other).toHaveURL(/\/today(?:\?|$)/);
    await expect(request).toHaveAttribute(
      "href",
      `https://kossilon-hub.vercel.app${prefix}/request-access?intent=pilot`,
    );
  }
  await other.close();
});

test("English demo sign-in preserves a filing deep link", async ({ page }) => {
  await page.goto("/en/login?redirect=%2Fannual-returns%2Far-crestview");
  await page.getByRole("button", { name: /Amy Chan/ }).click();
  await expect(page).toHaveURL(/\/annual-returns\/ar-crestview$/);
  await expect(page.getByRole("heading", { name: "Crestview Logistics Limited" })).toBeVisible();
});

test("a demo identity still enters the action home and can sign out", async ({ page }, info) => {
  await page.goto("/login");
  await page.getByRole("button", { name: /Amy Chan/ }).click();
  await expect(page).toHaveURL(/\/today(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "今日工作", exact: true })).toBeVisible();

  // Sign-out lives in the sidebar, which is a drawer on mobile.
  if (info.project.name === "mobile390")
    await page.getByRole("button", { name: "開啟導覽選單" }).click();
  await page.getByRole("button", { name: "登出" }).click();
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await expect(page.getByRole("button", { name: /Amy Chan/ })).toBeVisible();
});
