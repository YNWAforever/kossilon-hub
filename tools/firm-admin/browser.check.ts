import { chromium, expect } from "@playwright/test";
import { mkdtempSync, rmSync, readFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startConsole, buildClient } from "./server.ts";
import { bindings, type Provider } from "./model.ts";
import { recoveryWorkspaceFor, type BackupProvider } from "./backup-monitor.ts";
import type { BackupDatabase } from "./backups.ts";
import { localProvider } from "./local-provider.ts";
const postgres = process.argv.includes("--postgres") ? await localProvider() : null;
const dir = mkdtempSync(join(tmpdir(), "admin-ui-"));
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const assets = await buildClient();
let fault = true;
const run: Provider = async (step, f) => {
  if (step === "storage" && fault) {
    fault = false;
    throw Error("test interruption");
  }
  if (postgres) return postgres.run(step, f);
  return step === "verify"
    ? {
        ...bindings(f),
        activeReminders: 0,
        contacts: 0,
        outbox: 0,
        companies: 1,
        protected: true,
        dispatch: false,
        cron: false,
      }
    : undefined;
};
const digest = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const backupDatabase: BackupDatabase = {
  tables: 71,
  migrations: 56,
  ledgerSha256: digest(new TextEncoder().encode("fictional-ledger")),
  companies: 1,
  annualReturns: 1,
  contacts: 0,
  activeReminders: 0,
  outbox: 0,
};
let backupFault = !postgres;
const backupProvider: BackupProvider = postgres
  ? postgres.backups
  : {
      createBackup: async (firm) => {
        const inventory = new TextEncoder().encode(
          JSON.stringify({
            objects: [
              {
                path: "owner",
                content: firm.id,
                sha256: digest(new TextEncoder().encode(firm.id)),
              },
            ],
          }),
        );
        return {
          archive: new TextEncoder().encode("PGDMP-fictional-local-archive"),
          storage: inventory,
          database: backupDatabase,
        };
      },
      verifyBackup: async (_firm, snapshot, archive, storage) => {
        if (backupFault) {
          backupFault = false;
          throw Error("fictional restore interruption");
        }
        return {
          archiveSha256: digest(archive),
          storageSha256: digest(storage),
          database: snapshot.database!,
          recoveryWorkspace: recoveryWorkspaceFor(snapshot.id),
        };
      },
    };
const browser = await chromium.launch();
const app = await startConsole(dir, run, assets, backupProvider);
const failures: string[] = [];
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(25000);
  page.on("pageerror", () => failures.push("browser error"));
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin !== new URL(app.url).origin) {
      failures.push("external request");
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(app.url);
  await expect(page.getByRole("heading", { name: "事務所管理" })).toBeVisible();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const add = async (firm: string) => {
    await button("新增事務所").click();
    await page.getByLabel("示例事務所").selectOption(firm);
    await page
      .getByRole("dialog", { name: "開通示例工作空間" })
      .locator("select[name=plan]")
      .selectOption("professional");
    await button("確認開通").click();
  };
  await button("新增事務所").click();
  await button("取消").click();
  await expect(page.getByText("尚未開通事務所")).toBeVisible();
  await add("alpha");
  await expect(button("重試此步驟")).toBeVisible({ timeout: postgres ? 150000 : 10000 });
  await page.reload();
  await button("重試此步驟").click();
  const details = page.getByRole("region", { name: "工作空間詳情" });
  await expect(details).toContainText("5 / 5", { timeout: postgres ? 150000 : 10000 });
  await add("beta");
  await expect(details).toContainText("星港企業服務");
  await expect(details).toContainText("5 / 5", { timeout: postgres ? 150000 : 10000 });
  const betaSubscription = details.getByRole("region", { name: "訂閱與用量" });
  await expect(betaSubscription).toContainText("試用中");
  await expect(betaSubscription).toContainText("1 / 500");
  await button("取消訂閱").click();
  const cancelDialog = page.getByRole("dialog", { name: "取消示例訂閱？" });
  await expect(cancelDialog).toContainText("取消後不可再啟用、恢復或變更方案");
  await cancelDialog.getByRole("button", { name: "確認取消", exact: true }).click();
  await expect(betaSubscription).toContainText("已取消");
  await expect(betaSubscription).toContainText("訂閱已取消");
  await expect(betaSubscription.getByRole("button", { name: "恢復訂閱", exact: true })).toHaveCount(
    0,
  );
  await expect(betaSubscription.getByRole("button", { name: "變更方案", exact: true })).toHaveCount(
    0,
  );
  await page.reload();
  await page.getByRole("button", { name: /星港企業服務/ }).click();
  await expect(details.getByRole("region", { name: "訂閱與用量" })).toContainText("已取消");
  await expect(details.getByRole("region", { name: "備份與復原監控" })).toContainText("尚未建立");
  await expect(details).toContainText("隔離檢查通過");
  await expect(details).toContainText("5 / 5");
  await page.getByRole("button", { name: /青嶼秘書事務所/ }).click();
  const subscription = details.getByRole("region", { name: "訂閱與用量" });
  await expect(subscription).toContainText("試用中");
  await expect(subscription).toContainText("1 / 500");
  await expect(subscription.getByRole("progressbar", { name: "方案公司用量" })).toHaveAttribute(
    "value",
    "1",
  );
  await expect(subscription.getByRole("progressbar", { name: "方案公司用量" })).toHaveAttribute(
    "max",
    "500",
  );
  await expect(subscription).toContainText("政策允許新增");
  await button("啟用示例訂閱").click();
  await expect(subscription).toContainText("已由平台管理員在本機啟用");
  await button("暫停訂閱").click();
  const suspendDialog = page.getByRole("dialog", { name: "暫停示例訂閱？" });
  await expect(suspendDialog).toContainText("提醒保持暫停");
  await suspendDialog.getByRole("button", { name: "確認暫停", exact: true }).click();
  await expect(subscription).toContainText("新增公司容量已暫停");
  await expect(subscription).toContainText("恢復後才可新增公司");
  await page.reload();
  await expect(details.getByRole("region", { name: "訂閱與用量" })).toContainText("已暫停");
  await button("恢復訂閱").click();
  await expect(subscription).toContainText("已由平台管理員在本機啟用");
  await subscription.getByLabel("目標方案").selectOption("business");
  await button("變更方案").click();
  const upgradeDialog = page.getByRole("dialog", { name: "確認升級方案" });
  await expect(upgradeDialog).toContainText("由 Professional 改為 Business");
  await upgradeDialog.getByRole("button", { name: "確認變更", exact: true }).click();
  await expect(subscription).toContainText("1 / 1,500");
  await expect(subscription).toContainText("尚餘 1,499 間");
  await subscription.getByLabel("目標方案").selectOption("starter");
  await button("變更方案").click();
  const downgradeDialog = page.getByRole("dialog", { name: "確認降級方案" });
  await expect(downgradeDialog).toContainText("已核實用量 1");
  await downgradeDialog.getByRole("button", { name: "確認變更", exact: true }).click();
  await expect(subscription).toContainText("1 / 100");
  await subscription.getByLabel("目標方案").selectOption("professional");
  await button("變更方案").click();
  await page
    .getByRole("dialog", { name: "確認升級方案" })
    .getByRole("button", { name: "確認變更", exact: true })
    .click();
  await expect(subscription).toContainText("1 / 500");
  await subscription.getByText("訂閱紀錄 · 7").click();
  await expect(subscription).toContainText("改為");
  await expect(subscription).toContainText("由平台管理員在本機啟用");
  const backupRegion = details.getByRole("region", { name: "備份與復原監控" });
  await expect(backupRegion).toContainText("尚未備份");
  await backupRegion.getByRole("button", { name: "建立備份", exact: true }).click();
  await expect(backupRegion).toContainText("待驗證", { timeout: postgres ? 150000 : 10000 });
  await expect(backupRegion).toContainText("71 張表");
  await expect(backupRegion).toContainText("56 項");
  await expect(backupRegion).toContainText("1 個哨兵");
  await expect(backupRegion).toContainText("SHA-256");
  await backupRegion.getByRole("button", { name: "驗證復原", exact: true }).click();
  if (!postgres) {
    await expect(backupRegion).toContainText("最近一次備份或還原驗證未完成", { timeout: 10000 });
    await expect(backupRegion.getByRole("button", { name: "重試驗證", exact: true })).toBeVisible();
    await backupRegion.getByRole("button", { name: "重試驗證", exact: true }).click();
  }
  await expect(backupRegion).toContainText("驗證最新", { timeout: postgres ? 150000 : 10000 });
  await expect(backupRegion).toContainText("獨立還原、校驗碼、遷移紀錄及文件清單相符");
  await expect(backupRegion).toContainText("上次成功還原驗證");
  await page.reload();
  await page.getByRole("button", { name: /青嶼秘書事務所/ }).click();
  const savedBackup = details.getByRole("region", { name: "備份與復原監控" });
  await expect(savedBackup).toContainText("驗證最新");
  await expect(savedBackup).toContainText("備份紀錄 · 1");
  await savedBackup.getByText("備份紀錄 · 1").click();
  await expect(savedBackup).toContainText("還原驗證通過");
  await page.getByRole("searchbox").fill("alpha");
  await expect(page.getByRole("region", { name: "事務所名冊" })).not.toContainText("星港企業服務");
  await page.getByRole("searchbox").fill("absent");
  await expect(page.getByText("沒有相符的事務所")).toBeVisible();
  await button("清除篩選").click();
  await page.getByLabel("篩選狀態").selectOption("blocked");
  await expect(page.getByText("沒有相符的事務所")).toBeVisible();
  await button("清除篩選").click();
  await page.getByRole("button", { name: /青嶼秘書事務所/ }).click();
  await button("重新核實").click();
  await expect(details).toContainText("第 3 次", { timeout: postgres ? 150000 : 10000 });
  await expect(details).toContainText("5 / 5", { timeout: postgres ? 150000 : 10000 });
  await expect(details).toContainText("Professional");
  await expect(details).toContainText("提醒已暫停");
  await page.evaluate(axe);
  mkdirSync("logs/e5-check", { recursive: true });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 940 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: `logs/e5-check/dashboard-${width}.png`, fullPage: true });
    const issues = await page.evaluate(async () =>
      (
        await (window as unknown as { axe: typeof import("axe-core") }).axe.run({
          runOnly: ["wcag2a", "wcag2aa", "wcag21aa"],
        })
      ).violations.map((v) => [v.id, v.nodes.slice(0, 3).map((n) => n.target)]),
    );
    expect(issues).toEqual([]);
  }
  expect(failures).toEqual([]);
  console.log(
    "Dashboard passed. Provisioning retry, subscription lifecycle, plan changes, backup verification and monitoring, reload, filters, mobile, desktop and WCAG checks.",
  );
} finally {
  await browser.close();
  const records = await app.close();
  if (postgres) for (const f of records) await postgres.dispose(f);
  rmSync(dir, { recursive: true, force: true });
}
