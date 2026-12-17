import { describe, expect, it, vi } from "vitest";
import {
  EMAIL_FIRST_PILOT_PROFILE,
  LOCKED_OPERATING_PROFILE,
  STANDARD_OPERATING_PROFILE,
  currentOperatingProfile,
} from "@/features/runtime/operating-profile";
import { PRODUCT_NAME } from "@/lib/brand";
import {
  LIVE_INTERNAL_TEMPLATE,
  buildInternalReadinessEmail,
  liveEmailFingerprint,
  mapResendDeliveryEvent,
  parseLiveEmailProvider,
  publicLiveEmailReadiness,
} from "./live-email";
import { fetchLiveEmailProviderStatus, sendLiveReadinessEmail } from "./live-email-transport";

const key = "re_fixture_staging_send_only_key_1234567890";
const env = {
  KOSSILON_LIVE_EMAIL_STAGE: "internal",
  KOSSILON_LIVE_EMAIL_API_KEY: key,
  KOSSILON_LIVE_EMAIL_FROM: "noreply@example.test",
  KOSSILON_LIVE_EMAIL_RECIPIENTS: " Internal.One@example.test,internal.two@example.test ",
  KOSSILON_LIVE_EMAIL_REPLY_TO: "internal.one@example.test",
};

describe("private internal live-email configuration", () => {
  it("stays disabled unless the explicit internal stage and every binding are valid", () => {
    expect(parseLiveEmailProvider({})).toEqual({
      configured: false,
      reason: "disabled",
      blockers: [
        "stage-disabled",
        "api-key-missing",
        "from-missing",
        "recipients-missing",
        "reply-to-missing",
      ],
    });
    expect(parseLiveEmailProvider({ ...env, KOSSILON_LIVE_EMAIL_STAGE: "client" })).toEqual({
      configured: false,
      reason: "disabled",
      blockers: ["stage-disabled"],
    });
    for (const missing of [
      "KOSSILON_LIVE_EMAIL_API_KEY",
      "KOSSILON_LIVE_EMAIL_FROM",
      "KOSSILON_LIVE_EMAIL_RECIPIENTS",
      "KOSSILON_LIVE_EMAIL_REPLY_TO",
    ] as const) {
      expect(parseLiveEmailProvider({ ...env, [missing]: "" })).toMatchObject({
        configured: false,
      });
    }
  });

  it("names G2B configuration blockers without echoing values", () => {
    const missing = parseLiveEmailProvider({
      KOSSILON_LIVE_EMAIL_STAGE: "internal",
      KOSSILON_LIVE_EMAIL_API_KEY: "short",
      KOSSILON_LIVE_EMAIL_FROM: "not-an-address",
      KOSSILON_LIVE_EMAIL_RECIPIENTS: "internal.one@example.test,not-an-address",
      KOSSILON_LIVE_EMAIL_REPLY_TO: "outside@example.test",
    });
    expect(missing).toMatchObject({
      configured: false,
      reason: "invalid-config",
      blockers: ["api-key-invalid", "from-invalid", "recipients-invalid", "reply-to-not-approved"],
    });
    expect(JSON.stringify(missing)).not.toContain("short");
    expect(JSON.stringify(missing)).not.toContain("outside@example.test");
    expect(
      parseLiveEmailProvider({ ...env, KOSSILON_LIVE_EMAIL_REPLY_TO: "not-an-address" }),
    ).toMatchObject({ configured: false, blockers: ["reply-to-invalid"] });

    const paused = publicLiveEmailReadiness(parseLiveEmailProvider(env), {
      ...EMAIL_FIRST_PILOT_PROFILE,
      allows: { ...EMAIL_FIRST_PILOT_PROFILE.allows, outboundClientChannels: [] },
    });
    expect(paused).toMatchObject({
      configured: false,
      reason: "profile-locked",
      fromAddress: "noreply@example.test",
      replyTo: "internal.one@example.test",
      recipients: ["internal.one@example.test", "internal.two@example.test"],
      fingerprint: null,
      blockers: ["messaging-paused"],
    });
    expect(JSON.stringify(paused)).not.toContain(key);
  });

  it("reports multiple profile constraints before enabling G2B", () => {
    expect(
      publicLiveEmailReadiness(parseLiveEmailProvider(env), {
        ...EMAIL_FIRST_PILOT_PROFILE,
        allows: {
          outboundClientChannels: ["email", "whatsapp"],
          automaticReminderSweeps: true,
          documentUploadIntake: "quarantine-only",
          documentScanRelease: true,
        },
      }),
    ).toMatchObject({
      configured: false,
      reason: "profile-locked",
      blockers: ["channels-widened", "automatic-sweeps-enabled", "scan-release-enabled"],
    });
  });

  it("normalises only explicitly allowlisted internal recipients and binds the key to sender", () => {
    const parsed = parseLiveEmailProvider(env);
    expect(parsed.configured).toBe(true);
    if (!parsed.configured) throw new Error("Expected configured provider");
    expect(parsed.config).toMatchObject({
      provider: "resend",
      fromAddress: "noreply@example.test",
      replyTo: "internal.one@example.test",
      recipients: ["internal.one@example.test", "internal.two@example.test"],
    });
    expect(liveEmailFingerprint(parsed.config)).toMatch(/^[a-f0-9]{64}$/);
    expect(liveEmailFingerprint({ ...parsed.config, apiKey: `${key}_other` })).not.toBe(
      liveEmailFingerprint(parsed.config),
    );
    expect(liveEmailFingerprint({ ...parsed.config, fromAddress: "ops@example.test" })).not.toBe(
      liveEmailFingerprint(parsed.config),
    );
    expect(
      liveEmailFingerprint({ ...parsed.config, replyTo: "internal.two@example.test" }),
    ).not.toBe(parsed.config.fingerprint);
  });

  it("refuses mock recipients, real-address ambiguity, excess recipients and external reply-to", () => {
    for (const invalid of [
      { KOSSILON_LIVE_EMAIL_RECIPIENTS: "person@example.invalid" },
      { KOSSILON_LIVE_EMAIL_RECIPIENTS: "not-an-address" },
      { KOSSILON_LIVE_EMAIL_FROM: "Kossilon <noreply@example.test>" },
      { KOSSILON_LIVE_EMAIL_REPLY_TO: "replies@example.test" },
      {
        KOSSILON_LIVE_EMAIL_RECIPIENTS: Array.from(
          { length: 6 },
          (_, i) => `p${i}@example.test`,
        ).join(","),
      },
    ]) {
      expect(parseLiveEmailProvider({ ...env, ...invalid })).toMatchObject({
        configured: false,
        reason: "invalid-config",
      });
    }
  });

  it("requires the verified email-first pilot profile and excludes the provider secret from public status", () => {
    const parsed = parseLiveEmailProvider(env);
    if (!parsed.configured) throw new Error("Expected configured provider");
    for (const profile of [STANDARD_OPERATING_PROFILE, LOCKED_OPERATING_PROFILE]) {
      expect(publicLiveEmailReadiness(parsed, profile)).toMatchObject({
        configured: false,
        reason: "profile-locked",
      });
    }
    const readiness = publicLiveEmailReadiness(parsed, EMAIL_FIRST_PILOT_PROFILE);
    expect(readiness).toMatchObject({
      configured: true,
      provider: "resend",
      fromAddress: "noreply@example.test",
      replyTo: "internal.one@example.test",
      recipients: ["internal.one@example.test", "internal.two@example.test"],
    });
    expect(JSON.stringify(readiness)).not.toContain(key);
  });

  it("treats the existing messaging emergency pause as disabling the live lane", () => {
    vi.stubEnv("KOSSILON_LIVE_EMAIL_STAGE", "internal");
    vi.stubEnv("KOSSILON_LIVE_EMAIL_API_KEY", key);
    vi.stubEnv("KOSSILON_LIVE_EMAIL_FROM", "noreply@example.test");
    vi.stubEnv("KOSSILON_LIVE_EMAIL_RECIPIENTS", "internal.one@example.test");
    vi.stubEnv("KOSSILON_LIVE_EMAIL_REPLY_TO", "internal.one@example.test");
    vi.stubEnv("KOSSILON_OPERATING_PROFILE", "email-first-pilot");
    vi.stubEnv("KOSSILON_PAUSE_CLIENT_MESSAGING", "1");
    try {
      expect(currentOperatingProfile().allows.outboundClientChannels).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("internal readiness email contract", () => {
  it("uses one fixed, non-client template and an explicit internal reply-to", () => {
    const email = buildInternalReadinessEmail({ reference: "message-ref-123" });
    expect(LIVE_INTERNAL_TEMPLATE).toBe("internal_readiness_v1");
    expect(email.subject).toBe(`[${PRODUCT_NAME}] Internal live-email readiness check`);
    expect(email.text).toContain("not a client notice");
    expect(email.text).toContain("not a filing reminder");
    expect(email.text).toContain("message-ref-123");
    expect(email.text).not.toMatch(/deadline|filing due|annual return of/i);
  });

  it("sends exactly one recipient through Resend with idempotency and records no client fields", async () => {
    const parsed = parseLiveEmailProvider(env);
    if (!parsed.configured) throw new Error("Expected configured provider");
    const fetcher = vi.fn(async () => Response.json({ id: "email_provider_123" }));
    const result = await sendLiveReadinessEmail(
      parsed.config,
      {
        messageId: "10000000-0000-4000-8000-000000000001",
        approvalId: "20000000-0000-4000-8000-000000000002",
        recipient: "internal.two@example.test",
        idempotencyKey: "pilot-live-readiness/v1:20000000-0000-4000-8000-000000000002",
      },
      fetcher as unknown as typeof fetch,
    );
    expect(result).toEqual({ kind: "accepted", providerMessageId: "email_provider_123" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${key}`);
    expect(headers.get("idempotency-key")).toBe(
      "pilot-live-readiness/v1:20000000-0000-4000-8000-000000000002",
    );
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      from: "noreply@example.test",
      to: ["internal.two@example.test"],
      reply_to: "internal.one@example.test",
      subject: `[${PRODUCT_NAME}] Internal live-email readiness check`,
    });
    expect(body).not.toHaveProperty("cc");
    expect(body).not.toHaveProperty("bcc");
    expect(body).not.toHaveProperty("attachments");
    expect(String(body.text)).toContain("10000000-0000-4000-8000-000000000001");
    expect(String(body.text)).not.toContain("internal.two@example.test");
    expect(JSON.stringify(result)).not.toContain(key);
  });

  it("refuses an unlisted destination at the transport boundary without contacting Resend", async () => {
    const parsed = parseLiveEmailProvider(env);
    if (!parsed.configured) throw new Error("Expected configured provider");
    const fetcher = vi.fn(async () => Response.json({ id: "unexpected" }));
    const message = {
      messageId: "message-1",
      approvalId: "approval-1",
      recipient: "outside@example.test",
      idempotencyKey: "pilot-live-readiness/v1:approval-1",
    };
    for (const [config, destination] of [
      [parsed.config, message.recipient],
      [{ ...parsed.config, replyTo: message.recipient }, parsed.config.recipients[0]],
    ] as const) {
      expect(
        await sendLiveReadinessEmail(config, { ...message, recipient: destination }, fetcher),
      ).toMatchObject({
        kind: "rejected",
        code: "address_not_approved",
      });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("returns safe uncertain or failed outcomes without retry or raw provider output", async () => {
    const parsed = parseLiveEmailProvider(env);
    if (!parsed.configured) throw new Error("Expected configured provider");
    const message = {
      messageId: "message-1",
      approvalId: "approval-1",
      recipient: "internal.one@example.test",
      idempotencyKey: "pilot-live-readiness/v1:approval-1",
    };
    const timeout = vi.fn(async () => {
      throw Object.assign(new Error("provider echoed private details"), { name: "TimeoutError" });
    });
    expect(
      await sendLiveReadinessEmail(parsed.config, message, timeout as unknown as typeof fetch),
    ).toEqual({ kind: "uncertain", code: "timeout" });
    expect(timeout).toHaveBeenCalledTimes(1);

    const rejected = vi.fn(async () =>
      Response.json(
        { message: "private provider response", name: "validation_error" },
        { status: 422 },
      ),
    );
    expect(
      await sendLiveReadinessEmail(parsed.config, message, rejected as unknown as typeof fetch),
    ).toEqual({ kind: "rejected", code: "http_422" });

    const malformed = vi.fn(async () => Response.json({ ok: true }));
    expect(
      await sendLiveReadinessEmail(parsed.config, message, malformed as unknown as typeof fetch),
    ).toEqual({ kind: "uncertain", code: "missing_provider_id" });
    for (const response of [
      Response.json({ id: "x".repeat(201) }),
      Response.json({ id: ".." }),
      new Response(null, { status: 503 }),
    ]) {
      const fetcher = vi.fn(async () => response);
      expect(await sendLiveReadinessEmail(parsed.config, message, fetcher)).toMatchObject({
        kind: "uncertain",
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });
});

describe("provider delivery reconciliation", () => {
  it.each([
    ["delivered", "delivered"],
    ["bounced", "bounced"],
    ["complained", "complained"],
    ["suppressed", "suppressed"],
    ["failed", "failed"],
    ["sent", "accepted"],
    ["queued", "accepted"],
    ["delivery_delayed", "accepted"],
  ])("maps Resend last_event %s to %s", (provider, expected) => {
    expect(mapResendDeliveryEvent(provider)).toBe(expected);
  });

  it("retrieves only bounded status fields for the exact provider email id", async () => {
    const parsed = parseLiveEmailProvider(env);
    if (!parsed.configured) throw new Error("Expected configured provider");
    const fetcher = vi.fn(async () =>
      Response.json({ id: "email/provider id", last_event: "complained", to: ["private"] }),
    );
    expect(
      await fetchLiveEmailProviderStatus(
        parsed.config,
        "email/provider id",
        fetcher as unknown as typeof fetch,
      ),
    ).toEqual({ kind: "status", status: "complained" });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails/email%2Fprovider%20id");
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("error");
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${key}`);
  });

  it.each([undefined, "another-id"])(
    "ignores a status for a missing or mismatched receipt %s",
    async (id) => {
      const parsed = parseLiveEmailProvider(env);
      if (!parsed.configured) throw new Error("Expected configured provider");
      const fetcher = vi.fn(async () => Response.json({ id, last_event: "bounced" }));
      expect(await fetchLiveEmailProviderStatus(parsed.config, "expected-id", fetcher)).toEqual({
        kind: "unavailable",
        code: "provider_id_mismatch",
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );

  it("fails closed on provider error, timeout or unknown provider state", async () => {
    const parsed = parseLiveEmailProvider(env);
    if (!parsed.configured) throw new Error("Expected configured provider");
    for (const fetcher of [
      vi.fn(async () => new Response("private", { status: 503 })),
      vi.fn(async () => Response.json({ id: "x", last_event: "new_unknown_state" })),
      vi.fn(async () => {
        throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
      }),
    ]) {
      expect(
        await fetchLiveEmailProviderStatus(parsed.config, "x", fetcher as unknown as typeof fetch),
      ).toMatchObject({ kind: "unavailable" });
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });
});
