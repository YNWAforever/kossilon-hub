import { expect, it } from "vitest";

import { formatHKD } from "./format-money";

it("formats Hong Kong dollars one way everywhere", () => {
  expect(formatHKD(1000)).toBe("HK$1,000");
  expect(formatHKD(1234.5)).toBe("HK$1,234.50");
  expect(formatHKD(0)).toBe("HK$0");
  expect(formatHKD(2_500_000)).toBe("HK$2,500,000");
});
