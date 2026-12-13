import { describe, expect, it } from "vitest";
import {
  ceilDiv,
  compareDecimal,
  formatUnits,
  microUsdToBaseUnits,
  parseDecimal,
  parseUnits,
  parseUsdToMicro,
  shareBps,
  valueMicroUsd,
} from "../src/money/index.ts";

const U64_MAX = 2n ** 64n - 1n;
const BEYOND_2_53 = 9007199254740993n;

// Rules below have no coverage in test/money.test.ts or test/money-parse-units.test.ts.
describe("money spec gaps", () => {
  it.each(["١٢٣", "１２３", "1 2", "1\n2", "1\u0000"])(
    "parseDecimal rejects non-ASCII digits and inner whitespace %j",
    (input) => {
      expect(() => parseDecimal(input)).toThrow();
    },
  );

  it("parseDecimal is exact for integers beyond 2^53", () => {
    expect(parseDecimal(BEYOND_2_53.toString())).toEqual({ units: BEYOND_2_53, scale: 0 });
  });

  it("value and inverse conversion are exact beyond 2^53 (no floats)", () => {
    expect(valueMicroUsd(U64_MAX, 0, "1")).toBe(U64_MAX * 1_000_000n);
    expect(microUsdToBaseUnits(BEYOND_2_53 * 1_000_000n, 0, "1")).toBe(BEYOND_2_53);
  });

  it("microUsdToBaseUnits result is never worth more than the requested value (never overpay)", () => {
    for (const price of ["0.85", "3", "0.000012", "17.17", "0.333333333333"]) {
      for (const micro of [1n, 999n, 1_000_000n, 123_456_789n]) {
        const units = microUsdToBaseUnits(micro, 6, price);
        expect(valueMicroUsd(units, 6, price) <= micro).toBe(true);
      }
    }
  });

  it("shareBps is exact beyond 2^53", () => {
    expect(shareBps(2n ** 60n + 1n, 3n * 2n ** 60n)).toBe(3333n);
    expect(shareBps(U64_MAX - 1n, U64_MAX)).toBe(9999n);
  });

  it.each(["-1", "", "abc", "$1", "١"])("parseUsdToMicro rejects %j", (input) => {
    expect(() => parseUsdToMicro(input)).toThrow();
  });

  it("formatUnits and parseUnits are exact at u64 max", () => {
    expect(formatUnits(U64_MAX, 9)).toBe("18,446,744,073.709551615");
    expect(parseUnits("18446744073.709551615", 9)).toBe(U64_MAX);
  });

  it("compareDecimal is exact beyond 2^53 and rejects malformed input", () => {
    expect(compareDecimal("9007199254740993", "9007199254740992")).toBe(1);
    expect(compareDecimal("0.9007199254740993", "0.9007199254740992")).toBe(1);
    expect(() => compareDecimal("abc", "1")).toThrow();
  });

  it("ceilDiv is exact for big values and rejects division by zero", () => {
    expect(ceilDiv(2n ** 70n + 1n, 2n)).toBe(2n ** 69n + 1n);
    expect(() => ceilDiv(1n, 0n)).toThrow();
  });
});
