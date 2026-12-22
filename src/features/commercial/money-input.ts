/** Shown on a money field whose text is not a plain HKD amount. */
export const MONEY_INPUT_ERROR =
  "請輸入港元金額，只可使用數字及最多兩位小數，例如 1200 或 1200.50。";

const MONEY_PATTERN = /^(0|[1-9][0-9]{0,9})(?:\.([0-9]{1,2}))?$/;

/**
 * A typed HKD amount as integer cents.
 *
 * `null` for a blank field and `NaN` for anything that is not plain digits
 * with at most two decimals. `Number()` used to accept "1e3" (1,000 dollars)
 * and silently round "10.005", so the amount recorded was not the one typed.
 * Parsed by digits rather than through a float, so no cent is ever rounded.
 */
export function parseMoney(value: FormDataEntryValue | null): number | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const match = MONEY_PATTERN.exec(raw);
  if (!match) return Number.NaN;
  const cents = (match[2] ?? "").padEnd(2, "0");
  return Number(match[1]) * 100 + Number(cents);
}

/** Marks a rejected money field with the 繁中 rule until it is edited again. */
export function rejectMoneyInput(form: HTMLFormElement, name: string): void {
  const input = form.elements.namedItem(name);
  if (!(input instanceof HTMLInputElement)) return;
  input.setCustomValidity(MONEY_INPUT_ERROR);
  input.reportValidity();
  input.addEventListener("input", () => input.setCustomValidity(""), { once: true });
}
