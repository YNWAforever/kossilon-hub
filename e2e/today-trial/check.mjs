// Run after build.mjs. The trial has no HTTP server or provider dependencies.
import { chromium, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../../logs/today-trial/", import.meta.url);
const pageUrl = new URL("index.html", root);
const axe = await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL });
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, offline: true });
    const errors = [];
    page.on("pageerror", (error) => {
      console.error(error.message);
      errors.push(error.message);
    });
    page.on("request", (request) => {
      if (/^https?:/.test(request.url())) errors.push("Unexpected HTTP request");
    });
    await page.goto(pageUrl.href);
    const list = page.getByRole("list", { name: "周年申報追件" });
    const rows = list.locator(":scope > li");
    await expect(rows).toHaveCount(50);
    const first = rows.first();
    await expect(first).toContainText("沒有主要聯絡人");
    await expect(first).toContainText("欠缺已簽署的 NAR1");
    await expect(list).toContainText("符合電郵提醒條件");
    await expect(list).toContainText("文件已退回 · 需人手跟進");
    await expect(list).toContainText("本次沒有自動提醒");
    await expect(list).toContainText("歷史匯入");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: fileURLToPath(new URL(`today-${width}.png`, root)) });
    const disclosure = first.locator("summary");
    await disclosure.focus();
    await page.keyboard.press("Enter");
    await expect(first.getByText("欠缺董事、成員確認書")).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(first.getByRole("link")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: /海嶺貿易/ })).toBeVisible();
    await expect(page.getByText("沒有主要聯絡人")).toBeVisible();
    await page.getByRole("link", { name: "返回今日工作" }).click();
    await page.getByRole("button", { name: "下一頁工作" }).click();
    await expect(rows).toHaveCount(50);
    await expect(first).toContainText("051");
    const search = page.getByLabel("搜尋今日工作");
    await search.fill("052");
    await expect(rows).toHaveCount(1);
    await first.getByRole("link").click();
    await page.getByRole("link", { name: "返回今日工作" }).click();
    await expect(search).toHaveValue("052");
    await expect(rows).toHaveCount(1);
    await page.getByRole("button", { name: "模擬預覽失敗" }).click();
    await expect(page.getByText("提醒狀態未能確認")).toBeVisible();
    await expect(first.getByRole("link")).toBeVisible();
    await page.getByRole("button", { name: "重試提醒預覽" }).click();
    await expect(first).toContainText("文件已退回");
    await search.fill("");
    await expect(rows).toHaveCount(50);
    for (const task of [1, 2, 3, 4, 6]) {
      const complexity = [];
      for (const group of ["A", "B"]) {
        await search.fill(group + task);
        await expect(rows).toHaveCount(5);
        const wanted = (group === "A" ? 0 : 50) + task;
        await expect(first).toContainText(String(wanted).padStart(3, "0"));
        const dates = await rows.locator("time").allTextContents();
        expect(dates[0] < dates[1]).toBe(true);
        complexity.push(await first.locator("summary").allTextContents());
      }
      expect(complexity[0]).toEqual(complexity[1]);
    }
    await page.evaluate(axe);
    const issues = await page.evaluate(async () =>
      (
        await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } })
      ).violations
        .filter((v) => ["critical", "serious"].includes(v.impact))
        .map((v) => [v.id, v.nodes[0].target]),
    );
    expect(issues).toEqual([]);
    expect(errors).toEqual([]);
    console.log(`PASS ${width}px · navigation, evidence, retry, reflow, accessibility, no HTTP`);
    await page.close();
  }
  if (process.argv.includes("--baseline")) {
    const page = await browser.newPage({ offline: true });
    await page.goto(new URL("before.html", root).href);
    await expect(page.getByText("原版演練")).toBeVisible();
    await expect(page.getByText("查看阻礙事項").first()).toBeVisible();
    await expect(page.getByText("沒有主要聯絡人")).toHaveCount(0);
    await page.getByRole("link", { name: "開啟案件" }).first().click();
    await expect(page.getByText("沒有主要聯絡人")).toBeVisible();
    await page.getByRole("link", { name: "返回今日工作" }).click();
    await page.getByRole("button", { name: "模擬預覽失敗" }).click();
    await page.getByRole("link", { name: "開啟案件" }).first().click();
    await expect(page.getByText("提醒狀態未能確認")).toBeVisible();
    await page.close();
    console.log("PASS original Today view and separate case reference");
  }
} finally {
  await browser.close();
}
