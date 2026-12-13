import { runtimeCapabilities } from "@/server/capabilities-http";

export type ReminderChannels = { email: boolean; whatsapp: boolean };
export type ReminderSkipReason =
  | "no_primary_contact"
  | "unreachable_primary_contact"
  | "no_configured_channel";

export const reminderSkipDescription: Record<ReminderSkipReason, string> = {
  no_primary_contact: "Automated reminder skipped: no primary contact on file.",
  unreachable_primary_contact:
    "Automated reminder skipped: primary contact has neither phone nor email.",
  no_configured_channel:
    "Automated reminder skipped: no configured channel can reach the primary contact.",
};

export function currentReminderChannels(): ReminderChannels {
  const { capabilities } = runtimeCapabilities(process.env);
  return {
    email: capabilities.some((entry) => entry.id === "email" && entry.configured),
    // Company approval covers email only. Connecting a provider later must
    // never silently change an approved recipient or delivery channel.
    whatsapp: false,
  };
}

export function resolveReminderRecipient(
  contact: { email: string | null; phone: string | null } | null,
  channels: ReminderChannels,
): { channel: "email" | "whatsapp"; recipient: string } | { reason: ReminderSkipReason } {
  if (!contact) return { reason: "no_primary_contact" };
  const email = contact.email?.trim();
  const phone = contact.phone?.trim();
  if (channels.whatsapp && phone) return { channel: "whatsapp", recipient: phone };
  if (channels.email && email) return { channel: "email", recipient: email };
  return { reason: phone || email ? "no_configured_channel" : "unreachable_primary_contact" };
}
