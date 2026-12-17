import { createHmac, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createRecoveryHttpHandler } from "./recovery-http";
import { recoveryRuntime } from "./workspace";

const now = new Date("2026-12-15T12:00:00.000Z");
const key = randomUUID();
const scope = "a".repeat(64);
const capture = {
  version: 1,
  scope,
  id: randomUUID(),
  observedAt: "2026-12-15T11:59:30.000Z",
  submittedAt: now.toISOString(),
  kind: "capture",
  archiveSha256: "b".repeat(64),
  archiveBytes: 200,
  databaseSha256: "c".repeat(64),
  storageSha256: "d".repeat(64),
  objects: 1,
};
function request(value: unknown, signedWith = key) {
  const body = typeof value === "string" ? value : JSON.stringify(value);
  const signature = createHmac("sha256", signedWith).update(body).digest("hex");
  return new Request("https://app.example.invalid/api/trust/recovery", {
    method: "POST",
    body,
    headers: { "Content-Type": "application/json", "X-Kossilon-Signature": signature },
  });
}
function handler(secret: string | null = key) {
  const accepted: unknown[] = [];
  return {
    accepted,
    send: createRecoveryHttpHandler({
      secret,
      now: () => now,
      store: async (receipt) => {
        if (receipt.scope !== scope) return false;
        accepted.push(receipt);
        return true;
      },
    }),
  };
}
describe("signed recovery ingestion", () => {
  it("routes submissions without opening a session or database when disabled or unsigned", async () => {
    const { default: server } = await import("../../server");
    try {
      vi.stubEnv("TRUST_RECOVERY_SECRET", "");
      vi.stubEnv("DATABASE_URL", undefined);
      const disabled = await server.fetch(request(capture), {}, {});
      expect(disabled.status).toBe(503);
      expect(await disabled.json()).toEqual({ ok: false });
      for (const [name, value] of Object.entries({
        FIRM_ID: "test-tenant",
        TRUST_WORKSPACE_ID: randomUUID(),
        VERCEL_ENV: "preview",
        R2_ACCOUNT_ID: "a".repeat(32),
        R2_BUCKET_NAME: "private-test",
        R2_ENDPOINT: "",
        NEON_AUTH_URL: "https://auth.example.invalid/path",
        TRUST_RECOVERY_SECRET: key,
      }))
        vi.stubEnv(name, value);
      const unsigned = request(capture);
      unsigned.headers.delete("x-kossilon-signature");
      const refused = await server.fetch(unsigned, {}, {});
      expect(refused.status).toBe(401);
      expect(await refused.json()).toEqual({ ok: false });
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("verifies the original bytes, refuses disabled submission and never echoes receipt fields", async () => {
    for (const value of [null, "short"]) {
      expect((await handler(value).send(request(capture))).status).toBe(503);
    }
    const { accepted, send } = handler();
    expect((await send(new Request("https://app.example.invalid"))).status).toBe(405);
    expect((await send(request(capture, randomUUID()))).status).toBe(401);
    const changed = request({ ...capture, objects: 0 });
    changed.headers.set(
      "X-Kossilon-Signature",
      request(capture).headers.get("X-Kossilon-Signature")!,
    );
    expect((await send(changed)).status).toBe(401);
    expect((await send(request("x".repeat(8193)))).status).toBe(413);
    expect((await send(request({ ...capture, scope: "e".repeat(64) }))).status).toBe(409);
    const response = await send(request(capture));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true });
    expect(accepted).toEqual([capture]);
  });
  it("rejects local, malformed, late, future or over-specified evidence before recording it", async () => {
    const { accepted, send } = handler();
    for (const data of [
      "{",
      { firmId: "local", snapshots: [] },
      { ...capture, objects: -1 },
      { ...capture, archiveBytes: 0 },
      { ...capture, storageSha256: null },
      { ...capture, secret: "private" },
      { ...capture, kind: "local" },
      {
        ...capture,
        submittedAt: "2026-12-15T11:54:59.000Z",
        observedAt: "2026-12-15T11:54:57.000Z",
      },
      { ...capture, observedAt: "2026-12-15T12:00:01.000Z" },
      { ...capture, observedAt: "2026-12-14T12:00:00.000Z" },
    ]) {
      expect((await send(request(data))).status).toBe(400);
    }
    expect(accepted).toEqual([]);
  });
  it("requires an isolated restore and suppresses persistence errors", async () => {
    const { kind: _, archiveBytes: __, ...fields } = capture;
    const receipt = {
      ...fields,
      kind: "restore",
      captureId: randomUUID(),
      id: randomUUID(),
      isolated: true,
    };
    const { send } = handler();
    expect((await send(request({ ...receipt, isolated: false }))).status).toBe(400);
    expect((await send(request(receipt))).status).toBe(201);
    const broken = createRecoveryHttpHandler({
      secret: key,
      now: () => now,
      store: async () => {
        throw new Error("private-sql");
      },
    });
    const response = await broken(request(receipt));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private");
  });
  it("does not accept demo or ambiguous workspace bindings or reuse the read-only pager credential", () => {
    const runtime = {
      FIRM_ID: "firm-test",
      TRUST_WORKSPACE_ID: randomUUID(),
      VERCEL_ENV: "preview",
      R2_ACCOUNT_ID: "a".repeat(32),
      R2_BUCKET_NAME: "private-test",
      NEON_AUTH_URL: "https://auth.example.invalid/path",
      TRUST_RECOVERY_SECRET: key,
    };
    expect(recoveryRuntime(runtime)?.secret).toBe(key);
    expect(recoveryRuntime({ ...runtime, VERCEL_ENV: "development" })).toBeNull();
    expect(recoveryRuntime({ ...runtime, TRUST_WORKSPACE_ID: "" })).toBeNull();
    expect(recoveryRuntime({ ...runtime, FIRM_ID: "kossilon-demo" })).toBeNull();
    expect(recoveryRuntime({ ...runtime, R2_BUCKET_NAME: "" })).toBeNull();
    expect(recoveryRuntime({ ...runtime, NEON_AUTH_URL: "bad-url" })).toBeNull();
    expect(recoveryRuntime({ ...runtime, TRUST_ALERT_PROBE_SECRET: key })?.secret).toBeNull();
    const neon = {
      ...runtime,
      R2_ACCOUNT_ID: "neon-object-storage",
      R2_ENDPOINT: "https://br-firm-a.storage.c-5.ap-southeast-1.aws.neon.tech",
    };
    expect(recoveryRuntime(neon)?.workspace.account).toBe(neon.R2_ENDPOINT);
    for (const endpoint of [
      undefined,
      "https://other.example.invalid",
      `${neon.R2_ENDPOINT}/path`,
      `${neon.R2_ENDPOINT}?secret=x`,
      `${neon.R2_ENDPOINT}.example.invalid`,
    ]) {
      expect(recoveryRuntime({ ...neon, R2_ENDPOINT: endpoint })).toBeNull();
    }
    expect(recoveryRuntime({ ...runtime, R2_ENDPOINT: neon.R2_ENDPOINT })).toBeNull();
  });
});
