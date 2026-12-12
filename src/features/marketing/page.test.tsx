// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MarketingPage } from "./page";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

it.each([
  { locale: "zh-HK", prefix: "", tryDemo: "試用示範", requestAccess: "申請試行開通" },
  { locale: "en", prefix: "/en", tryDemo: "Try the demo", requestAccess: "Request pilot access" },
] as const)(
  "links production marketing to the $locale demo picker",
  ({ locale, prefix, tryDemo, requestAccess }) => {
    vi.stubEnv("VITE_ENABLE_DEMO_AUTH", "false");
    vi.stubEnv("VITE_DEMO_FIXTURE_MODE", "false");
    render(<MarketingPage locale={locale} />);

    const hero = within(document.querySelector<HTMLElement>(".comsec-hero-actions")!);
    expect(hero.getAllByRole("link")).toHaveLength(2);
    expect(hero.getAllByRole("link")[0]).toBe(hero.getByRole("link", { name: tryDemo }));
    expect(hero.getByRole("link", { name: tryDemo }).getAttribute("href")).toBe(
      `https://kossilon-hub-demo.vercel.app${prefix}/login`,
    );
    expect(screen.getByRole("banner").querySelector(`a[href="${prefix}/login"]`)).toBeTruthy();
    for (const section of [".comsec-hero", "#pricing", ".comsec-closing"]) {
      const region = within(document.querySelector<HTMLElement>(section)!);
      expect(region.getByRole("link", { name: requestAccess }).getAttribute("href")).toBe(
        `${prefix}/request-access?intent=pilot`,
      );
    }
    expect(screen.getByRole("main").textContent).not.toMatch(/TBC|提交文件|submit documents/i);
  },
);

it.each(["zh-HK", "en"] as const)(
  "keeps %s demo entry local and sends requests to production",
  (locale) => {
    vi.stubEnv("VITE_ENABLE_DEMO_AUTH", "true");
    const prefix = locale === "en" ? "/en" : "";
    render(<MarketingPage locale={locale} />);
    expect(document.querySelector(".comsec-hero-actions a")?.getAttribute("href")).toBe(
      `${prefix}/login`,
    );
    const requests = screen.getAllByRole("link", {
      name: locale === "en" ? "Request pilot access" : "申請試行開通",
    });
    expect(requests.length).toBeGreaterThanOrEqual(3);
    for (const link of requests) {
      expect(link.getAttribute("href")).toBe(
        `https://kossilon-hub.vercel.app${prefix}/request-access?intent=pilot`,
      );
    }
  },
);
