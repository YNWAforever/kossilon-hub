import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createResendWebhookHandler,
  RESEND_WEBHOOK_MAX_BODY_BYTES,
  RESEND_WEBHOOK_PATH,
  verifySvixSignature,
  type ResendWebhookRepository,
} from "./resend-webhook";

const KEY = Buffer.from("synthetic-local-svix-signing-key");
const SECRET = `whsec_${KEY.toString("base64")}`;
const NOW = Date.parse("2026-12-22T03:00:00.000Z");
const MESSAGE_ID = "re_message_1";
/** Only in the payload: it must never reach the store or a log line. */
const PAYLOAD_ADDRESS = "someone-else@other-product.example";

type Body = Record<string, unknown>;

function event(type: string, overrides: Body = {}, data: Body = {}): Body {
  return {
    type,
    created_at: new Date(NOW - 60_000).toISOString(),
    data: { email_id: MESSAGE_ID, to: [PAYLOAD_ADDRESS], ...data },
    ...overrides,
  };
}

function sign(id: string, timestamp: string, body: string, key: Buffer = KEY): string {
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

function delivery(
  body: Body | string,
  options: { id?: string; timestamp?: string; signature?: string; headers?: HeadersInit } = {},
): Request {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const id = options.id ?? "msg_event_1";
  const timestamp = options.timestamp ?? String(NOW / 1000);
  return new Request(`https://app.test${RESEND_WEBHOOK_PATH}`, {
    method: "POST",
    body: raw,
    headers: options.headers ?? {
      "svix-id": id,
      "svix-timestamp": timestamp,
      "svix-signature": options.signature ?? sign(id, timestamp, raw),
    },
  });
}

function setup(row: { recipient: string | null } | null = { recipient: "Client@Example.com" }) {
  const repository = {
    findEmailRecipient: vi.fn<ResendWebhookRepository["findEmailRecipient"]>(async () => row),
    recordSuppression: vi.fn<ResendWebhookRepository["recordSuppression"]>(async () => undefined),
    close: vi.fn(async () => undefined),
  };
  const createRepository = vi.fn(() => repository as ResendWebhookRepository);
  const assertSchemaReady = vi.fn(async () => undefined);
  const handler = createResendWebhookHandler({
    webhookSecret: SECRET,
    createRepository,
    assertSchemaReady,
    now: () => NOW,
  });
  return { handler, repository, createRepository, assertSchemaReady };
}

const logs: unknown[][] = [];
beforeEach(() => {
  logs.length = 0;
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void logs.push(args));
  }
});
afterEach(() => {
  const written = JSON.stringify(logs);
  // Whatever a test did, no address or signing material may have been logged.
  expect(written).not.toMatch(/@|whsec_/);
  vi.restoreAllMocks();
});

describe("verifySvixSignature", () => {
  const base = { secret: SECRET, id: "msg_1", timestamp: String(NOW / 1000), now: NOW };
  const rawBody = new TextEncoder().encode('{"a":1}');
  const good = sign("msg_1", base.timestamp, '{"a":1}');

  it("accepts the documented scheme, and any one match from a rotated list", () => {
    expect(verifySvixSignature({ ...base, rawBody, signature: good })).toBe(true);
    const old = sign("msg_1", base.timestamp, '{"a":1}', Buffer.from("previous-signing-key-000"));
    expect(verifySvixSignature({ ...base, rawBody, signature: `${old} v1a,zzz ${good}` })).toBe(
      true,
    );
  });

  it("refuses another body, id, timestamp, key or version", () => {
    const other = new TextEncoder().encode('{"a":2}');
    expect(verifySvixSignature({ ...base, rawBody: other, signature: good })).toBe(false);
    expect(verifySvixSignature({ ...base, id: "msg_2", rawBody, signature: good })).toBe(false);
    expect(
      verifySvixSignature({
        ...base,
        timestamp: String(NOW / 1000 + 1),
        rawBody,
        signature: good,
      }),
    ).toBe(false);
    const foreign = sign(
      "msg_1",
      base.timestamp,
      '{"a":1}',
      Buffer.from("some-other-signing-key!"),
    );
    expect(verifySvixSignature({ ...base, rawBody, signature: foreign })).toBe(false);
    expect(verifySvixSignature({ ...base, rawBody, signature: good.replace("v1,", "v2,") })).toBe(
      false,
    );
  });

  it.each([
    [-300, true],
    [300, true],
    [-301, false],
    [301, false],
  ])("treats a timestamp %i seconds away as valid=%s", (offset, valid) => {
    const timestamp = String(NOW / 1000 + offset);
    const signature = sign("msg_1", timestamp, '{"a":1}');
    expect(verifySvixSignature({ ...base, timestamp, rawBody, signature })).toBe(valid);
  });

  it.each([
    ["missing id", { id: null }],
    ["missing timestamp", { timestamp: null }],
    ["non-numeric timestamp", { timestamp: "soon" }],
    ["missing signature", { signature: null }],
    ["empty signature", { signature: "" }],
    ["truncated signature", { signature: good.slice(0, 20) }],
  ])("refuses a %s", (_name, change) => {
    expect(verifySvixSignature({ ...base, rawBody, signature: good, ...change })).toBe(false);
  });

  // A key that decodes to nothing would make the HMAC computable by anyone.
  it.each(["whsec_", "whsec_!!!!", "whsec_YQ==", KEY.toString("base64")])(
    "fails closed on an unusable signing secret (%#)",
    (secret) => {
      const signature = sign("msg_1", base.timestamp, '{"a":1}', Buffer.alloc(0));
      expect(verifySvixSignature({ ...base, secret, rawBody, signature })).toBe(false);
      expect(verifySvixSignature({ ...base, secret, rawBody, signature: good })).toBe(false);
    },
  );
});

describe("Resend webhook admission", () => {
  it("is absent until a signing secret is configured", async () => {
    const { createRepository } = setup();
    const handler = createResendWebhookHandler({ webhookSecret: null, createRepository });
    expect((await handler(delivery(event("email.bounced")))).status).toBe(404);
    expect(createRepository).not.toHaveBeenCalled();
  });

  it("only accepts POST", async () => {
    const { handler } = setup();
    const response = await handler(new Request(`https://app.test${RESEND_WEBHOOK_PATH}`));
    expect(response.status).toBe(405);
  });

  it("refuses an unsigned or tampered delivery before touching the database", async () => {
    const { handler, createRepository, assertSchemaReady } = setup();
    const raw = JSON.stringify(event("email.bounced"));
    for (const request of [
      delivery(raw, { headers: {} }),
      delivery(raw, { signature: "v1,bm90LWEtc2lnbmF0dXJl" }),
      delivery(raw, { timestamp: String(NOW / 1000 - 3600) }),
    ]) {
      expect((await handler(request)).status).toBe(401);
    }
    expect(assertSchemaReady).not.toHaveBeenCalled();
    expect(createRepository).not.toHaveBeenCalled();
  });

  it("caps the body before it is verified", async () => {
    const { handler, createRepository } = setup();
    const response = await handler(delivery("x".repeat(RESEND_WEBHOOK_MAX_BODY_BYTES + 1)));
    expect(response.status).toBe(413);
    expect(createRepository).not.toHaveBeenCalled();
  });

  it.each([
    ["not JSON", "{"],
    ["not an object", "[]"],
    ["no type", { data: {} }],
    ["no data", { type: "email.bounced", created_at: "2026-12-22T02:59:00Z" }],
    ["no message id", event("email.bounced", {}, { email_id: undefined })],
    ["an unreadable event time", event("email.bounced", { created_at: "yesterday-ish" })],
  ] as [string, Body | string][])("answers 400 to a signed body with %s", async (_name, body) => {
    const { handler, createRepository } = setup();
    expect((await handler(delivery(body))).status).toBe(400);
    expect(createRepository).not.toHaveBeenCalled();
  });
});

describe("Resend webhook suppression", () => {
  it.each([
    ["email.bounced", { bounce: { type: "Permanent" } }, "bounce"],
    ["email.complained", {}, "complaint"],
    ["email.suppressed", {}, "provider_suppressed"],
  ])("records %s against our own recipient", async (type, data, reason) => {
    const { handler, repository, assertSchemaReady } = setup();
    const response = await handler(delivery(event(type, {}, data)));

    expect(response.status).toBe(200);
    expect(assertSchemaReady).toHaveBeenCalledTimes(1);
    expect(repository.findEmailRecipient).toHaveBeenCalledWith(MESSAGE_ID);
    expect(repository.recordSuppression).toHaveBeenCalledWith({
      recipient: "Client@Example.com",
      reason,
      providerEventId: "msg_event_1",
      providerMessageId: MESSAGE_ID,
    });
    expect(JSON.stringify(repository.recordSuppression.mock.calls)).not.toContain(PAYLOAD_ADDRESS);
    expect(repository.close).toHaveBeenCalledTimes(1);
  });

  it.each(["Transient", "transient", "TRANSIENT"])(
    "acknowledges a %s bounce without suppressing",
    async (type) => {
      const { handler, createRepository } = setup();
      const response = await handler(delivery(event("email.bounced", {}, { bounce: { type } })));
      expect(response.status).toBe(200);
      expect(createRepository).not.toHaveBeenCalled();
    },
  );

  it.each(["email.sent", "email.delivered", "email.opened", "contact.created", "domain.updated"])(
    "acknowledges %s without a database read",
    async (type) => {
      const { handler, createRepository, assertSchemaReady } = setup();
      const response = await handler(delivery({ type, data: {} }));
      expect(response.status).toBe(200);
      expect(assertSchemaReady).not.toHaveBeenCalled();
      expect(createRepository).not.toHaveBeenCalled();
    },
  );

  it("records nothing for a message whose recipient was redacted", async () => {
    const { handler, repository } = setup({ recipient: null });
    expect((await handler(delivery(event("email.complained")))).status).toBe(200);
    expect(repository.recordSuppression).not.toHaveBeenCalled();
  });

  it("asks for redelivery while our own write may still be landing", async () => {
    const { handler, repository } = setup(null);
    const recent = event("email.bounced", {
      created_at: new Date(NOW - 10 * 60_000 + 1).toISOString(),
    });
    expect((await handler(delivery(recent))).status).toBe(503);
    expect(repository.recordSuppression).not.toHaveBeenCalled();
    expect(repository.close).toHaveBeenCalledTimes(1);
  });

  it("acknowledges and forgets a message this app never sent", async () => {
    const { handler, repository } = setup(null);
    const old = event("email.bounced", { created_at: new Date(NOW - 10 * 60_000).toISOString() });
    expect((await handler(delivery(old))).status).toBe(200);
    expect(repository.recordSuppression).not.toHaveBeenCalled();
  });

  it("never acknowledges what was not stored", async () => {
    const { handler, repository } = setup();
    repository.recordSuppression.mockRejectedValueOnce(
      new Error("insert failed for client@example.com"),
    );
    const response = await handler(delivery(event("email.bounced")));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("client@example.com");
    expect(repository.close).toHaveBeenCalledTimes(1);
  });

  it("refuses without opening a writer when the schema is not admitted", async () => {
    const { createRepository } = setup();
    const handler = createResendWebhookHandler({
      webhookSecret: SECRET,
      createRepository,
      now: () => NOW,
      assertSchemaReady: async () => {
        throw new Error("private schema details");
      },
    });
    const response = await handler(delivery(event("email.bounced")));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private schema details");
    expect(createRepository).not.toHaveBeenCalled();
  });
});

describe("Resend webhook route wiring", () => {
  const serverEntry = readFileSync(new URL("../../server.ts", import.meta.url), "utf8");

  it("keeps the path in src/server.ts identical and routes it before SSR", () => {
    expect(RESEND_WEBHOOK_PATH).toBe("/api/webhooks/resend");
    expect(serverEntry).toContain(`const RESEND_WEBHOOK_PATH = "${RESEND_WEBHOOK_PATH}"`);
    const branch = serverEntry.indexOf("pathname === RESEND_WEBHOOK_PATH");
    expect(branch).toBeGreaterThan(-1);
    expect(branch).toBeLessThan(serverEntry.indexOf("await getServerEntry()"));
  });
});
