import { createFileRoute, redirect } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

import { DemoEntryPage } from "@/features/auth/demo-entry-page";
import { isDemoAuthEnabled } from "@/features/auth/route-guard";
import { isFixtureDemoBuild } from "@/features/runtime/data-mode";
import { guidedDemoEnabled } from "@/features/saas-demo/access";
import { pageTitle } from "@/lib/page-title";

const DemoExperience = lazy(async () => ({
  default: (await import("@/features/saas-demo/demo-experience")).DemoExperience,
}));

export const Route = createFileRoute("/demo")({
  ssr: true,
  validateSearch: (search: Record<string, unknown>) => ({
    experience: search.experience === "guided" ? ("guided" as const) : undefined,
    lang: search.lang === "en" ? ("en" as const) : undefined,
  }),
  beforeLoad: ({ search }) => {
    if (!guidedDemoEnabled(search.experience, isFixtureDemoBuild())) {
      if (isDemoAuthEnabled()) throw redirect({ href: "/login", replace: true });
    }
  },
  loaderDeps: ({ search }) => ({ experience: search.experience }),
  loader: ({ deps }) => ({
    now: guidedDemoEnabled(deps.experience, isFixtureDemoBuild()) ? new Date().toISOString() : null,
  }),
  head: () => ({
    meta: [
      { title: pageTitle("示範") },
      { name: "description", content: "ComSec OS 示範工作空間說明。" },
    ],
  }),
  component: DemoRoute,
});

function DemoRoute() {
  const { now } = Route.useLoaderData();
  const { lang } = Route.useSearch();
  return now ? (
    <Suspense
      fallback={
        <p role="status" className="p-6">
          正在載入互動示範…
        </p>
      }
    >
      <DemoExperience now={now} locale={lang ?? "zh-HK"} />
    </Suspense>
  ) : (
    <DemoEntryPage />
  );
}
