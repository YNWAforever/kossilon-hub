import { ArrowLeft, ArrowRight, ChevronRight, Layers3, Loader2 } from "lucide-react";
import { useState } from "react";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { pilotRequestPath } from "@/features/onboarding/pilot";
import { isFixtureDemoBuild } from "@/features/runtime/data-mode";
import { PRODUCTION_ORIGIN } from "@/features/runtime/public-origins";
import { guidedDemoPath } from "@/features/saas-demo/access";
import { PRODUCT_NAME } from "@/lib/brand";
import { useAuth } from "./auth-context-neon";
import { roleLabel } from "./role-labels";

export function DemoIdentityPicker({ locale }: { locale: "zh-HK" | "en" }) {
  const { demoUsers, loginDemo, isHydrated } = useAuth();
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const en = locale === "en";
  const prefix = en ? "/en" : "";
  const identities = demoUsers.filter((user) => user.active);

  async function selectRole(id: string) {
    if (!isHydrated || pending) return;
    setPending(id);
    setFailed(false);
    try {
      const result = await loginDemo(id);
      if (result.ok) return;
    } catch {
      // Keep the picker usable if the browser could not start a session.
    }
    setPending(null);
    setFailed(true);
  }

  return (
    <main
      className="grid min-h-svh place-items-center bg-background px-4 py-8 text-foreground"
      lang={locale}
    >
      <div className="w-full max-w-md">
        <a
          href={prefix || "/"}
          className="inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft size={16} aria-hidden="true" />
          {en ? "Back to " : "返回 "}
          {PRODUCT_NAME}
        </a>
        <section className="mt-3 rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-8">
          <div className="flex items-center gap-2 text-sm font-semibold text-primary">
            <Layers3 size={18} aria-hidden="true" />
            {en ? "Read-only demo" : "唯讀示範"}
          </div>
          <div className="mt-3 tracking-tight">
            <PageHeader title={en ? "Choose a demo role" : "選擇示範身份"} />
          </div>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            {en
              ? "Explore sample filings in Traditional Chinese. No account is needed and changes won’t be saved."
              : "選擇任何身份即可進入示範，查看模擬周年申報案件。毋須註冊，操作不會儲存。"}
          </p>
          {isFixtureDemoBuild() && (
            <Button asChild variant="primary" className="mt-4 w-full">
              <a href={guidedDemoPath(locale)}>
                {en ? "Start interactive tour" : "開始互動產品示範"}
                <ArrowRight size={16} aria-hidden="true" />
              </a>
            </Button>
          )}
          <div className="my-5 grid gap-2" aria-busy={pending !== null}>
            {identities.map((user) => (
              <Button
                key={user.id}
                variant="outline"
                onClick={() => void selectRole(user.id)}
                disabled={!isHydrated || pending !== null}
                className="h-auto w-full gap-3 rounded-lg border-border px-3 py-3 text-left text-base whitespace-normal shadow-none transition-[background-color,border-color,scale] duration-150 hover:border-primary/50 motion-safe:active:scale-[0.96] motion-reduce:transition-none"
              >
                <span
                  aria-hidden="true"
                  className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10 text-sm font-semibold text-primary"
                >
                  {user.initials}
                </span>
                <span className="flex-1">
                  <span className="block font-semibold">{user.name}</span>
                  <span className="block text-sm text-muted-foreground">
                    {en ? user.role : roleLabel(user.role)}
                  </span>
                </span>
                {pending === user.id ? (
                  <Loader2 size={18} className="motion-safe:animate-spin" aria-hidden="true" />
                ) : (
                  <ChevronRight size={18} className="text-muted-foreground" aria-hidden="true" />
                )}
              </Button>
            ))}
          </div>
          {pending && (
            <p role="status" className="sr-only">
              {en ? "Opening the demo" : "正在開啟示範"}
            </p>
          )}
          {failed && (
            <p role="alert" className="mb-4 text-sm text-status-red-text">
              {en ? "Couldn’t open the demo. Please try again." : "未能開啟示範，請重試。"}
            </p>
          )}
          {!identities.length && (
            <p role="status" className="mb-4 text-sm text-muted-foreground">
              {en ? "Demo roles are unavailable right now." : "暫時未有可用的示範身份。"}
            </p>
          )}
          <noscript>
            {en ? "Enable JavaScript to open the demo." : "請啟用 JavaScript 以開啟示範。"}
          </noscript>
          <div className="flex flex-wrap items-center justify-between gap-x-4 border-t border-border pt-3 text-sm">
            <a
              href={`${PRODUCTION_ORIGIN}${pilotRequestPath(locale)}`}
              className="inline-flex min-h-11 items-center gap-2 font-semibold text-primary underline-offset-4 hover:underline"
            >
              {en ? "Request pilot access" : "申請試行開通"}
              <ArrowRight size={16} aria-hidden="true" />
            </a>
            <a
              href={`${PRODUCTION_ORIGIN}${prefix}/login`}
              className="inline-flex min-h-11 items-center text-muted-foreground underline-offset-4 hover:underline"
            >
              {en ? "Member login" : "會員登入"}
            </a>
          </div>
        </section>
      </div>
    </main>
  );
}
