import { describe, expect, it } from "vitest";
import { formatPrice } from "../src/money/index.ts";

describe("formatPrice", () => {
  it.each([
    ["1", "1"],
    ["1.50", "1.5"],
    ["1.123456789123", "1.12345678"],
    ["0.00002345678912345", "0.000023456789"],
    ["0.999999999999", "0.99999999"],
    ["12345.6", "12,345.6"],
    ["0.4286712345678901234567890123456789012345678901234567890123", "0.42867123"],
    ["2.5e-7", "0.00000025"],
    ["0", "0"],
  ])("shows %s as %s", (price, text) => {
    expect(formatPrice(price)).toBe(text);
  });
});
