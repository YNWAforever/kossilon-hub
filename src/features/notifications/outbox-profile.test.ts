import { afterEach, describe, expect, it, vi } from "vitest";
import { enqueueNotification } from "./outbox";

afterEach(() => vi.unstubAllEnvs());

describe("notification outbox under the pilot operating profile", () => {
  it("refuses non-email channels and automatic reminder rows before touching the database", async () => {
    vi.stubEnv("KOSSILON_OPERATING_PROFILE", "email-first-pilot");
    const queries = vi.fn();
    const blocked = [
      {
        channel: "email" as const,
        notificationType: "follow_up",
        recipient: "preview@example.invalid",
      },
      {
        channel: "whatsapp" as const,
        notificationType: "follow_up",
        recipient: "+85290000000",
      },
      {
        channel: "in_app" as const,
        notificationType: "follow_up",
        recipient: "staff-1",
      },
      {
        channel: "email" as const,
        notificationType: "annual_return_reminder_1_week",
        recipient: "client@example.invalid",
      },
      {
        channel: "email" as const,
        notificationType: "service_subscription_reminder_1_month",
        recipient: "client@example.invalid",
      },
    ];
    for (const input of blocked) {
      await expect(
        enqueueNotification(queries as never, {
          companyId: "10000000-0000-0000-0000-000000000001",
          ...input,
        }),
      ).rejects.toThrow(/operating profile/i);
    }
    expect(queries).not.toHaveBeenCalled();
  });

  it("locks every outbox insert when the configured profile is invalid", async () => {
    vi.stubEnv("KOSSILON_OPERATING_PROFILE", "email-first-pilot;typo");
    const queries = vi.fn();
    await expect(
      enqueueNotification(queries as never, {
        companyId: "10000000-0000-0000-0000-000000000001",
        channel: "email",
        notificationType: "follow_up",
        recipient: "client@example.invalid",
      }),
    ).rejects.toThrow(/operating profile/i);
    expect(queries).not.toHaveBeenCalled();
  });
});
