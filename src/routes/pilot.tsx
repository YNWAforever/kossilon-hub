import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/page-header";
import { useAuth } from "@/features/auth/auth-context-neon";
import { DemoPilotScreen } from "@/features/demo/demo-screens";
import { ClientRequestPanel } from "@/features/pilot/client-request-panel";
import { PilotScorecardPanel } from "@/features/pilot/scorecard-panel";
import { PilotControlsPanel } from "@/features/pilot/controls-panel";
import { PilotLiveEmailPanel } from "@/features/pilot/live-email-panel";
import { pageTitle } from "@/lib/page-title";

export const Route = createFileRoute("/pilot")({
  head: () => ({ meta: [{ title: pageTitle("試行控制中心") }] }),
  component: PilotRoute,
});

function PilotRoute() {
  const { dataMode, actor } = Route.useRouteContext();
  const { session } = useAuth();
  const allowed = dataMode === "production" && actor?.role === "Admin" && actor.active === true;
  if (dataMode !== "production") {
    return <DemoPilotScreen allowed={session?.role === "Admin"} />;
  }
  return (
    <main className="flex-1 space-y-6 p-6">
      <PageHeader
        eyebrow="管理"
        title="試行控制中心"
        subtitle="以虛構資料及受控證據準備設計夥伴試行；不發送訊息或啟動公司提醒。"
      />
      {!allowed ? (
        <p className="rounded-md border bg-card p-4 text-sm">只有有效管理員可管理試行控制。</p>
      ) : (
        <>
          <section className="rounded-lg border bg-card p-4 text-sm">
            <h2 className="text-base font-semibold">F1 發佈閘門</h2>
            <p className="mt-1 text-muted-foreground">
              此頁不宣告試行已可發布。請以受保護的證據檔執行
              <code className="mx-1">
                npm.cmd run assess:pilot-release -- &lt;evidence.json&gt;
              </code>
              ；真實電郵、掃描、備份、pager 及正式部署必須另行批准。
            </p>
          </section>
          <PilotControlsPanel />
          <PilotLiveEmailPanel />
          <PilotScorecardPanel />
          <ClientRequestPanel />
        </>
      )}
    </main>
  );
}
