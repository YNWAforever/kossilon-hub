import { pageTitle } from "@/lib/page-title";
import { createFileRoute } from "@tanstack/react-router";
import { DemoIncorporationDetailScreen } from "@/features/demo/demo-screens";
import { ProductionIncorporationDetail } from "@/features/incorporation/components/production-incorporation-detail";

export const Route = createFileRoute("/incorporation/$id")({
  head: () => ({ meta: [{ title: pageTitle("公司註冊案件") }] }),
  validateSearch: (search): { returnTo?: string } => ({
    returnTo: typeof search.returnTo === "string" ? search.returnTo : undefined,
  }),
  component: IncorporationDetailRoute,
});

function IncorporationDetailRoute() {
  const { id } = Route.useParams();
  const { returnTo } = Route.useSearch();
  const { dataMode } = Route.useRouteContext();
  return dataMode === "demo" ? (
    <DemoIncorporationDetailScreen caseId={id} />
  ) : (
    <ProductionIncorporationDetail caseId={id} returnTo={returnTo} />
  );
}
