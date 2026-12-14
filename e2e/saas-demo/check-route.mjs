import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, expect } from "@playwright/test";

const fixture = process.argv.includes("--fixture");
const listener = createServer().listen(0, "127.0.0.1");
await once(listener, "listening");
const { port } = listener.address();
await new Promise((resolve, reject) =>
  listener.close((error) => (error ? reject(error) : resolve())),
);
const origin = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, [".output/server/index.mjs"], {
  stdio: "inherit",
  env: {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    NITRO_PORT: String(port),
    NITRO_HOST: "127.0.0.1",
  },
});
try {
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    if (child.exitCode !== null) throw Error("Local build exited before verification");
    const response = await fetch(origin + "/api/version", {
      signal: AbortSignal.timeout(500),
    }).catch(() => null);
    if (response?.ok) {
      const version = await response.json();
      expect(version.dataMode).toBe(fixture ? "demo" : "production");
      ready = true;
      break;
    }
    await delay(250);
  }
  if (!ready) throw Error("Local build did not start");
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL });
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin || url.pathname.startsWith("/api/") || request.method() !== "GET") {
        errors.push(`Unexpected request to ${url.pathname}`);
        return route.abort();
      }
      return route.continue();
    });
    if (fixture) {
      const html = await fetch(origin + "/demo?experience=guided").then((response) =>
        response.text(),
      );
      expect(html).not.toContain("演練事務所設定");
      await page.goto(origin + "/demo");
      await expect(page).toHaveURL(origin + "/login");
      await page.getByRole("link", { name: "開始互動產品示範" }).click();
      await expect(page.getByRole("heading", { name: "互動產品示範" })).toBeVisible();
      await expect(page.getByText(/可見 60 間示例公司/)).toBeVisible();
      await expect(page.getByRole("button", { name: "方案與用量" })).toHaveCount(0);
      await page.getByLabel("示例身份").selectOption("admin");
      await page.getByRole("button", { name: "方案與用量" }).click();
      await expect(page.getByRole("region", { name: "方案與用量" })).toContainText("82 / 100");
      await page.getByRole("button", { name: "演練事務所設定" }).click();
      await expect(page.getByRole("heading", { name: "新事務所設定演練" })).toBeVisible();
    } else {
      await page.goto(origin + "/demo?experience=guided");
      await expect(page.getByText(/此部署未啟用公開示範/)).toBeVisible();
      await expect(page.getByRole("heading", { name: "互動產品示範" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "方案與用量" })).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
  console.log(
    fixture
      ? "Fixture picker and guided demo route passed"
      : "Standard build refused the guided demo",
  );
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
}
