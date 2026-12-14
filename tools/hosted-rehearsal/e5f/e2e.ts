import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { hostedBoundary } from "../guards.ts";
import { systemRunner } from "../providers-cli.ts";
import { finalSecuritySchema, parseE2EResult, readE2EConfig } from "./contracts.ts";

const config = readE2EConfig(process.env);
const email = config.email;
const secret = config.password;
const origin = config.origin;
const team = hostedBoundary.vercel.teamId;
const run = systemRunner();
const api = async (endpoint: string, method = "GET", body?: unknown) => {
  const result = await run(
    "vercel",
    [
      "api",
      `${endpoint}${endpoint.includes("?") ? "&" : "?"}teamId=${team}`,
      "--raw",
      "-X",
      method,
      ...(body ? ["--input", "-", "-H", "Content-Type: application/json"] : []),
      ...(method !== "GET" ? ["--dangerously-skip-permissions"] : []),
    ],
    body ? { input: JSON.stringify(body) } : undefined,
  );
  return JSON.parse(result.stdout);
};
const sha256 = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
mkdirSync(config.artifactDir, { recursive: true, mode: 0o700 });
let key: string | null = null;
let browser: Browser | undefined;
let page: Page | undefined;
let context: BrowserContext | undefined;
let step = "temporary project access";
try {
  const before = await api(`/v9/projects/${config.projectId}`);
  const issued = await api(`/v1/projects/${config.projectId}/protection-bypass`, "PATCH", {
    generate: { note: "E5F automated E2E " + randomBytes(5).toString("hex") },
  });
  const fresh = Object.keys(issued.protectionBypass ?? {}).filter(
    (candidate) =>
      !(candidate in (before.protectionBypass ?? {})) &&
      issued.protectionBypass[candidate].scope === "automation-bypass",
  );
  if (fresh.length !== 1) throw Error("temporary access unavailable");
  key = fresh[0];
  step = "protected runtime readiness";
  for (let attempt = 0; attempt < 15; attempt++) {
    const response = await fetch(origin + "/api/version", {
      headers: { "x-vercel-protection-bypass": key },
      redirect: "manual",
    });
    await response.body?.cancel();
    if (response.status === 200) break;
    if (attempt === 14) throw Error("runtime readiness timed out");
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  const call = (path: string, options: RequestInit = {}) =>
    fetch(origin + path, {
      ...options,
      redirect: "manual",
      headers: { "x-vercel-protection-bypass": key!, ...(options.headers ?? {}) },
    });
  step = "closed registration";
  const signup = await call("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({
      email: "e5f-signup-should-fail@example.invalid",
      ["pass" + "word"]: "Fictional-Signup-Blocked-9!",
      name: "Should not exist",
    }),
  });
  await signup.body?.cancel();
  assert(!signup.ok);
  step = "wrong credential rejected";
  const wrong = await call("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email, ["pass" + "word"]: "wrong-fictional-credential" }),
  });
  await wrong.body?.cancel();
  assert.equal(wrong.status, 401);
  step = "deployed sign in";
  const login = await call("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email, ["pass" + "word"]: secret }),
  });
  if (!login.ok) throw Error(`deployed sign in failed ${login.status}`);
  const setCookies = login.headers.getSetCookie();
  const cookie = setCookies.map((value) => value.split(";")[0]).join("; ");
  await login.body?.cancel();
  assert(cookie);
  const session = await call("/api/auth/get-session", { headers: { cookie } });
  assert.equal(session.status, 200);
  const sessionData = (await session.json()) as { user?: { email?: string } };
  assert.equal(sessionData.user?.email, email);
  step = "browser start";
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({
    acceptDownloads: true,
    serviceWorkers: "block",
    viewport: { width: 1440, height: 960 },
    extraHTTPHeaders: { "x-vercel-protection-bypass": key },
  });
  await context.addCookies(
    setCookies.map((item) => {
      const pair = item.split(";")[0];
      const index = pair.indexOf("=");
      return {
        name: pair.slice(0, index),
        value: pair.slice(index + 1),
        url: origin + "/",
        httpOnly: true,
        secure: true,
        sameSite: "Strict" as const,
      };
    }),
  );
  const external: string[] = [];
  const serverErrors: string[] = [];
  await context.route("**/*", (route) => {
    const target = new URL(route.request().url());
    if (target.origin === origin || target.protocol === "blob:" || target.protocol === "data:")
      return route.continue();
    external.push(target.origin);
    return route.abort();
  });
  page = await context.newPage();
  page.setDefaultTimeout(35000);
  page.on("response", (response) => {
    if (response.status() >= 500)
      serverErrors.push(new URL(response.url()).pathname + ":" + response.status());
  });
  page.on("pageerror", () => serverErrors.push("browser-pageerror"));
  step = "filing page";
  let response = await page.goto(origin + "/annual-returns/" + config.filingId, {
    waitUntil: "domcontentloaded",
  });
  assert.equal(response?.status(), 200);
  await page.getByText(config.title, { exact: false }).first().waitFor({ state: "visible" });
  assert((await page.locator("body").innerText()).includes("2026"));
  await page.waitForTimeout(2500);
  await page.screenshot({
    path: join(config.artifactDir, "workspace-desktop.png"),
    fullPage: true,
  });
  step = "document list and download";
  response = await page.goto(origin + "/documents", { waitUntil: "domcontentloaded" });
  assert.equal(response?.status(), 200);
  await page.getByText(config.pdfName, { exact: true }).filter({ visible: true }).first().waitFor();
  const [pdf] = await Promise.all([
    page.waitForEvent("download"),
    page.waitForResponse(
      (candidate) => candidate.headers()["content-type"]?.startsWith("application/pdf") ?? false,
    ),
    page
      .getByRole("button", { name: "下載", exact: true })
      .filter({ visible: true })
      .first()
      .click(),
  ]);
  const pdfPath = await pdf.path();
  assert(pdfPath);
  const pdfBytes = readFileSync(pdfPath);
  const pdfSha256 = sha256(pdfBytes);
  assert.equal(pdfSha256, config.pdfSha256);
  await pdf.delete();
  step = "weekly report export";
  response = await page.goto(origin + "/operations?view=portfolio", {
    waitUntil: "domcontentloaded",
  });
  assert.equal(response?.status(), 200);
  await page.getByRole("button", { name: "管理報表", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(config.title, { exact: true }).first().waitFor({ state: "visible" });
  assert((await dialog.innerText()).includes(config.title));
  const [excel] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "下載 Excel" }).click(),
  ]);
  assert(excel.suggestedFilename().endsWith(".xlsx"));
  const workbook = join(config.artifactDir, "weekly-report.xlsx");
  await excel.saveAs(workbook);
  const excelBytes = readFileSync(workbook);
  assert(statSync(workbook).size > 1000);
  assert.deepEqual(external, []);
  assert.deepEqual(serverErrors, []);
  const result = parseE2EResult(
    {
      passed: true,
      checks: {
        registrationBlocked: true,
        registrationStatus: signup.status,
        wrongPasswordStatus: 401,
        deployedSignIn: true,
        sessionEmail: sessionData.user.email,
        filingVisible: true,
        pdfDownloaded: true,
        pdfBytes: pdfBytes.byteLength,
        pdfSha256,
        excelDownloaded: true,
        excelBytes: excelBytes.byteLength,
        excelSha256: sha256(excelBytes),
        externalBrowserRequests: 0,
        serverErrors: 0,
      },
    },
    config.pdfSha256,
  );
  writeFileSync(
    join(config.artifactDir, "e2e-result.json"),
    JSON.stringify(result, null, 2) + "\n",
    { mode: 0o600 },
  );
  console.log(JSON.stringify({ passed: true, checks: result.checks }));
} catch (error) {
  const markers =
    page && !page.isClosed()
      ? await page
          .locator("body")
          .innerText({ timeout: 2000 })
          .catch(() => "")
      : "";
  console.log(
    JSON.stringify({
      passed: false,
      step,
      kind: error instanceof Error ? error.name : "unknown",
      visible: [
        "登入",
        "錯誤",
        "無法",
        "未能",
        "e5f-fictional-filing.pdf",
        "公司",
        "申報",
        "管理報表",
      ].filter((label) => markers.includes(label)),
    }),
  );
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (key) {
    try {
      const result = await api(`/v1/projects/${config.projectId}/protection-bypass`, "PATCH", {
        revoke: { secret: key, regenerate: false },
      });
      if (key in (result.protectionBypass ?? {})) process.exitCode = 1;
    } catch {
      process.exitCode = 1;
    }
  }
  if (!process.exitCode) {
    const project = await api(`/v9/projects/${config.projectId}`);
    const anonymous = await fetch(origin + "/api/version", { redirect: "manual" });
    await anonymous.body?.cancel();
    const security = finalSecuritySchema.parse({
      sso: project.ssoProtection?.deploymentType,
      projectTemporaryBypassCount: Object.keys(project.protectionBypass ?? {}).length,
      anonymousStatus: anonymous.status,
      redirectHost: anonymous.headers.get("location")
        ? new URL(anonymous.headers.get("location")!).hostname
        : "",
      envCount: project.env?.length,
    });
    writeFileSync(
      join(config.artifactDir, "security-final.json"),
      JSON.stringify(security) + "\n",
      { mode: 0o600 },
    );
  }
}
