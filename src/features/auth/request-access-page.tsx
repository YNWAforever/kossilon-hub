import { ArrowLeft, Mail } from "lucide-react";

import { administratorMailto } from "@/features/auth/administrator-contact";
import { RequestAccessForm } from "@/features/auth/request-access-form";
import { PRODUCT_NAME } from "@/lib/brand";

type RequestAccessLocale = "zh-HK" | "en";

/**
 * Public request-access page. There is no self-service signup: access is granted
 * by a firm administrator through Neon Auth.
 *
 * When the persistence table exists (`formAvailable`), the page renders the
 * review form; otherwise it keeps the mailto fallback. The fallback is what
 * production shows until migration 0083 is explicitly applied.
 */
export function RequestAccessPage({
  locale,
  formAvailable = false,
  pilot = false,
}: {
  locale: RequestAccessLocale;
  formAvailable?: boolean;
  pilot?: boolean;
}) {
  const en = locale === "en";
  const home = en ? "/en" : "/";

  const steps = pilot
    ? en
      ? [
          formAvailable
            ? "Tell us about your firm and the workflow you want to try."
            : "Email the administrator from your work address with your firm and pilot goal.",
          "An administrator will review the scope with you before issuing any invitation.",
        ]
      : [
          formAvailable
            ? "填寫公司資料，選擇想試行的工作流程。"
            : "使用工作電郵聯絡管理員，說明公司名稱及試行目標。",
          "管理員會先與你確認試行範圍，再決定是否發出邀請。",
        ]
    : formAvailable
      ? en
        ? [
            "Fill in your firm, team and work email.",
            "An administrator reviews the request.",
            "If approved, you receive a workspace invitation email.",
            "Open the invitation link to sign in.",
          ]
        : [
            "填寫公司、團隊及工作電郵。",
            "管理員審核申請。",
            "如獲批准，你會收到工作空間邀請電郵。",
            "開啟邀請連結即可登入。",
          ]
      : en
        ? [
            "Confirm which firm and team you work with.",
            "Email the administrator from your work address.",
            "An administrator invites that address to the workspace.",
            "Open the sign-in link from the invitation email.",
          ]
        : [
            "確認你所屬的公司及團隊。",
            "使用工作電郵聯絡系統管理員。",
            "管理員會把該電郵加入工作空間。",
            "開啟邀請電郵中的登入連結。",
          ];

  return (
    <main className="min-h-screen bg-background px-6 py-12 text-foreground">
      <div className="mx-auto max-w-xl">
        <a
          className="inline-flex items-center gap-2 text-sm text-muted-foreground underline-offset-4 hover:underline"
          href={home}
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {en ? "Back to ComSec OS" : "返回 ComSec OS"}
        </a>

        <section className="mt-8 rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-8">
          <p className="text-xs font-medium uppercase tracking-[0.2em] text-muted-foreground">
            {PRODUCT_NAME}
          </p>
          <h1 className="mt-3 font-display text-3xl font-semibold">
            {pilot
              ? en
                ? "Request pilot access"
                : "申請試行開通"
              : en
                ? "Request workspace access"
                : "申請工作空間開通"}
          </h1>
          <p className="mt-3 text-sm leading-6 text-muted-foreground">
            {pilot
              ? en
                ? "Explore one annual return with your team. Keep client names, documents and passwords out of this request."
                : "由一宗周年申報開始，與團隊試用工作流程。請勿提供客戶姓名、文件或密碼。"
              : en
                ? "ComSec OS is an invite-only workspace for authorised staff and clients. Access is granted by a firm administrator; there is no public sign-up."
                : "ComSec OS 只供已獲授權的同事及客戶使用，開通由公司管理員處理，並不提供公開註冊。"}
          </p>

          <ol className="mt-6 space-y-3 text-sm leading-6">
            {steps.map((step, index) => (
              <li key={step} className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold">
                  {index + 1}
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>

          {formAvailable ? (
            <RequestAccessForm key={pilot ? "pilot" : "access"} locale={locale} pilot={pilot} />
          ) : (
            <>
              <a
                className="mt-8 inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                href={administratorMailto(locale, pilot ? "pilot" : "access")}
              >
                <Mail className="h-4 w-4" aria-hidden="true" />
                {en ? "Email the administrator" : "電郵公司管理員"}
              </a>

              <p className="mt-4 text-xs leading-5 text-muted-foreground">
                {en
                  ? "The address is used only to reply about this request. Do not include client documents or passwords."
                  : "此地址只用於回覆你的開通查詢；請勿附上客戶文件或密碼。"}
              </p>
            </>
          )}
          {pilot && (
            <a
              href={en ? "/en/request-access" : "/request-access"}
              className="mt-4 inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
            >
              {en ? "Request access to an existing workspace" : "申請加入現有工作空間"}
            </a>
          )}
        </section>
      </div>
    </main>
  );
}
