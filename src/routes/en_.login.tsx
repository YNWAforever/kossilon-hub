import { createFileRoute } from "@tanstack/react-router";

import { pageTitle } from "@/lib/page-title";
import { LoginPage } from "@/features/auth/login-page";
import { isDemoAuthEnabled } from "@/features/auth/route-guard";

export const Route = createFileRoute("/en_/login")({
  ssr: true,
  head: () => ({
    meta: [
      isDemoAuthEnabled()
        ? { title: pageTitle("Choose a demo role") }
        : { title: pageTitle("Sign in") },
      {
        name: "description",
        content: isDemoAuthEnabled()
          ? "Explore the read-only ComSec OS demo."
          : "Sign in to your ComSec OS workspace.",
      },
    ],
  }),
  component: () => <LoginPage locale="en" />,
});
