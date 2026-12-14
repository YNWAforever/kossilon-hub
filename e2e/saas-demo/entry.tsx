import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DemoExperience } from "@/features/saas-demo/demo-experience";
import "@/styles.css";

const client = new QueryClient();
createRoot(document.getElementById("trial")!).render(
  <QueryClientProvider client={client}>
    <DemoExperience now="2026-12-14T01:00:00.000Z" />
  </QueryClientProvider>,
);
