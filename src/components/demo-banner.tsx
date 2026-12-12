import { useState } from "react";
import { readDemoLocale } from "@/features/auth/demo-locale";
import { pilotRequestPath } from "@/features/onboarding/pilot";
import { PRODUCTION_ORIGIN } from "@/features/runtime/public-origins";

/**
 * The demo build renders fixture data and has no write path (ADR-0001), so a
 * visitor cannot tell whether a control acted. This banner makes the mode
 * explicit instead of leaving inert controls looking broken.
 */
export function DemoBanner() {
  const [locale] = useState(readDemoLocale);

  return (
    <aside
      data-demo-banner
      role="status"
      className="sticky top-0 z-40 flex flex-wrap items-center justify-center gap-x-4 border-b border-status-yellow/40 bg-status-yellow-soft px-3 py-1 text-center text-xs text-status-yellow-text"
    >
      <span className="py-1">
        <span className="mr-2 font-semibold">示範模式</span>
        所有資料為模擬，操作不會儲存。
      </span>
      <span className="inline-flex gap-4">
        <a className="py-2 underline underline-offset-4" href={locale === "en" ? "/en" : "/"}>
          產品介紹
        </a>
        <a
          className="py-2 font-semibold underline underline-offset-4"
          href={`${PRODUCTION_ORIGIN}${pilotRequestPath(locale)}`}
        >
          申請試行開通
        </a>
      </span>
    </aside>
  );
}
