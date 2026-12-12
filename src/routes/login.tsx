import { createFileRoute } from "@tanstack/react-router";

import { LoginPage } from "@/features/auth/login-page";
import { isDemoAuthEnabled } from "@/features/auth/route-guard";
import { PRODUCT_NAME } from "@/lib/brand";
import { pageTitle } from "@/lib/page-title";

export const Route = createFileRoute("/login")({
  ssr: true,
  head: () => ({
    meta: [
      isDemoAuthEnabled() ? { title: pageTitle("選擇示範身份") } : { title: pageTitle("登入") },
      {
        name: "description",
        content: isDemoAuthEnabled() ? `探索 ${PRODUCT_NAME} 唯讀示範。` : `登入 ${PRODUCT_NAME}。`,
      },
    ],
  }),
  component: LoginPage,
});
