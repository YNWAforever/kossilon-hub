import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { chromium, type BrowserContext, type Page } from "playwright";
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const { hosts, sessions } = JSON.parse(readFileSync(0, "utf8")) as {
  hosts: {
    origin: string;
    title: string;
    filing: string;
    pdf: string;
    checksum: string;
    document: string;
    version: string;
  }[];
  sessions: { pairs: string[]; key: string }[];
};
assert(hosts.length === 2 && sessions.length === 2);
for (const [i, host] of hosts.entries()) {
  const origin = new URL(host.origin);
  assert(
    origin.origin === host.origin &&
      origin.protocol === "https:" &&
      (i === 0
        ? /^kossilon-e5e-20261215-e41a5014-alpha-[a-z0-9-]+\.vercel\.app$/
        : /^kossilon-e4d-9ef94ff0-beta-[a-z0-9-]+\.vercel\.app$/
      ).test(origin.hostname),
  );
}
let checkpoint = "browser launch";
async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    const books: string[] = [];
    for (const [i, host] of hosts.entries()) {
      const { pairs, key } = sessions[i],
        foreign = hosts[1 - i];
      const foreignCookies = sessions[1 - i].pairs.join("; ");
      const call = (path: string, opts: RequestInit = {}) =>
        fetch(host.origin + path, {
          ...opts,
          redirect: "manual",
          headers: { ...opts.headers, "x-vercel-protection-bypass": key },
        });
      const noSession = await call("/api/auth/get-session", {
        headers: { cookie: foreignCookies },
      });
      const info = await noSession.json().catch(() => null);
      assert([200, 401].includes(noSession.status) && !info?.user);
      const ctx: BrowserContext = await browser.newContext({
        acceptDownloads: true,
        serviceWorkers: "block",
        viewport: { width: 1440, height: 960 },
      });
      let page: Page | undefined;
      try {
        await ctx.route("**/*", (route) =>
          new URL(route.request().url()).origin === host.origin
            ? route.continue({
                headers: { ...route.request().headers(), "x-vercel-protection-bypass": key! },
              })
            : route.abort(),
        );
        await ctx.addCookies(
          pairs.map((s) => ({
            name: s.slice(0, s.indexOf("=")),
            value: s.slice(s.indexOf("=") + 1),
            url: host.origin + "/",
            httpOnly: true,
            secure: true,
            sameSite: "Strict",
          })),
        );
        page = await ctx.newPage();
        page.setDefaultTimeout(35000);
        const activePage = page;
        const go = async (path: string) => {
          const response = await activePage.goto(host.origin + path, {
            waitUntil: "domcontentloaded",
          });
          assert(
            response && response.status() < 500 && new URL(activePage.url()).origin === host.origin,
          );
        };
        checkpoint = `${i === 0 ? "Alpha" : "Beta"} own filing`;
        await go("/annual-returns/" + host.filing);
        await page.getByText(host.title, { exact: false }).first().waitFor();
        checkpoint = `${i === 0 ? "Alpha" : "Beta"} foreign filing refusal`;
        await go("/annual-returns/" + foreign.filing);
        // The application route can return a shell with HTTP 200. Require its explicit missing-case state.
        await page
          .getByRole("heading", { name: /找不到案件|無法載入周年申報案件|not found/i })
          .first()
          .waitFor();
        assert.equal(await page.getByText(foreign.title, { exact: true }).count(), 0);
        checkpoint = `${i === 0 ? "Alpha" : "Beta"} document checks`;
        await go("/documents");
        await page.getByText(host.pdf, { exact: true }).filter({ visible: true }).first().waitFor();
        const [pdf, response] = await Promise.all([
          page.waitForEvent("download"),
          page.waitForResponse(
            (r) => r.headers()["content-type"]?.startsWith("application/pdf") ?? false,
          ),
          page
            .getByRole("button", { name: "下載", exact: true })
            .filter({ visible: true })
            .first()
            .click(),
        ]);
        assert.equal(sha(readFileSync((await pdf.path())!)), host.checksum);
        await pdf.delete();
        const path = new URL(response.url());
        assert(
          path.origin === host.origin &&
            path.href.includes(host.document) &&
            path.href.includes(host.version),
        );
        const headers = Object.fromEntries(
          Object.entries(response.request().headers()).filter(([k]) =>
            ["accept", "x-tsr-serverfn", "x-tsr-redirect", "content-type"].includes(k),
          ),
        );
        const document = async (url: string, cookie: string) =>
          call(url, {
            headers: {
              ...headers,
              origin: host.origin,
              referer: host.origin + "/documents",
              "sec-fetch-site": "same-origin",
              cookie,
            },
          });
        const positive = await document(path.pathname + path.search, pairs.join("; "));
        assert(positive.ok && sha(new Uint8Array(await positive.arrayBuffer())) === host.checksum);
        for (const [url, cookie] of [
          [
            (path.pathname + path.search)
              .replace(host.document, foreign.document)
              .replace(host.version, foreign.version),
            pairs.join("; "),
          ],
          [path.pathname + path.search, foreignCookies],
        ]) {
          const denied = await document(url, cookie);
          const body = await denied.text();
          assert(
            !denied.headers.get("content-type")?.includes("application/pdf") &&
              !body.includes("%PDF") &&
              ([401, 403, 404].includes(denied.status) ||
                /not found|unauthorized|forbidden|verified Neon Auth session/i.test(body)),
          );
        }
        checkpoint = `${i === 0 ? "Alpha" : "Beta"} report`;
        await go("/operations?view=portfolio");
        await page.getByRole("button", { name: "管理報表", exact: true }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByText(host.title, { exact: true }).first().waitFor();
        assert(!(await dialog.innerText()).includes(foreign.title));
        const [excel] = await Promise.all([
          page.waitForEvent("download"),
          dialog.getByRole("button", { name: "下載 Excel" }).click(),
        ]);
        const bytes = readFileSync((await excel.path())!);
        assert(bytes.subarray(0, 2).toString() === "PK");
        books.push(bytes.toString("base64"));
        await excel.delete();
      } catch (error) {
        if (page) {
          const location = new URL(page.url()).pathname;
          const body = await page
            .locator("body")
            .innerText({ timeout: 2000 })
            .catch(() => "");
          console.error(
            "Browser diagnostic",
            location.startsWith("/annual-returns/") ? "/annual-returns/[fixture]" : location,
            [
              "登入",
              "Sign in",
              "找不到案件",
              "無法載入",
              "正在載入",
              "Authentication Required",
              "Fictional",
            ].filter((marker) => body.includes(marker)),
          );
        }
        throw error;
      } finally {
        await ctx.close();
      }
      console.log(
        `${i === 0 ? "Alpha" : "Beta"}: real login, reciprocal filing/document/session denial, PDF and Excel verified`,
      );
    }
    console.log(JSON.stringify(books));
  } finally {
    await browser.close();
  }
}
main().catch((error) => {
  console.error(checkpoint, error instanceof Error ? error.name : "unknown");
  process.exitCode = 1;
});
