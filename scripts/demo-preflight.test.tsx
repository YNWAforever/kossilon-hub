import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { DemoIdentityPicker } from "@/features/auth/demo-identity-picker";
import { RequestAccessPage } from "@/features/auth/request-access-page";
import { MarketingPage } from "@/features/marketing/page";
import { DEMO_ORIGIN, PRODUCTION_ORIGIN } from "@/features/runtime/public-origins";

vi.mock("@/features/auth/auth-context-neon", async () => {
  const { demoUsers } = await import("@/features/auth/session");
  return { useAuth: () => ({ demoUsers, isHydrated: false }) };
});
vi.mock("@/features/onboarding/server-fns", () => ({ submitRequestAccessRequest: vi.fn() }));

it("checks the actual bilingual entry markup before deploying either site", async () => {
  const previousExit = process.exitCode;
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubEnv("DEMO_URL", DEMO_ORIGIN);
  vi.stubEnv("PROD_URL", PRODUCTION_ORIGIN);
  vi.stubEnv("VITE_DEMO_FIXTURE_MODE", "false");
  vi.stubGlobal("fetch", async (url: URL) => {
    const demo = url.origin === DEMO_ORIGIN;
    const locale = url.pathname.startsWith("/en") ? "en" : "zh-HK";
    const path = url.pathname.replace(/^\/en/, "") || "/";
    if (path === "/api/version") {
      return Response.json({ sha: "same-build", dataMode: demo ? "demo" : "production" });
    }
    if (path === "/api/capabilities") return Response.json({ capabilities: [] });
    if (path === "/") {
      vi.stubEnv("VITE_ENABLE_DEMO_AUTH", String(demo));
      return new Response(renderToStaticMarkup(<MarketingPage locale={locale} />));
    }
    if (path === "/login" && demo) {
      return new Response(renderToStaticMarkup(<DemoIdentityPicker locale={locale} />));
    }
    if (path === "/login") {
      return new Response("", { headers: { "content-security-policy": "default-src 'self'" } });
    }
    if (path === "/request-access" && !demo && url.searchParams.get("intent") === "pilot") {
      return new Response(
        renderToStaticMarkup(<RequestAccessPage locale={locale} pilot formAvailable />),
      );
    }
    throw new Error("Unexpected preflight URL");
  });

  try {
    await import("./demo-preflight");
    const output = log.mock.calls.flat().join("\n");
    expect(output).not.toContain("FAIL");
    expect(output).toContain("9/9 HTTP checks passed");
  } finally {
    process.exitCode = previousExit;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    log.mockRestore();
  }
});
