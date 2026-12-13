import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import { PortfolioPanel } from "@/features/operations/portfolio-panel";
import { portfolioSearch } from "@/features/operations/portfolio";
import { caseReturnPath } from "@/features/annual-return/daily-view-state";
import { items, simulateFailure } from "./fixtures";
import "@/styles.css";

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const actor = {
  active: true,
  role: "Admin" as const,
  userId: "20000000-0000-4000-8000-000000000001",
  authUserId: "trial",
  teamId: null,
};
export function Layout() {
  const inPortfolio = useRouterState({ select: (s) => s.location.search.view === "portfolio" });
  return (
    <>
      <header className="trial-banner">
        <div>
          <strong>ComSec OS · 離線演練</strong>
          <small>100 家虛構公司，所有提醒均已暫停。資料只在本頁顯示。</small>
        </div>
        {inPortfolio && (
          <Button
            size="sm"
            onClick={() => {
              simulateFailure();
              void client.refetchQueries({ queryKey: ["operations", "portfolio"] });
            }}
          >
            模擬讀取失敗
          </Button>
        )}
        <Button size="sm" onClick={() => location.reload()}>
          重新開始
        </Button>
      </header>
      <Outlet />
    </>
  );
}
export function Operations() {
  const search = operations.useSearch();
  const navigate = operations.useNavigate();
  if (search.view !== "portfolio")
    return (
      <main className="trial-case">
        <h1>系統狀態</h1>
        <p>此離線演練不會連接正式排程。</p>
        <Link className="text-primary underline" to="/operations" search={{ view: "portfolio" }}>
          客戶組合與例外
        </Link>
      </main>
    );
  const { view, ...query } = search;
  return (
    <PortfolioPanel
      query={query}
      actor={actor}
      onChange={(next) => void navigate({ search: { view, ...next } })}
    />
  );
}
export function Detail() {
  const { pathname, search } = useRouterState({ select: (s) => s.location });
  const row = items.find(
    (item) => pathname.endsWith("/" + item.id) || pathname.endsWith("/" + item.companyId),
  );
  return (
    <main className="trial-case">
      <h1>{row?.companyName}</h1>
      <p>離線詳情示例，沒有實際客戶或可提交的表單。</p>
      <p>自動提醒已暫停</p>
      <Link className="text-primary underline" to={caseReturnPath(search.returnTo)}>
        返回工作列表
      </Link>
    </main>
  );
}
const root = createRootRoute({ component: Layout });
const operations = createRoute({
  getParentRoute: () => root,
  path: "/operations",
  validateSearch: portfolioSearch,
  component: Operations,
});
const routes = ["/annual-returns/$id", "/clients/$id"].map((path) =>
  createRoute({ getParentRoute: () => root, path, component: Detail }),
);
const router = createRouter({
  routeTree: root.addChildren([operations, ...routes]),
  history: createMemoryHistory({ initialEntries: ["/operations?view=portfolio"] }),
});
createRoot(document.getElementById("trial")!).render(
  <QueryClientProvider client={client}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
);
