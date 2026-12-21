import { describe, expect, it } from "vitest";
import { MONEY_INPUT_ERROR, parseMoney } from "./money-input";

describe("parseMoney", () => {
  it("reads whole dollars and up to two decimals as integer cents", () => {
    expect(parseMoney("1200")).toBe(120_000);
    expect(parseMoney(" 1200.5 ")).toBe(120_050);
    expect(parseMoney("0.07")).toBe(7);
    expect(parseMoney("19.99")).toBe(1_999);
    expect(parseMoney("0")).toBe(0);
  });

  it("treats a blank field as no value", () => {
    expect(parseMoney("")).toBeNull();
    expect(parseMoney(null)).toBeNull();
  });

  it("rejects exponents, extra decimals and other forms Number() would accept", () => {
    for (const raw of [
      "1e3",
      "1E3",
      "10.005",
      "1.234",
      "0x10",
      "-5",
      "+5",
      "1,200",
      ".5",
      "5.",
      "Infinity",
      "1 200",
    ]) {
      expect(parseMoney(raw), raw).toBeNaN();
    }
  });

  it("explains the rule in Traditional Chinese", () => {
    expect(MONEY_INPUT_ERROR).toMatch(/兩位小數/);
  });
});
