import { createFileRoute } from "@tanstack/react-router";
import { pageTitle } from "@/lib/page-title";
import { ClientResponsePage } from "@/features/pilot/client-response-page";

export const Route = createFileRoute("/respond")({
  ssr: true,
  head: () => ({
    meta: [{ title: pageTitle("客戶資料回覆") }, { name: "robots", content: "noindex, nofollow" }],
  }),
  component: ClientResponsePage,
});
