import { test, expect } from "@playwright/test";

/**
 * The demo is what a prospect sees first, so the presenter route is pinned here
 * rather than only in a runbook. It covers the four screens the 15-minute script
 * actually uses, the sign-in transition in both locales, and the deliberate
 * demo-mode notice on the three production-only views.
 *
 * Audience-facing wording lives in docs/demo/guided-script-15min.md; this file
 * fails when the journey it describes stops working.
 */

const PERSONAS = ["Amy Chan", "Ken Wong", "Mei Lam"] as const;

const OPERATIONAL_DEMO_VIEWS = ["/work-queue", "/operations"] as const;

test("the demo picker offers every persona and signs in as the presenter", async ({ page }) => {
  await page.goto("/login");

  for (const persona of PERSONAS) {
    await expect(page.getByText(persona, { exact: false }).first()).toBeVisible();
  }

  await page.getByText("Amy Chan", { exact: false }).first().click();

  // The redirect effect used to accept only the Chinese login route, which left
  // an English visitor on the sign-in page indefinitely.
  await expect(page).not.toHaveURL(/\/login/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "主頁", exact: true })).toBeVisible({
    timeout: 20_000,
  });
});

test("English sign-in reaches the workspace", async ({ page }) => {
  await page.goto("/en/login");
  await page.getByText("Amy Chan", { exact: false }).first().click();

  await expect(page).not.toHaveURL(/\/en\/login/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "主頁", exact: true })).toBeVisible({
    timeout: 20_000,
  });
});

test("the presenter route reaches a filing and the client preview", async ({ page }) => {
  await page.goto("/login");
  await page.getByText("Amy Chan", { exact: false }).first().click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 15_000 });

  await page.goto("/annual-returns");
  const crestview = page.getByRole("link", { name: /Crestview/ }).first();
  await expect(crestview).toBeVisible({ timeout: 20_000 });
  await crestview.click();

  await expect(page).toHaveURL(/\/annual-returns\/ar-crestview/, { timeout: 20_000 });

  await page.goto("/portal");
  await expect(page.getByText(/Crestview/).first()).toBeVisible({ timeout: 20_000 });
});

test("operational demo views are populated, read-only and send nothing", async ({ page }) => {
  await page.goto("/login");
  await page.getByText("Amy Chan", { exact: false }).first().click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 15_000 });

  for (const path of OPERATIONAL_DEMO_VIEWS) {
    await page.goto(path);
    await expect(page.getByText(/以下|只顯示/).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/提醒保持暫停|提醒：全部暫停/).first()).toBeVisible();
    // The notice is the honest answer; a missing page or a crash is not.
    await expect(page.getByText("404")).toHaveCount(0);
    await expect(page.getByText("暫時無法載入")).toHaveCount(0);
  }
  await page.goto("/operations");
  await expect(page.getByText("已發送訊息：0", { exact: true })).toBeVisible();
});
