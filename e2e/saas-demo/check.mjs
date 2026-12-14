import { chromium, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { extractText } from "unpdf";

const root = new URL("../../logs/saas-demo/", import.meta.url);
const axe = await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL });
try {
  for (const width of [390, 1280]) {
    const failures = [];
    async function offlinePage() {
      const page = await browser.newPage({ viewport: { width, height: 940 }, offline: true });
      page.on("pageerror", (error) => failures.push(error.message));
      page.on("request", (request) => {
        if (/^https?:/.test(request.url()) || request.method() !== "GET")
          failures.push("Unexpected request");
      });
      return page;
    }
    const page = await offlinePage();
    const button = (name) => page.getByRole("button", { name, exact: true });
    async function pageFit(name) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({ path: fileURLToPath(new URL(`${name}-${width}.png`, root)) });
      await page.addScriptTag({ content: axe });
      const violations = await page.evaluate(async () =>
        (await window.axe.run({ runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] })).violations.map(
          (violation) => violation.id,
        ),
      );
      expect(violations).toEqual([]);
    }
    await page.goto(new URL("index.html", root).href);
    await expect(page.getByText(/可見 60 間示例公司/)).toBeVisible();
    await expect(button("方案與用量")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "申請試行開通" })).toHaveAttribute(
      "href",
      /request-access\?intent=pilot$/,
    );
    await pageFit("showcase");
    await button("下一頁").click();
    await expect(button("示例公司 013")).toBeVisible();
    await page.getByRole("searchbox").fill("E0000001");
    await button("示例公司 001").click();
    await expect(page.getByRole("region", { name: "示例案件" })).toContainText("沒有發送紀錄");
    await page.getByRole("searchbox").fill("");
    await button("只看例外").click();
    await expect(button("只看例外")).toHaveAttribute("aria-pressed", "true");
    await button("分派給示例職員").click();
    await expect(page.getByText("待示例職員接手")).toBeVisible();
    const role = page.getByLabel("示例身份");
    await role.selectOption("staff");
    await expect(button("管理報表")).toHaveCount(0);
    await expect(button("方案與用量")).toHaveCount(0);
    await button("確認接手").click();
    await expect(page.getByText("示例職員已接手")).toBeVisible();
    await role.selectOption("admin");
    await expect(page.getByText(/可見 100 間示例公司/)).toBeVisible();
    await button("方案與用量").click();
    const plans = page.getByRole("region", { name: "方案與用量" });
    const usage = plans.getByRole("status");
    await expect(usage).toContainText("82 / 100");
    await expect(usage).toContainText("尚餘 18 個名額");
    await plans.getByText("用量如何計算？").click();
    await expect(plans).toContainText("其中 18 間已封存");
    await expect(plans).toContainText("另有 3 間只在匯入預覽");
    const scenario = plans.getByLabel("用量情境");
    await scenario.selectOption("at");
    await expect(usage).toContainText("已達上限");
    await expect(usage).toContainText("100 / 100");
    await scenario.selectOption("over");
    await expect(usage).toContainText("活躍公司超額 8 間");
    await expect(plans.getByRole("progressbar")).toHaveAttribute("value", "100");
    await pageFit("plans");
    const plan = plans.getByLabel("比較方案");
    await plan.selectOption("professional");
    await expect(usage).toContainText("108 / 500");
    await expect(usage).toContainText("尚餘 392 個名額");
    await plan.selectOption("business");
    await expect(usage).toContainText("108 / 1,500");
    await button("體驗日常工作").click();
    await expect(button("示例公司 001")).toBeEnabled();
    await role.selectOption("manager");
    await expect(button("方案與用量")).toHaveCount(0);
    await role.selectOption("admin");
    await button("方案與用量").click();
    await expect(usage).toContainText("82 / 100");
    await button("體驗日常工作").click();
    for (const kind of ["weekly", "monthly", "workload", "renewals", "exceptions", "payments"]) {
      const exportPage = await offlinePage();
      try {
        await exportPage.goto(new URL("index.html", root).href);
        await exportPage.getByLabel("示例身份").selectOption("admin");
        await exportPage.getByRole("button", { name: "管理報表", exact: true }).click();
        const report = exportPage.getByRole("dialog", { name: "管理報表" });
        await report.getByLabel("報表類別").selectOption(kind);
        await expect(report.getByRole("region", { name: "報表預覽" })).toBeVisible();
        for (const [label, extension] of [
          ["下載 Excel", "xlsx"],
          ["下載 PDF", "pdf"],
        ]) {
          const [download] = await Promise.all([
            exportPage.waitForEvent("download", { timeout: 20000 }),
            report.getByRole("button", { name: label, exact: true }).click(),
          ]).catch(async (error) => {
            const messages = await report.getByRole("alert").allTextContents();
            messages.push(...(await report.getByRole("status").allTextContents()).filter(Boolean));
            throw new Error(
              `${width}px ${kind}.${extension} download failed (${messages.join(" · ") || "no report status"})`,
              { cause: error },
            );
          });
          expect(download.suggestedFilename()).toMatch(new RegExp(`-${kind}-.*\\.${extension}$`));
          const bytes = await readFile(await download.path());
          if (extension === "pdf") {
            const parsed = await extractText(new Uint8Array(bytes), { mergePages: true });
            expect(parsed.text.replace(/\s+/g, "")).toContain("示例資料");
          } else {
            expect(bytes.subarray(0, 2).toString()).toBe("PK");
            expect(bytes.toString()).toContain("示例資料");
          }
        }
        await exportPage.keyboard.press("Escape");
        await expect(report).toHaveCount(0);
      } finally {
        await exportPage.close();
      }
    }
    await button("演練事務所設定").click();
    await expect(button("下一步")).toBeDisabled();
    await page.getByLabel("確認示例事務所資料").check();
    await button("下一步").click();
    await page.getByLabel("確認示例團隊與角色").check();
    await button("下一步").click();
    await expect(page.getByText("已存在的公司")).toBeVisible();
    await expect(page.getByText("樣本內重複")).toBeVisible();
    await expect(page.getByText("欠缺公司名稱")).toBeVisible();
    await expect(page.getByText("申報到期日無效")).toBeVisible();
    await expect(button("下一步")).toBeDisabled();
    await pageFit("import");
    await page.getByLabel("公司名稱欄").selectOption("registration");
    await expect(page.getByRole("alert")).toContainText("不同的樣本欄");
    await page.getByLabel("公司名稱欄").selectOption("name");
    await page.getByLabel("匯入樣本").selectOption("corrected");
    await expect(page.getByText("3 筆可預覽 · 0 筆需處理")).toBeVisible();
    await button("下一步").click();
    await expect(page.getByText("所有提醒已暫停")).toBeVisible();
    await page.getByLabel("確認流程維持暫停").check();
    await button("下一步").click();
    await button("完成演練").click();
    await expect(page.getByText(/未建立事務所或匯入任何資料/)).toBeVisible();
    await pageFit("ready");
    await button("重設示範").click();
    await expect(page.getByText("未分派")).toBeVisible();
    await expect(button("方案與用量")).toHaveCount(0);
    await expect(page.getByText(/可見 60 間示例公司/)).toBeVisible();
    await button("演練事務所設定").click();
    await expect(button("下一步")).toBeDisabled();
    await page.getByLabel("確認示例事務所資料").check();
    await page.reload();
    await button("演練事務所設定").click();
    await expect(button("下一步")).toBeDisabled();
    expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
    expect(failures).toEqual([]);
    await page.close();
    console.log(
      `${width} demo roles, handover, 12 exports, import, plan usage, readiness, reset and offline checks passed`,
    );
  }
} finally {
  await browser.close();
}
