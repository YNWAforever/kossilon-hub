import { hongKongBusinessDate } from "./hong-kong-time";

// Take one snapshot per page load so the case, its timeline and the client
// preview always tell the same story, including across Hong Kong midnight.
const day = Date.parse(`${hongKongBusinessDate()}T00:00:00Z`);

/** Relative days for simulated data only. Never calculates a filing deadline. */
export function demoDate(offset: number): string {
  return new Date(day + offset * 86_400_000).toISOString().slice(0, 10);
}
