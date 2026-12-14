import { chromium, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = new URL("../../logs/readiness-trial/", import.meta.url);
const axe = await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL });
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 940 }, offline: true });
    const errors = [];
    page.on("pageerror", (err) => {
      errors.push(err.message);
      console.error(err.message);
    });
    page.on("request", (req) => {
      if (/^https?:/.test(req.url())) errors.push("Network request");
    });
    await page.goto(new URL("index.html", root).href);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const list = page.getByRole("list", { name: "客戶工作" });
    const rows = list.locator(":scope > li");
    const filter = page.getByRole("combobox", { name: "篩選工作" });
    const box = page.getByRole("searchbox");
    const capture = async (name) => {
      await page.screenshot({ path: fileURLToPath(new URL(name + "-" + width + ".png", root)) });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await expect(
        page.getByRole("button", { name: /發送|重發|啟用|匯入|編輯|批准|掃描文件/ }),
      ).toHaveCount(0);
      const issues = await page.evaluate(async () =>
        (
          await window.axe.run(document, {
            runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
          })
        ).violations
          .filter((v) => ["critical", "serious"].includes(v.impact))
          .map((v) => [v.id, v.nodes[0].target, v.nodes[0].failureSummary]),
      );
      expect(issues).toEqual([]);
    };
    await expect(rows).toHaveCount(50);
    await expect(rows.first()).toContainText("海嶺貿易");
    await expect(rows.first()).toContainText("逾期 3 日");
    await expect(rows.first()).toContainText("NAR1");
    await expect(list.getByText("自動提醒已暫停")).toHaveCount(50);
    await page.evaluate(axe);
    await capture("portfolio");
    await button("管理報表").click();
    const reports = page.getByRole("dialog", { name: "管理報表" });
    await expect(reports).toBeVisible();
    await reports.getByLabel("報表類別").selectOption("exceptions");
    await expect(reports.getByText("海嶺貿易有限公司")).toBeVisible();
    await reports.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((a) => a.finished));
    });
    await capture("reports");
    await expect(button("下載 Excel")).toBeInViewport({ ratio: 1, timeout: 1100 });
    await expect(button("下載 PDF")).toBeInViewport({ ratio: 1, timeout: 1100 });
    for (const [label, ext] of [
      ["下載 Excel", "xlsx"],
      ["下載 PDF", "pdf"],
    ]) {
      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 15000 }),
        button(label).click(),
      ]);
      expect(download.suggestedFilename()).toContain("exceptions");
      expect(download.suggestedFilename().endsWith("." + ext)).toBe(true);
      const bytes = await readFile(await download.path());
      expect(bytes.length).toBeGreaterThan(1500);
      if (ext === "pdf") {
        const { extractText } = await import("unpdf");
        const parsed = await extractText(new Uint8Array(bytes), { mergePages: true });
        expect(parsed.totalPages).toBeGreaterThan(1);
        expect(parsed.text.replace(/\s+/g, "")).toContain("ComSecOS");
        expect(parsed.text.replace(/\s+/g, "")).toContain("海嶺貿易有限公司");
        expect(parsed.text.replace(/\s+/g, "")).toContain("示例公司098");
      } else {
        expect(bytes.subarray(0, 2).toString()).toBe("PK");
        expect(bytes.toString()).toContain("示例公司 098");
      }
      if (width === 1280)
        await download.saveAs(fileURLToPath(new URL("example-exceptions." + ext, root)));
    }
    await expect(reports.getByText(/已產生 \d+ 筆資料/)).toBeVisible();
    await button("更新報表").click();
    await expect(reports.getByText(/預覽 8 筆/)).toBeVisible();
    await expect(reports.getByRole("row")).toHaveCount(9);
    for (const kind of ["weekly", "workload", "renewals", "payments", "monthly"]) {
      await reports.getByLabel("報表類別").selectOption(kind);
      await expect(reports.getByRole("region", { name: "報表預覽" })).toBeVisible();
      await expect(button("下載 Excel")).toBeEnabled();
      await expect(button("下載 PDF")).toBeInViewport({ ratio: 1, timeout: 1500 });
    }
    await reports.getByLabel("到期月份").fill("2025-11");
    await expect(reports).toContainText("沒有符合條件的資料");
    await expect(button("下載 PDF")).toBeDisabled();
    await reports.getByLabel("報表類別").selectOption("weekly");
    await expect(button("下載 PDF")).toBeEnabled();
    // Simulate a browser that cannot rasterize a required CJK glyph.
    await page.evaluate(() => {
      const render = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (value, ...rest) {
        if (value !== "申") return render.call(this, value, ...rest);
      };
    });
    await button("下載 PDF").click();
    await expect(reports.getByRole("alert")).toContainText("字形");
    await expect(button("下載 Excel")).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(reports).toHaveCount(0);
    await expect(page.getByRole("region", { name: "管理總覽" })).toBeVisible();
    await page.getByRole("button", { name: /本月完成申報/ }).click();
    await expect(filter).toHaveValue("completed");
    await expect(rows.first()).toContainText("已完成");
    await page.getByRole("button", { name: /陳欣.*逾期 1/ }).click();
    await expect(rows).toHaveCount(1);
    await expect(filter).toHaveValue("overdue");
    await page.getByRole("button", { name: /陳欣.*26 項/ }).click();
    await expect(filter).toHaveValue("all");
    await expect(rows.first()).toContainText("陳欣");
    await button("清除負責人篩選").click();
    await filter.selectOption("overview");
    await expect(rows).toHaveCount(50);
    await expect(rows.first()).toContainText("另有 1 項需跟進");
    await page.getByRole("button", { name: /查看全部 2 項/ }).click();
    await expect(rows).toHaveCount(2);
    await expect(rows.last()).toContainText("已取消提醒");
    await expect(rows.last()).toContainText("未能確認送達");
    await expect(rows.last()).toContainText("勿重發");
    await expect(rows.last()).toContainText("註冊辦事處續期");
    await rows.last().getByRole("link").click();
    await expect(page.getByRole("heading", { name: "海嶺貿易有限公司" })).toBeVisible();
    await page.getByRole("link", { name: "返回工作列表" }).click();
    await expect(rows).toHaveCount(2);
    await button("返回全部客戶").click();
    await expect(rows).toHaveCount(50);
    await filter.selectOption("stalled");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("最後更新 2026-12-03");
    await rows.first().getByRole("link").focus();
    await page.keyboard.press("Enter");
    await page.getByRole("link", { name: "返回工作列表" }).click();
    await expect(filter).toHaveValue("stalled");
    await expect(rows).toHaveCount(1);
    await filter.selectOption("quarantine");
    await expect(rows).toHaveCount(10);
    await expect(rows.first()).toContainText("等候掃描");
    await expect(rows.first()).not.toContainText("待內部覆核");
    await capture("quarantine");
    await filter.selectOption("scanBlocked");
    await expect(rows).toHaveCount(10);
    await expect(rows.first()).toContainText("請勿開啟");
    await filter.selectOption("review");
    await expect(rows).toHaveCount(10);
    await expect(rows.first()).toContainText("覆核 1 份已收文件");
    await filter.selectOption("cancelled");
    await expect(rows).toHaveCount(11);
    await expect(rows.first()).toContainText("核對退回原因");
    await expect(rows.first()).toContainText("核對發送紀錄");
    await filter.selectOption("paused");
    await expect(rows).toHaveCount(50);
    await filter.selectOption("overview");
    await button("下一頁").click();
    await expect(rows.first()).toContainText("示例公司 051");
    await box.fill("0000052");
    await box.press("Enter");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("示例公司 052");
    await button("模擬讀取失敗").click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(rows).toHaveCount(0);
    await button("更新資料").click();
    await expect(rows.first()).toContainText("示例公司 052");
    await button("清除搜尋").click();
    await expect(rows).toHaveCount(50);
    const openFollow = () =>
      rows
        .first()
        .getByRole("button", { name: /內部跟進/ })
        .click();
    await openFollow();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("內部備註").fill("核對文件後交接");
    await dialog.getByLabel("跟進日期").fill("2026-12-13");
    await dialog.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((a) => a.finished));
    });
    await expect(dialog).toBeInViewport({ ratio: 0.95 });
    await capture("internal");
    await button("建立跟進").click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: /我的跟進 1/ }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("自動提醒已暫停");
    await expect(rows.first()).toContainText("跟進日 2026-12-13");
    await openFollow();
    await expect(dialog).toContainText("核對文件後交接");
    await dialog.getByLabel("操作").selectOption("assign");
    await dialog.getByLabel("跟進負責人").selectOption({ label: "葉明" });
    await dialog.getByLabel("內部備註").fill("請接手核對");
    await button("交接工作").click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: /待確認交接 1/ }).click();
    await expect(rows.first()).toContainText("葉明");
    await expect(rows.first()).toContainText("自動提醒已暫停");
    await page.goto(new URL("scorecard.html", root).href);
    const outcome = page.getByRole("status");
    await expect(outcome).toContainText("0 of 10");
    const seconds = page.getByRole("spinbutton");
    const reviews = page.getByRole("combobox");
    await expect(seconds).toHaveCount(10);
    await expect(reviews).toHaveCount(10);
    const timer = page.getByRole("button", { name: "Timer for Operator 1, task 1" });
    await timer.click();
    await expect(timer).toHaveText("Stop");
    await timer.click();
    await expect(timer).toHaveText("Restart");
    expect(Number(await seconds.first().inputValue())).toBeGreaterThan(0);
    for (let i = 0; i < 10; i++) {
      await seconds.nth(i).fill(i < 8 ? "30" : "31");
      await reviews.nth(i).selectOption("correct");
    }
    await expect(outcome).toContainText("Target met");
    await reviews.first().selectOption("delivery");
    await expect(outcome).toContainText("Target missed");
    await seconds.first().fill("");
    await expect(outcome).toContainText("9 of 10");
    await page.reload();
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(outcome).toContainText("0 of 10");
    await page.evaluate(axe);
    await capture("scorecard");
    expect(errors).toEqual([]);
    console.log(
      width,
      "100 companies, drill-down, keyboard, return, filters, search, paging, read failure, offline and accessibility passed",
    );
    await page.close();
  }
} finally {
  await browser.close();
}
