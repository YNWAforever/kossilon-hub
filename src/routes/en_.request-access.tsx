import { createFileRoute } from "@tanstack/react-router";

import { RequestAccessPage } from "@/features/auth/request-access-page";
import { requestAccessSearch } from "@/features/onboarding/pilot";
import { getRequestAccessAvailability } from "@/features/onboarding/server-fns";
import { pageTitle } from "@/lib/page-title";

export const Route = createFileRoute("/en_/request-access")({
  ssr: true,
  validateSearch: requestAccessSearch,
  loader: async () => getRequestAccessAvailability(),
  head: () => ({
    meta: [
      { title: pageTitle("Request access") },
      { name: "description", content: "Request ComSec OS workspace access." },
    ],
  }),
  component: RequestAccessRoute,
});

function RequestAccessRoute() {
  const { available } = Route.useLoaderData();
  const { intent } = Route.useSearch();
  return <RequestAccessPage locale="en" formAvailable={available} pilot={intent === "pilot"} />;
}
