import { hongKongMinuteOfDay } from "@/lib/hong-kong-time";

/**
 * When client-facing messages may leave the building (owner decision,
 * 2026-12-22): 09:00 up to 20:00, Asia/Hong_Kong.
 *
 * A reminder that falls due outside the window is not claimed, so it keeps its
 * attempt budget and is picked up by the first tick at or after the next 09:00
 * HKT. Nothing is rescheduled or rewritten; the row simply waits.
 */
export const CLIENT_SEND_WINDOW_HKT = Object.freeze({ opensAtHour: 9, closesAtHour: 20 });

/**
 * Staff-internal SLA alerts are exempt. They go to the firm's own staff email
 * (never to a client: see work-items/repository.ts), they report that the firm
 * is late on its own statutory work, and holding a breach alert overnight
 * would defeat the reason it exists. Every other type is treated as
 * client-facing and held. (The pilot email rehearsal's 'pilot_rehearsal' type
 * never reaches the outbox or this dispatcher: email-activation-runtime.ts
 * hands it straight to the simulated transport, so it needs no exemption.)
 */
const EXEMPT_PREFIX = "work_item_sla_";

export function isExemptFromClientSendWindow(notificationType: string): boolean {
  return notificationType.startsWith(EXEMPT_PREFIX);
}

/** The SQL LIKE pattern for the exempt types, kept beside the TS rule it mirrors. */
export const CLIENT_SEND_WINDOW_EXEMPT_LIKE = "work\\_item\\_sla\\_%";

export function isWithinClientSendWindow(now: string | Date): boolean {
  const minute = hongKongMinuteOfDay(now);
  return (
    minute >= CLIENT_SEND_WINDOW_HKT.opensAtHour * 60 &&
    minute < CLIENT_SEND_WINDOW_HKT.closesAtHour * 60
  );
}

/** The instant the window next opens, or `now` itself when it is open. */
export function nextClientSendWindowOpensAt(now: string | Date): string {
  const instant = now instanceof Date ? now : new Date(now);
  if (isWithinClientSendWindow(instant)) return instant.toISOString();
  const minute = hongKongMinuteOfDay(instant);
  const opensAt = CLIENT_SEND_WINDOW_HKT.opensAtHour * 60;
  const minutesUntil = minute < opensAt ? opensAt - minute : 24 * 60 - minute + opensAt;
  const startOfMinute = Math.floor(instant.getTime() / 60_000) * 60_000;
  return new Date(startOfMinute + minutesUntil * 60_000).toISOString();
}
