import { createFileRoute } from "@tanstack/react-router";

import { RequestAccessPage } from "@/features/auth/request-access-page";
import { requestAccessSearch } from "@/features/onboarding/pilot";
import { getRequestAccessAvailability } from "@/features/onboarding/server-fns";
import { pageTitle } from "@/lib/page-title";

export const Route = createFileRoute("/request-access")({
  ssr: true,
  validateSearch: requestAccessSearch,
  loader: async () => getRequestAccessAvailability(),
  head: () => ({
    meta: [
      { title: pageTitle("申請開通") },
      { name: "description", content: "申請 ComSec OS 工作空間開通。" },
    ],
  }),
  component: RequestAccessRoute,
});

function RequestAccessRoute() {
  const { available } = Route.useLoaderData();
  const { intent } = Route.useSearch();
  return <RequestAccessPage locale="zh-HK" formAvailable={available} pilot={intent === "pilot"} />;
}
