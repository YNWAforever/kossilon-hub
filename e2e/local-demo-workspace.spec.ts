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
  await expect(page).toHaveURL(/\/today(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "主頁", exact: true })).toBeVisible();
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
  const tools = nav.locator("details").first();
  if ((await tools.count()) > 0 && !(await tools.evaluate((element) => element.open))) {
    await tools.locator("summary").click();
  }
  await nav.getByRole("link", { name, exact: true }).click();
  await expect(page).toHaveURL(url);
  return nav;
}

test("Phase J1 simplifies the action home, company workspace and primary navigation on desktop and mobile", async ({
  page,
}, info) => {
  const tracker: NetworkTracker = { external: [], serverCalls: [], pageErrors: [] };
  await installNetworkGuard(page, tracker);
  await openDemoAsAdmin(page);

  const mobile = info.project.name === "mobile390";
  if (mobile) {
    await page.getByRole("button", { name: "開啟導覽選單", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "導覽", exact: true })).toBeVisible();
  }
  const nav = page.getByRole("navigation", { name: "主要導覽", exact: true });
  await expect(nav.getByRole("link")).toHaveCount(4);
  expect(await nav.getByRole("link").allTextContents()).toEqual(["主頁", "客戶", "工作", "管理"]);
  const tools = nav.locator("details").first();
  expect(await tools.evaluate((element) => element.open)).toBe(false);
  await tools.locator("summary").click();
  expect(await tools.evaluate((element) => element.open)).toBe(true);
  await expect(nav.getByRole("link", { name: "周年申報", exact: true })).toBeVisible();
  if (mobile) {
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "導覽", exact: true })).not.toBeVisible();
  }

  await expect(page.getByRole("heading", { level: 1, name: "主頁", exact: true })).toBeVisible();
  await expect(page.getByText(/所有提醒保持暫停/)).toBeVisible();
  expect(await page.getByRole("tab").allTextContents()).toEqual([
    "今天需要你",
    "等待客戶",
    "可準備交件",
    "需要管理層",
  ]);
  await expect(page.getByRole("tab", { name: "今天需要你", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const cards = page.locator("main article");
  expect(await cards.count()).toBeGreaterThan(0);
  for (let index = 0; index < (await cards.count()); index += 1) {
    await expect(cards.nth(index).locator("a.bg-primary")).toHaveCount(1);
  }
  const advanced = page.locator("main > details").first();
  expect(await advanced.evaluate((element) => (element as HTMLDetailsElement).open)).toBe(false);
  await advanced.locator("summary").click();
  expect(await advanced.evaluate((element) => (element as HTMLDetailsElement).open)).toBe(true);

  const initialTab = page.getByRole("tab", { name: "今天需要你", exact: true });
  await initialTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "等待客戶", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("tab", { name: "今天需要你", exact: true }).click();

  const crestview = page.getByRole("article", { name: /Crestview Logistics Limited/ }).first();
  await expect(crestview.getByRole("link", { name: "開始覆核", exact: true })).toBeVisible();
  await crestview.getByRole("link", { name: "公司檔案", exact: true }).click();
  await expect(page).toHaveURL(/\/clients\/c-crestview(?:\?|$)/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Crestview Logistics Limited" }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "下一步" })).toContainText(/下一步/);
  expect(await page.getByRole("tab").allTextContents()).toEqual([
    "概覽",
    "周年申報",
    "文件",
    "付款",
    "公司變更",
    "歷史",
  ]);
  await page.getByRole("tab", { name: "文件", exact: true }).click();
  await expect(page.getByText("Signed NAR1", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "公司變更", exact: true }).click();
  await expect(page.getByText(/更改註冊辦事處地址/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
  expect(tracker.external).toEqual([]);
  expect(tracker.serverCalls).toEqual([]);
  expect(tracker.pageErrors).toEqual([]);
});

test("Phase J2 keeps guided case workspaces read-only with accessible focused tabs on desktop and mobile", async ({
  page,
}) => {
  const tracker: NetworkTracker = { external: [], serverCalls: [], pageErrors: [] };
  await installNetworkGuard(page, tracker);
  await openDemoAsAdmin(page);

  // Company workspace -> annual-return case keeps the nested company context.
  const crestview = page.getByRole("article", { name: /Crestview Logistics Limited/ }).first();
  await crestview.getByRole("link", { name: "公司檔案", exact: true }).click();
  await expect(page).toHaveURL(/\/clients\/c-crestview(?:\?|$)/);
  await page.getByRole("tab", { name: "周年申報", exact: true }).click();
  await page.getByRole("link", { name: "開啟周年申報案件", exact: true }).click();
  await expect(page).toHaveURL(/\/annual-returns\/ar-crestview\?returnTo=/);
  const main = page.getByRole("main");
  await expect(
    main.getByRole("heading", { level: 1, name: "Crestview Logistics Limited", exact: true }),
  ).toBeVisible();
  const nextStep = main.getByRole("region", { name: "下一步", exact: true });
  await expect(nextStep).toContainText("收集及核對文件");
  await expect(nextStep).toContainText("確認付款");
  await expect(nextStep).toContainText("準備及批准套件");
  await expect(nextStep).toContainText("接納回條");
  const annualBack = main.getByRole("link", { name: "返回客戶", exact: true });
  await expect(annualBack).toHaveAttribute("href", /^\/clients\/c-crestview\?returnTo=/);
  await expect(annualBack).toHaveAttribute("href", "/clients/c-crestview?returnTo=%2Ftoday");

  const workTab = page.getByRole("tab", { name: "現在要做", exact: true });
  await workTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "客戶及時間線", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(main.getByText("客戶入口活動", { exact: true })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(workTab).toHaveAttribute("aria-selected", "true");
  await expect(main.getByText("阻礙事項", { exact: true })).toBeVisible();
  expect(await main.locator('button:not([role="tab"]), select').count()).toBeGreaterThan(10);
  await expect(main.locator('button:not([role="tab"]):enabled, select:enabled')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  await annualBack.click();
  await expect(page).toHaveURL(/\/clients\/c-crestview(?:\?|$)/);
  await expect(page.getByRole("link", { name: "返回主頁", exact: true })).toHaveAttribute(
    "href",
    "/today",
  );

  // Work queue -> corporate-change case keeps the exact return path and inline review details.
  await navigateTo(page, "工作", /\/work-queue(?:\?|$)/);
  await page.getByRole("button", { name: "團隊隊列", exact: true }).click();
  await page.getByRole("link", { name: "準備股份轉讓文件", exact: true }).click();
  await expect(page).toHaveURL(/\/corporate-changes\/cc-aurora-share\?returnTo=/);
  await expect(page.getByRole("heading", { level: 1, name: "公司變更申請" })).toBeVisible();
  const changeNext = page.getByRole("region", { name: "下一步", exact: true });
  await expect(changeNext).toContainText("核對所需文件");
  const changeBack = page.getByRole("main").getByRole("link", { name: "返回工作", exact: true });
  const changeBackUrl = new URL((await changeBack.getAttribute("href"))!, ORIGIN);
  expect(changeBackUrl.pathname).toBe("/work-queue");
  expect(changeBackUrl.searchParams.get("view")).toBe("team");
  expect(changeBackUrl.searchParams.get("group")).toBe("all");
  const changeWorkTab = page.getByRole("tab", { name: "現在要做", exact: true });
  await changeWorkTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "申請資料", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByText("Pacific Demo Holdings Limited", { exact: true })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(changeWorkTab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "完成", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "取消申請", exact: true })).toHaveCount(0);
  expect(
    await page
      .getByRole("main")
      .locator('button:not([role="tab"]):enabled, select:enabled')
      .count(),
  ).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  // Corporate registry list -> incorporation case, read-only with focused tabs.
  await navigateTo(page, "公司註冊", /\/incorporation(?:\?|$)/);
  await page.getByLabel("搜尋公司註冊案件").fill("Amber");
  await page.getByRole("link", { name: "開啟", exact: true }).click();
  await expect(page).toHaveURL(/\/incorporation\/inc-amber-field\?returnTo=/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Amber Field Studio Limited" }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "下一步", exact: true })).toContainText(
    "推進至「已遞交公司註冊處」",
  );
  await expect(
    page.getByRole("main").getByRole("link", { name: "返回公司註冊", exact: true }),
  ).toHaveAttribute("href", "/incorporation");
  const incorporationWorkTab = page.getByRole("tab", { name: "現在要做", exact: true });
  await incorporationWorkTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "案件資料", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByText("HK$10,000", { exact: true })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(incorporationWorkTab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: /推進至/ })).toHaveCount(0);
  expect(
    await page
      .getByRole("main")
      .locator('button:not([role="tab"]):enabled, select:enabled')
      .count(),
  ).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  expect(tracker.external).toEqual([]);
  expect(tracker.serverCalls).toEqual([]);
  expect(tracker.pageErrors).toEqual([]);
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
});

test("Phase J3 provides unified quick search with keyboard access, context resume and session-scoped recents", async ({
  page,
}, info) => {
  const tracker: NetworkTracker = { external: [], serverCalls: [], pageErrors: [] };
  await installNetworkGuard(page, tracker);
  await openDemoAsAdmin(page);
  const mobile = info.project.name === "mobile390";
  const quickSearch = page.getByRole("dialog", { name: "快速搜尋", exact: true });

  // Trigger opens the dialog and focuses the combobox; Escape closes; Ctrl+K reopens it.
  await expect(page.locator('button[aria-label="快速搜尋"]:visible')).toHaveCount(1);
  await page.locator('button[aria-label="快速搜尋"]:visible').click();
  await expect(quickSearch).toBeVisible();
  const input = quickSearch.getByRole("combobox", { name: "搜尋公司、案件或文件" });
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(quickSearch).not.toBeVisible();

  await page.keyboard.press("Control+K");
  await expect(quickSearch).toBeVisible();
  await expect(input).toBeFocused();
  await input.fill("Aurora");
  await expect(quickSearch.locator('[role="option"][data-kind="company"]')).toContainText(
    "Aurora Trading Limited",
  );
  await expect(quickSearch.locator('[role="option"][data-kind="company"]')).toContainText(
    "Mandy Lee",
  );
  await expect(quickSearch.locator('[role="option"][data-kind="company"]')).toContainText("有效");
  await expect(quickSearch.locator('[role="option"][data-kind="company"]')).toContainText("到期日");
  await expect(quickSearch.locator('[role="option"][data-kind="company"]')).toContainText("下一步");
  await expect(quickSearch.locator('[role="option"][data-kind="annual-return"]')).toContainText(
    "Aurora Trading Limited",
  );
  const corporateOption = quickSearch.locator('[role="option"][data-kind="corporate-change"]');
  await expect(corporateOption).toContainText("股份轉讓");
  await expect(corporateOption).toContainText("Amy Chan");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  // Active-descendant keyboard movement stays on the listbox options.
  // The first result is highlighted without an arrow key.
  await expect(input).toHaveAttribute("aria-activedescendant", "quick-search-option-0");
  await input.press("ArrowDown");
  await expect(input).toHaveAttribute("aria-activedescendant", "quick-search-option-1");
  await input.press("ArrowUp");
  await expect(input).toHaveAttribute("aria-activedescendant", "quick-search-option-0");
  await page.keyboard.press("Escape");
  await expect(quickSearch).not.toBeVisible();

  // Select a company from Today, then use quick search inside that company to open its filing case.
  await page.keyboard.press("Control+K");
  await expect(quickSearch).toBeVisible();
  const reopenedInput = quickSearch.getByRole("combobox", { name: "搜尋公司、案件或文件" });
  await reopenedInput.fill("Crestview");
  await expect(quickSearch.locator('[role="option"][data-kind="company"]')).toBeVisible();
  await quickSearch.locator('[role="option"][data-kind="company"]').click();
  await expect(page).toHaveURL(/\/clients\/c-crestview\?returnTo=%2Ftoday/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Crestview Logistics Limited", exact: true }),
  ).toBeVisible();
  await expect(quickSearch).not.toBeVisible();

  await page.keyboard.press("Control+K");
  await expect(quickSearch).toBeVisible();
  const companySearchInput = quickSearch.getByRole("combobox", {
    name: "搜尋公司、案件或文件",
  });
  await companySearchInput.fill("Crestview");
  await quickSearch.locator('[role="option"][data-kind="annual-return"]').click();
  await expect(page).toHaveURL(/\/annual-returns\/ar-crestview\?returnTo=/);
  await page.getByRole("link", { name: "返回客戶", exact: true }).click();
  await expect(page).toHaveURL(/\/clients\/c-crestview\?returnTo=%2Ftoday/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Crestview Logistics Limited", exact: true }),
  ).toBeVisible();

  // Recent items are route identifiers only, resolve back to names and resume the case.
  await page.locator('button[aria-label="快速搜尋"]:visible').click();
  await expect(quickSearch).toBeVisible();
  await expect(quickSearch.getByText("最近開啟", { exact: true })).toBeVisible();
  const recentAnnual = quickSearch.locator('[role="option"][data-kind="annual-return"]');
  await expect(recentAnnual).toContainText("Crestview Logistics Limited");
  const recentCompany = quickSearch.locator('[role="option"][data-kind="company"]');
  await expect(recentCompany).toContainText("Crestview Logistics Limited");
  const storedRecents = await page.evaluate(() => {
    const key = Object.keys(window.sessionStorage).find((candidate) =>
      candidate.startsWith("kossilon.quick-search.recents.v1:"),
    );
    return key ? JSON.parse(window.sessionStorage.getItem(key) ?? "[]") : [];
  });
  expect(Array.isArray(storedRecents)).toBe(true);
  expect(storedRecents.length).toBeGreaterThanOrEqual(2);
  for (const entry of storedRecents) expect(Object.keys(entry).sort()).toEqual(["id", "kind"]);
  expect(JSON.stringify(storedRecents)).not.toContain("Crestview");

  await recentAnnual.click();
  await expect(page).toHaveURL(/\/annual-returns\/ar-crestview\?returnTo=/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Crestview Logistics Limited", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "返回客戶", exact: true }).click();
  await expect(page).toHaveURL(/\/clients\/c-crestview\?returnTo=%2Ftoday/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Crestview Logistics Limited", exact: true }),
  ).toBeVisible();

  // Signing out clears this identity's recents.
  if (mobile) {
    await page.getByRole("button", { name: "開啟導覽選單", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "導覽", exact: true })).toBeVisible();
  }
  await page.locator('button[aria-label="登出"]:visible').click();
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  const remainingRecentKeys = await page.evaluate(() =>
    Object.keys(window.sessionStorage).filter((key) =>
      key.startsWith("kossilon.quick-search.recents.v1:"),
    ),
  );
  expect(remainingRecentKeys).toEqual([]);

  expect(tracker.external).toEqual([]);
  expect(tracker.serverCalls).toEqual([]);
  expect(tracker.pageErrors).toEqual([]);
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
});

test("Phase J4 guides work queue triage, filters, workload and case return context on desktop and mobile", async ({
  page,
}) => {
  const tracker: NetworkTracker = { external: [], serverCalls: [], pageErrors: [] };
  await installNetworkGuard(page, tracker);
  await openDemoAsAdmin(page);
  await navigateTo(page, "工作", /\/work-queue(?:\?|$)/);

  await expect(page.getByRole("heading", { level: 1, name: "工作", exact: true })).toBeVisible();
  const triage = page.getByRole("region", { name: "團隊分流", exact: true });
  await expect(triage).toBeVisible();
  await expect(triage.getByRole("button", { name: /未分配/ })).toHaveAttribute(
    "aria-pressed",
    "false",
  );

  await page.getByRole("button", { name: "團隊隊列", exact: true }).click();
  await expect(page).toHaveURL(/view=team/);
  for (const label of ["收據或回件異常", "已逾時", "未分配", "等客戶回覆", "公司內部跟進"])
    await expect(page.getByRole("heading", { level: 2, name: label, exact: true })).toBeVisible();
  await expect(page.getByText(/此示範頁共 7 項 · 未分配 1 項/)).toBeVisible();

  await triage.getByRole("button", { name: /等客戶回覆/ }).click();
  await expect(page).toHaveURL(/group=client_waiting/);
  await expect(
    page.getByRole("link", { name: "追收更新重要控制人登記冊", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Crestview Logistics Limited")).toHaveCount(0);
  await expect(page.getByText("分流：等客戶回覆", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "目前分流工作量摘要", exact: true })).toBeVisible();

  const advanced = page.locator("details").filter({ hasText: "進階篩選" });
  await expect(advanced).toHaveCount(1);
  expect(await advanced.evaluate((element) => (element as HTMLDetailsElement).open)).toBe(false);
  await advanced.locator("summary").click();
  expect(await advanced.evaluate((element) => (element as HTMLDetailsElement).open)).toBe(true);
  await page.getByLabel("按優先次序篩選").selectOption("high");
  await expect(page.getByText("優先次序：高", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "重設篩選", exact: true }).click();
  await expect(page.getByText("優先次序：高", { exact: true })).toHaveCount(0);
  await expect(page.getByText("分流：等客戶回覆", { exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/view=team/);

  await triage.getByRole("button", { name: /等客戶回覆/ }).click();
  if (!(await advanced.evaluate((element) => (element as HTMLDetailsElement).open)))
    await advanced.locator("summary").click();
  await page.getByLabel("按工作類型篩選").selectOption("annual_return_case");
  await page.getByLabel("按 SLA 狀態篩選").selectOption("warning");
  await page.getByLabel("按優先次序篩選").selectOption("high");
  await page.getByLabel("按狀態篩選").selectOption("open");
  await page.getByPlaceholder("搜尋案件或工作類型").fill("Delta");
  await expect(page.getByText("搜尋：Delta", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: "追收更新重要控制人登記冊", exact: true }).click();
  await expect(page).toHaveURL(/\/annual-returns\/ar-delta\?returnTo=/);
  const back = page.getByRole("main").getByRole("link", { name: "返回工作", exact: true });
  const backHref = await back.getAttribute("href");
  expect(backHref).toBeTruthy();
  const returnUrl = new URL(backHref!, ORIGIN);
  expect(returnUrl.pathname).toBe("/work-queue");
  expect(returnUrl.searchParams.get("view")).toBe("team");
  expect(returnUrl.searchParams.get("group")).toBe("client_waiting");
  expect(returnUrl.searchParams.get("workType")).toBe("annual_return_case");
  expect(returnUrl.searchParams.get("sla")).toBe("warning");
  expect(returnUrl.searchParams.get("priority")).toBe("high");
  expect(returnUrl.searchParams.get("status")).toBe("open");
  expect(returnUrl.searchParams.get("q")).toBe("Delta");

  await back.click();
  await expect(page).toHaveURL(/group=client_waiting/);
  await expect(page.getByPlaceholder("搜尋案件或工作類型")).toHaveValue("Delta");
  await expect(page.getByText("分流：等客戶回覆", { exact: true })).toBeVisible();
  await expect(triage.getByRole("button", { name: /等客戶回覆/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    page.getByRole("link", { name: "追收更新重要控制人登記冊", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  expect(tracker.external).toEqual([]);
  expect(tracker.serverCalls).toEqual([]);
  expect(tracker.pageErrors).toEqual([]);
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
});

test("Admin reviews the local demo filters and cross-module links without production calls", async ({
  page,
}) => {
  const tracker: NetworkTracker = { external: [], serverCalls: [], pageErrors: [] };
  await installNetworkGuard(page, tracker);
  await openDemoAsAdmin(page);

  await expect(page.getByText(/所有提醒保持暫停/)).toBeVisible();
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
  await expect(page.getByText("CR DEMO-CR-1004 · BR DEMO-BR-1004")).toBeVisible();

  await navigateTo(page, "工作", /\/work-queue(?:\?|$)/);
  await expect(page.getByRole("heading", { level: 1, name: "工作", exact: true })).toBeVisible();
  await expect(page.getByText(/以下是示範工作隊列/)).toBeVisible();
  await page.getByRole("link", { name: "內部覆核周年申報", exact: true }).click();
  await expect(page).toHaveURL(/\/annual-returns\/ar-crestview(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "Crestview Logistics Limited" })).toBeVisible();

  await navigateTo(page, "工作", /\/work-queue(?:\?|$)/);
  await page.getByRole("button", { name: "團隊隊列", exact: true }).click();
  await expect(page.getByText("Aurora Trading Limited").first()).toBeVisible();
  await page.getByPlaceholder("搜尋案件或工作類型").fill("Delta");
  await expect(page.getByText("Delta Bloom Ventures Limited")).toBeVisible();
  await expect(page.getByText("Aurora Trading Limited")).toHaveCount(0);
  await page.getByPlaceholder("搜尋案件或工作類型").fill("");
  await page.locator("details").filter({ hasText: "進階篩選" }).locator("summary").click();
  await page.getByLabel("按 SLA 狀態篩選").selectOption("breach");
  await expect(page.getByText("Crestview Logistics Limited")).toBeVisible();
  await expect(page.getByText("Delta Bloom Ventures Limited")).toHaveCount(0);
  await page.getByLabel("按 SLA 狀態篩選").selectOption("all");

  await page.getByRole("link", { name: "準備股份轉讓文件", exact: true }).click();
  await expect(page).toHaveURL(/\/corporate-changes\/cc-aurora-share(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "公司變更申請", exact: true })).toBeVisible();
  await expect(page.getByText("Aurora Trading Limited").first()).toBeVisible();
  await expect(page.getByText("股份轉讓").first()).toBeVisible();
  await expect(page.getByText("HK$4,500")).toBeVisible();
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
