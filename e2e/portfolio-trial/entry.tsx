import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { ContactImportPanel } from "@/features/portfolio/contact-import-panel";
import { CompanyReminderPanel } from "@/features/portfolio/company-reminder-panel";
import { example, portfolio, pauseCompanyReminders } from "./fixtures";
import "@/styles.css";

const client = new QueryClient();
export function Layout() {
  return (
    <>
      <header className="trial-banner">
        <div>
          <strong>ComSec OS · 離線演練</strong>
          <small>只用虛構資料。所有操作只在本頁模擬，不會發送電郵。</small>
        </div>
        <Button onClick={() => location.reload()}>重新開始</Button>
      </header>
      <main className="mx-auto max-w-4xl space-y-4 p-4 md:p-8">
        <Outlet />
      </main>
    </>
  );
}
export function Import() {
  return (
    <>
      <h1 className="text-xl font-semibold">客戶啟用演練</h1>
      <p className="text-sm">預覽示例，匯入海嶺貿易，再按公司名稱核對提醒。試試更換主要聯絡人。</p>
      <ContactImportPanel initialPaste={example} />
    </>
  );
}
export function Company() {
  const { id } = companyRoute.useParams();
  const { data } = useQuery({
    queryKey: ["clients", id],
    queryFn: () => structuredClone(portfolio.find((c) => c.id === id)),
  });
  if (!data) return null;
  return (
    <>
      <h1 className="text-xl font-semibold">{data.name}</h1>
      <section id="contacts" className="space-y-4 rounded-lg border bg-card p-4">
        <h2 className="text-sm font-semibold">聯絡人</h2>
        <CompanyReminderPanel
          key={data.revision}
          companyId={id}
          active={!data.available}
          canManage
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm [overflow-wrap:anywhere]">
            主要聯絡人 · {data.contacts[0].email}
          </span>
          <Button
            size="sm"
            onClick={() => {
              const c = portfolio.find((c) => c.id === id)!;
              c.contacts[0].email =
                c.contacts[0].email === "change@example.test"
                  ? "other@example.test"
                  : "change@example.test";
              pauseCompanyReminders({ data: { companyId: id } });
              void client.invalidateQueries({ queryKey: ["clients"] });
            }}
          >
            模擬更換主要聯絡人
          </Button>
        </div>
      </section>
    </>
  );
}
const root = createRootRoute({ component: Layout });
const imports = createRoute({ getParentRoute: () => root, path: "/", component: Import });
const companyRoute = createRoute({
  getParentRoute: () => root,
  path: "/clients/$id",
  component: Company,
});
const router = createRouter({
  routeTree: root.addChildren([imports, companyRoute]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});
createRoot(document.getElementById("trial")!).render(
  <QueryClientProvider client={client}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
);
