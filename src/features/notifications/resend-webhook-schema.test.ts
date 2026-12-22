import { createHmac } from "node:crypto";
import { expect, it, vi } from "vitest";

import { schemaCatalogDouble } from "@/test/schema-catalog-double";
import { createResendWebhookHandler } from "./resend-webhook";

const fixture = vi.hoisted(() => ({ sql: undefined as unknown }));
vi.mock("@/server/db/client", () => ({
  getSqlClient: () => fixture.sql,
  createSqlClient: () => {
    throw new Error("Real DB client forbidden in webhook unit");
  },
}));

it("applies the application write-schema gate when no override is supplied", async () => {
  const { state, sql } = schemaCatalogDouble();
  state.index = false;
  fixture.sql = sql;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const key = Buffer.from("synthetic-local-svix-signing-key");
  const createRepository = vi.fn(() => {
    throw new Error("Writer must not be constructed");
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({
    type: "email.bounced",
    created_at: new Date().toISOString(),
    data: { email_id: "re_1" },
  });
  const signature = createHmac("sha256", key).update(`msg_1.${timestamp}.${body}`).digest("base64");

  const response = await createResendWebhookHandler({
    webhookSecret: `whsec_${key.toString("base64")}`,
    createRepository,
  })(
    new Request("https://app.test/api/webhooks/resend", {
      method: "POST",
      body,
      headers: {
        "svix-id": "msg_1",
        "svix-timestamp": timestamp,
        "svix-signature": `v1,${signature}`,
      },
    }),
  );

  expect(response.status).toBe(503);
  expect(createRepository).not.toHaveBeenCalled();
  expect(state.queries.length).toBeGreaterThan(0);
});
