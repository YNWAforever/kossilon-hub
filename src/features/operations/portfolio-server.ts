import { createServerFn } from "@tanstack/react-start";
import { portfolioInput, type PortfolioPage } from "./portfolio";

export const getPortfolioPage = createServerFn({ method: "GET" })
  .validator(portfolioInput)
  .handler(async ({ data }): Promise<PortfolioPage> => {
    const [{ getRequest }, { requireStaffActor }, { currentDataMode }] = await Promise.all([
      import("@tanstack/react-start/server"),
      import("@/features/auth/neon-auth-server"),
      import("@/features/runtime/data-mode"),
    ]);
    if (currentDataMode() !== "production") throw new Error("Portfolio unavailable in demo");
    const actor = await requireStaffActor(getRequest());
    const [{ getSqlClient }, { readPortfolio }] = await Promise.all([
      import("@/server/db/client"),
      import("./portfolio-repository"),
    ]);
    return getSqlClient().begin("read only", (tx) => readPortfolio(tx, actor, data));
  });
