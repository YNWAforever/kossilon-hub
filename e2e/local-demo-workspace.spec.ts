import { expect, test, type Locator, type Page } from "@playwright/test";

const ORIGIN = "http://127.0.0.1:5180";

type NetworkTracker = {
  external: string[];
  serverCalls: string[];
  pageErrors: string[];
};

async function installNetworkGuard(page: Page, tracker: NetworkTracker) {
  page.on("pageerror", (error) => tracker.pageErrors.push(error.message));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== ORIGIN) return;
    if (
      url.pathname.startsWith("/_serverFn") ||
      url.pathname.startsWith("/api/") ||
      !["GET", "HEAD", "OPTIONS"].includes(request.method())
    ) {
      tracker.serverCalls.push(`${request.method()} ${url.pathname}`);
    }
  });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === ORIGIN || ["blob:", "data:"].includes(url.protocol)) {
      return route.continue();
    }
    tracker.external.push(`${route.request().method()} ${url.origin}${url.pathname}`);
    return route.abort();
  });
}

async function openDemoAsAdmin(page: Page) {
  await page.goto("/login");
  await page.getByRole("button", { name: /Amy Chan/ }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "總覽", exact: true })).toBeVisible();
}

async function navigateTo(page: Page, name: string, url: RegExp): Promise<Locator> {
  const trigger = page.getByRole("button", { name: "開啟導覽選單", exact: true });
  let nav = page.getByRole("navigation", { name: "主要導覽", exact: true });
  if (await trigger.isVisible()) {
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "導覽", exact: true });
    await expect(dialog).toBeVisible();
    nav = dialog;
  }
  await expect(nav).toBeVisible();
  await nav.getByRole("link", { name, exact: true }).click();
  await expect(page).toHaveURL(url);
  return nav;
}

test("Admin reviews the local demo filters and cross-module links without production calls", async ({
  page,
}) => {
  const tracker: NetworkTracker = { external: [], serverCalls: [], pageErrors: [] };
  await installNetworkGuard(page, tracker);
  await openDemoAsAdmin(page);

  await navigateTo(page, "今日工作", /\/today(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "今日工作", exact: true })).toBeVisible();
  await expect(page.getByText(/以下是示範案件/)).toBeVisible();
  await expect(page.getByText("Crestview Logistics Limited")).toBeVisible();

  await navigateTo(page, "客戶", /\/clients(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "客戶", exact: true })).toBeVisible();
  await expect(page.getByText("Crestview Logistics Limited")).toBeVisible();
  await page.getByRole("textbox", { name: "搜尋公司名稱、CR 或 BR 號碼" }).fill("Harbour");
  await expect(page.getByText("Harbour Pixel Studio Limited")).toBeVisible();
  await expect(page.getByText("Crestview Logistics Limited")).toHaveCount(0);
  await page.getByRole("link", { name: "開啟", exact: true }).click();
  await expect(page).toHaveURL(/\/clients\/c-harbour(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "Harbour Pixel Studio Limited" })).toBeVisible();
  await expect(page.getByText("CR：DEMO-CR-1004")).toBeVisible();

  await navigateTo(page, "工作隊列", /\/work-queue(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "工作隊列", exact: true })).toBeVisible();
  await expect(page.getByText(/以下是示範工作隊列/)).toBeVisible();
  await page.getByRole("link", { name: "內部覆核周年申報", exact: true }).click();
  await expect(page).toHaveURL(/\/annual-returns\/ar-crestview(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "Crestview Logistics Limited" })).toBeVisible();

  await navigateTo(page, "工作隊列", /\/work-queue(?:\?|$)/);
  await page.getByRole("button", { name: "團隊隊列", exact: true }).click();
  await expect(page.getByText("Aurora Trading Limited")).toBeVisible();
  await page.getByPlaceholder("搜尋案件或工作類型").fill("Delta");
  await expect(page.getByText("Delta Bloom Ventures Limited")).toBeVisible();
  await expect(page.getByText("Aurora Trading Limited")).toHaveCount(0);
  await page.getByPlaceholder("搜尋案件或工作類型").fill("");
  await page.getByLabel("按 SLA 狀態篩選").selectOption("breach");
  await expect(page.getByText("Crestview Logistics Limited")).toBeVisible();
  await expect(page.getByText("Delta Bloom Ventures Limited")).toHaveCount(0);
  await page.getByLabel("按 SLA 狀態篩選").selectOption("all");

  await page.getByRole("link", { name: "準備股份轉讓文件", exact: true }).click();
  await expect(page).toHaveURL(/\/corporate-changes\/cc-aurora-share(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "公司變更申請", exact: true })).toBeVisible();
  await expect(page.getByText("Aurora Trading Limited").first()).toBeVisible();
  await expect(page.getByText("股份轉讓").first()).toBeVisible();
  await expect(page.getByText("HKD 4,500")).toBeVisible();
  await expect(page.getByText("1,000 股")).toBeVisible();
  await expect(page.getByText(/轉讓文書/)).toBeVisible();
  await expect(page.getByRole("button", { name: "完成", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "取消申請", exact: true })).toHaveCount(0);

  await navigateTo(page, "公司變更", /\/corporate-changes(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "公司變更", exact: true })).toBeVisible();
  await expect(page.getByText("Crestview Logistics Limited")).toBeVisible();
  await page.getByLabel("按公司變更類別篩選").selectOption("share_transfer");
  await expect(page.getByRole("link", { name: "Aurora Trading Limited" })).toBeVisible();
  await expect(page.getByText("Delta Bloom Ventures Limited")).toHaveCount(0);
  await page.getByLabel("按公司變更類別篩選").selectOption("all");
  await page.getByLabel("搜尋公司變更申請").fill("Harbour");
  await expect(page.getByText("Harbour Pixel Studio Limited")).toBeVisible();
  await expect(page.getByText("Crestview Logistics Limited")).toHaveCount(0);

  await navigateTo(page, "公司註冊", /\/incorporation(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "公司註冊", exact: true })).toBeVisible();
  await expect(page.getByText(/以下是示範公司註冊案件/)).toBeVisible();
  await page.getByLabel("搜尋公司註冊案件").fill("Amber");
  await expect(page.getByText("Amber Field Studio Limited")).toBeVisible();
  await expect(page.getByText("Violet Harbour Technology Limited")).toHaveCount(0);
  await page.getByRole("link", { name: "開啟", exact: true }).click();
  await expect(page).toHaveURL(/\/incorporation\/inc-amber-field(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "Amber Field Studio Limited" })).toBeVisible();
  await expect(page.getByText("可遞交", { exact: true })).toBeVisible();
  await expect(page.getByText(/NNC1/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /推進至/ })).toHaveCount(0);

  await navigateTo(page, "月表匯入", /\/imports(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "月表匯入", exact: true })).toBeVisible();
  await expect(page.getByText(/以下是示範月表預覽/)).toBeVisible();
  await page.getByRole("button", { name: /衝突/ }).click();
  await expect(page.getByText("Crestview Logistics Limited")).toBeVisible();
  await expect(page.getByText("Aurora Trading Limited")).toHaveCount(0);
  await page.getByRole("link", { name: "查看示範客戶" }).click();
  await expect(page).toHaveURL(/\/clients\/c-crestview(?:\?|$)/);
  await expect(page.getByText("這是虛構客戶資料", { exact: false })).toBeVisible();

  expect(tracker.external).toEqual([]);
  expect(tracker.serverCalls).toEqual([]);
  expect(tracker.pageErrors).toEqual([]);
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
});

test("Demo Operations and Pilot report paused reminders and zero outbound messages", async ({
  page,
}) => {
  const tracker: NetworkTracker = { external: [], serverCalls: [], pageErrors: [] };
  await installNetworkGuard(page, tracker);
  await openDemoAsAdmin(page);

  await navigateTo(page, "系統運作", /\/operations(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "系統運作", exact: true })).toBeVisible();
  await expect(page.getByText("已發送訊息：0", { exact: true })).toBeVisible();
  await expect(page.getByText("提醒：全部暫停", { exact: true })).toBeVisible();
  await expect(page.getByText(/Crestview Logistics Limited · 提醒已暫停/)).toBeVisible();

  await navigateTo(page, "試行控制中心", /\/pilot(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "試行控制中心", exact: true })).toBeVisible();
  await expect(page.getByText("示範秘書公司", { exact: true })).toBeVisible();
  await expect(page.getByText("已發送訊息：0", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("提醒：全部暫停", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("候選版本已凍結 · 未通過", { exact: true })).toBeVisible();

  expect(tracker.external).toEqual([]);
  expect(tracker.serverCalls).toEqual([]);
  expect(tracker.pageErrors).toEqual([]);
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
});
