export const UNKNOWN_DELIVERY_ERROR_CODES = [
  "dispatch_outcome_unknown",
  "woztell_accepted_without_message_id",
] as const;

export function isUnknownDeliveryErrorCode(code: string | null | undefined): boolean {
  return (
    code !== null &&
    code !== undefined &&
    (UNKNOWN_DELIVERY_ERROR_CODES as readonly string[]).includes(code)
  );
}
