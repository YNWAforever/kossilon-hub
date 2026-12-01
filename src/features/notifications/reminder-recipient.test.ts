import { describe, expect, it } from "vitest";
import { resolveReminderRecipient } from "./reminder-recipient";

const both = { email: " client@example.test ", phone: " +85255550123 " };

describe("reminder recipient", () => {
  it("uses a configured channel the primary contact can receive", () => {
    expect(resolveReminderRecipient(both, { email: true, whatsapp: false })).toEqual({
      channel: "email",
      recipient: "client@example.test",
    });
    expect(resolveReminderRecipient(both, { email: true, whatsapp: true })).toEqual({
      channel: "whatsapp",
      recipient: "+85255550123",
    });
    expect(
      resolveReminderRecipient({ ...both, phone: " " }, { email: true, whatsapp: true }),
    ).toEqual({
      channel: "email",
      recipient: "client@example.test",
    });
  });

  it("distinguishes the missing contact, address and configured channel", () => {
    const emailOnly = { email: true, whatsapp: false };
    expect(resolveReminderRecipient(null, emailOnly)).toEqual({ reason: "no_primary_contact" });
    expect(resolveReminderRecipient({ email: null, phone: " " }, emailOnly)).toEqual({
      reason: "unreachable_primary_contact",
    });
    expect(resolveReminderRecipient({ email: null, phone: both.phone }, emailOnly)).toEqual({
      reason: "no_configured_channel",
    });
    expect(resolveReminderRecipient(both, { email: false, whatsapp: false })).toEqual({
      reason: "no_configured_channel",
    });
  });
});
