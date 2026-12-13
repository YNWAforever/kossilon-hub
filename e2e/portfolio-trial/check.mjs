import { chromium, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../../logs/portfolio-trial/", import.meta.url);
const axe = await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL });
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, offline: true });
    const errors = [];
    page.on("pageerror", (error) => {
      errors.push(error.message);
      console.error(error.message);
    });
    page.on("request", (request) => {
      if (/^https?:/.test(request.url())) errors.push("Unexpected request");
    });
    await page.goto(new URL("index.html", root).href);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const check = async (phase) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: fileURLToPath(new URL(phase + "-" + width + ".png", root)),
        fullPage: true,
      });
      const issues = await page.evaluate(async () =>
        (
          await window.axe.run(document, {
            runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
          })
        ).violations
          .filter((v) => ["critical", "serious"].includes(v.impact))
          .map((v) => [v.id, v.nodes[0].target]),
      );
      expect(issues).toEqual([]);
    };
    await page.evaluate(axe);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: "下載 Excel 範本" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("Primary-contacts.xlsx");
    expect(await readFile(await download.path())).toEqual(
      await readFile(
        new URL("../../src/features/portfolio/primary-contacts.xlsx", import.meta.url),
      ),
    );
    await button("預覽聯絡人").click();
    await expect(page.getByText("1 行可匯入 · 4 行待處理")).toBeVisible();
    await expect(page.getByRole("checkbox")).toHaveCount(1);
    await page.getByRole("checkbox").focus();
    await page.keyboard.press("Space");
    await check("import");
    await button("確認匯入 1 位聯絡人").click();
    await page.getByRole("link", { name: "海嶺貿易有限公司" }).click();
    await expect(page.getByText("自動提醒已暫停")).toBeVisible();
    await button("預覽啟用").click();
    await expect(page.getByText(/下一輪符合條件/)).toBeVisible();
    await expect(button("啟用此公司提醒")).toBeDisabled();
    await page.getByRole("checkbox").check();
    await check("preview");
    await page.keyboard.press("Tab");
    await expect(button("啟用此公司提醒")).toBeFocused();
    await page.keyboard.press("Enter");
    await button("暫停提醒").click();
    await button("預覽啟用").click();
    await page.getByRole("checkbox").check();
    await button("啟用此公司提醒").click();
    await expect(page.getByText("自動提醒已啟用")).toBeVisible();
    await button("模擬更換主要聯絡人").click();
    await expect(page.getByText("自動提醒已暫停")).toBeVisible();
    await button("預覽啟用").click();
    await expect(page.getByText(/收件人.*change@example.test/)).toBeVisible();
    await expect(button("啟用此公司提醒")).toBeDisabled();
    expect(errors).toEqual([]);
    await page.close();
    console.log(
      width,
      "offline import, review, keyboard, pause, replacement and accessibility passed",
    );
  }
} finally {
  await browser.close();
}
