import { pageTitle } from "@/lib/page-title";
import { createFileRoute } from "@tanstack/react-router";
import { DemoIncorporationDetailScreen } from "@/features/demo/demo-screens";
import { demoCaseReturnPath } from "@/features/demo/demo-return-path";
import { ProductionIncorporationDetail } from "@/features/incorporation/components/production-incorporation-detail";

export const Route = createFileRoute("/incorporation/$id")({
  head: () => ({ meta: [{ title: pageTitle("公司註冊案件") }] }),
  validateSearch: (input: Record<string, unknown>) => ({
    ...(input.returnTo !== undefined
      ? { returnTo: demoCaseReturnPath(input.returnTo, "/annual-returns") }
      : {}),
  }),
  component: IncorporationDetailRoute,
});

function IncorporationDetailRoute() {
  const { id } = Route.useParams();
  const { returnTo } = Route.useSearch();
  const { dataMode } = Route.useRouteContext();
  return dataMode === "demo" ? (
    <DemoIncorporationDetailScreen caseId={id} returnTo={returnTo} />
  ) : (
    <ProductionIncorporationDetail caseId={id} returnTo={returnTo} />
  );
}
