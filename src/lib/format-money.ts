/**
 * A Hong Kong dollar amount for display, e.g. "HK$1,000" or "HK$1,234.50".
 *
 * Fees used to render as "HKD 1,000" on one screen and "HK$1,000" on the next,
 * with the grouping depending on the viewer's locale. Whole amounts drop the
 * cents; anything else shows exactly two decimals.
 */
export function formatHKD(amount: number): string {
  const whole = Number.isInteger(amount);
  return `HK$${amount.toLocaleString("en-HK", {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}
