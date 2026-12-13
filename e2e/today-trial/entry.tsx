import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Route as Today } from "@/routes/today";
import { caseReference, failNextPreview, rows } from "./reads";
import "@/styles.css";

declare const __BASELINE__: boolean;
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});
function failOnce() {
  failNextPreview();
  void client.refetchQueries({ queryKey: ["annual-return", "today-reminders"], type: "active" });
}
export function TrialLayout() {
  const location = useRouterState({ select: (s) => s.location });
  const inChase =
    location.pathname === "/today" &&
    (!location.search.view || location.search.view === "chaseToday");
  return (
    <>
      <header className="trial-banner">
        <div>
          <strong>
            ComSec OS · <span>{__BASELINE__ ? "原版演練" : "新版演練"}</span>
          </strong>
          <small>離線模擬資料 · 2026 年 12 月 13 日</small>
        </div>
        {inChase && <Button onClick={failOnce}>模擬預覽失敗</Button>}
      </header>
      <Outlet />
    </>
  );
}
const root = createRootRoute({
  beforeLoad: () => ({
    dataMode: "production",
    actor: { role: "Staff", active: true, userId: "staff", authUserId: "local", teamId: "trial" },
  }),
  component: TrialLayout,
});
const today = Today.update({ path: "/today", getParentRoute: () => root });
const filing = createRoute({
  getParentRoute: () => root,
  path: "/annual-returns/$id",
  validateSearch: (raw: Record<string, unknown>) => ({
    returnTo:
      typeof raw.returnTo === "string" && raw.returnTo.startsWith("/today?")
        ? raw.returnTo
        : "/today",
  }),
  component: function SampleFiling() {
    const { id } = filing.useParams();
    const item = rows.find((row) => row.caseId === id)!;
    const { returnTo } = filing.useSearch();
    const reference = useQuery({
      queryKey: ["reference", id],
      queryFn: () => caseReference(id),
      gcTime: 0,
    });
    return (
      <main className="trial-case">
        <h1>{item.companyName}</h1>
        <p>
          {item.ownerName} · {item.filingDueDate}
        </p>
        {item.evidence?.map((e) => (
          <p key={e.label}>
            {e.status === "Rejected" ? "已退回" : "欠缺"} {e.label}
          </p>
        ))}
        <section>
          <h2>提醒核對 · 演練用參考資料</h2>
          {reference.isError ? (
            <>
              <p>提醒狀態未能確認</p>
              <Button onClick={() => void reference.refetch()}>重試提醒預覽</Button>
            </>
          ) : (
            <p>{reference.data}</p>
          )}
        </section>
        <Button asChild>
          <Link to={returnTo}>返回今日工作</Link>
        </Button>
      </main>
    );
  },
});
const router = createRouter({
  routeTree: root.addChildren([today, filing]),
  history: createMemoryHistory({ initialEntries: ["/today"] }),
});
createRoot(document.getElementById("trial")!).render(
  <QueryClientProvider client={client}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
);
