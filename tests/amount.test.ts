import { describe, expect, it } from "vitest";
import { parseAmount } from "../src/main/finance/amount";

describe("parseAmount", () => {
  it.each([
    [2000, 2000],
    ["2000", 2000],
    ["2,000", 2000],
    ["₹2000", 2000],
    ["2000 rupees", 2000],
    ["Rs. 450", 450],
    ["2.5k", 2500],
    ["2.5 k", 2500],
    ["1 lakh", 100000],
    ["1.2 lakh", 120000],
    ["1.5 lakhs", 150000],
    ["a lakh", 100000],
    ["2 crore", 20000000],
    ["two thousand five hundred", 2500],
    ["fifteen hundred", 1500],
    ["one lakh twenty thousand", 120000],
    ["ten thousand", 10000],
  ])("%s → %d", (input, expected) => {
    expect(parseAmount(input)).toBe(expected);
  });

  it.each(["", "abc", "-5", 0, -10, "lots"])("rejects %s", (input) => {
    expect(parseAmount(input as string)).toBeNull();
  });
});
