import { pageTitle } from "@/lib/page-title";
import { createFileRoute, type SearchSchemaInput } from "@tanstack/react-router";
import { DemoAnnualReturnCaseDetail } from "@/features/annual-return/components/demo-case-detail";
import { ProductionAnnualReturnCaseDetail } from "@/features/annual-return/components/production-case-detail";
import { demoCaseReturnPath } from "@/features/demo/demo-return-path";
import {
  isWhatsAppCapabilityUnavailable,
  useRuntimeCapabilities,
} from "@/features/operations/use-runtime-capabilities";

export const Route = createFileRoute("/annual-returns/$id")({
  head: () => ({ meta: [{ title: pageTitle("周年申報案件") }] }),
  validateSearch: (input: SearchSchemaInput & { returnTo?: unknown }) => ({
    ...(input.returnTo !== undefined
      ? { returnTo: demoCaseReturnPath(input.returnTo, "/annual-returns") }
      : {}),
  }),
  component: AnnualReturnDetailRoute,
});

function AnnualReturnDetailRoute() {
  const { id } = Route.useParams();
  const { dataMode, actor } = Route.useRouteContext();
  const { returnTo } = Route.useSearch();
  // Production only: the demo branch below never reaches this call.
  const capability = useRuntimeCapabilities();

  return dataMode === "demo" ? (
    <DemoAnnualReturnCaseDetail caseId={id} returnTo={returnTo} />
  ) : (
    <ProductionAnnualReturnCaseDetail
      caseId={id}
      returnTo={returnTo}
      actorScope={JSON.stringify(actor)}
      reminderChannelConfigured={!isWhatsAppCapabilityUnavailable(capability)}
    />
  );
}
