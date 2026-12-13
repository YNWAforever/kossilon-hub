import { createServerFn } from "@tanstack/react-start";
import { portfolioInput, type PortfolioPage } from "./portfolio";
import { followUpInput, followUpSource, type FollowUpDetail } from "./follow-up";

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

export const getFollowUp = createServerFn({ method: "GET" })
  .validator(followUpSource)
  .handler(async ({ data }): Promise<FollowUpDetail> => {
    try {
      const { getRequest } = await import("@tanstack/react-start/server");
      const { currentDataMode } = await import("@/features/runtime/data-mode");
      if (currentDataMode() !== "production") throw Error("Forbidden");
      const { requireStaffActor } = await import("@/features/auth/neon-auth-server");
      const actor = await requireStaffActor(getRequest());
      const { getSqlClient } = await import("@/server/db/client");
      const { readFollowUp } = await import("./follow-up-repository");
      return await getSqlClient().begin("isolation level repeatable read read only", (tx) =>
        readFollowUp(tx, actor, data),
      );
    } catch {
      throw Error("未能讀取內部跟進，請重新核對權限。");
    }
  });
export const saveFollowUp = createServerFn({ method: "POST" })
  .validator(followUpInput)
  .handler(async ({ data }) => {
    try {
      const { getRequest } = await import("@tanstack/react-start/server");
      const { currentDataMode } = await import("@/features/runtime/data-mode");
      if (currentDataMode() !== "production") throw Error("Forbidden");
      const { requireStaffActor } = await import("@/features/auth/neon-auth-server");
      const actor = await requireStaffActor(getRequest());
      const { getSqlClient } = await import("@/server/db/client");
      const { recordFollowUp } = await import("./follow-up-repository");
      return await getSqlClient().begin("isolation level read committed", (tx) =>
        recordFollowUp(tx, actor, data),
      );
    } catch {
      throw Error("無法確認儲存結果，請重新載入並核對紀錄。");
    }
  });
