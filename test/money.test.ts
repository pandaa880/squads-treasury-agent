import { describe, expect, it } from "vitest";
import {
  formatMicroUsd,
  formatUnits,
  microUsdToBaseUnits,
  parseDecimal,
  parseUsdToMicro,
  shareBps,
  valueMicroUsd,
} from "../src/money/index.ts";

describe("parseDecimal", () => {
  it.each([
    ["0", 0n, 0],
    ["1", 1n, 0],
    ["1.50", 150n, 2],
    ["0.000012", 12n, 6],
    [".5", 5n, 1],
    ["1.2e-5", 12n, 6],
    ["1.2E-5", 12n, 6],
    ["2.5e3", 2500n, 0],
    ["3e+2", 300n, 0],
    ["  7.1 ", 71n, 1],
  ])("parses %s exactly", (input, units, scale) => {
    expect(parseDecimal(input)).toEqual({ units, scale });
  });

  it("rejects absurd exponents from untrusted input", () => {
    expect(() => parseDecimal("1e999999999")).toThrow(/range/);
    expect(() => parseDecimal("1e-999999999")).toThrow(/range/);
    expect(() => parseDecimal("9".repeat(100_000))).toThrow(/range/);
  });

  it.each(["", "-1", "abc", "1.2.3", "NaN", "Infinity", "1e", "e5", "0x10", "1,000"])(
    "rejects %s",
    (input) => {
      expect(() => parseDecimal(input)).toThrow(/decimal/);
    },
  );
});

describe("valueMicroUsd", () => {
  it("values whole tokens at a decimal price", () => {
    // 1,000 tokens with 6 decimals at $0.85 = $850
    expect(valueMicroUsd(1_000_000_000n, 6, "0.85")).toBe(850_000_000n);
  });

  it("handles tiny exponent prices exactly", () => {
    // 2,000,000,000 tokens with 5 decimals at $0.000012 = $24,000
    expect(valueMicroUsd(200_000_000_000_000n, 5, "1.2e-5")).toBe(24_000_000_000n);
  });

  it("rounds down to the micro-dollar", () => {
    // 1 base unit (6 decimals) at $0.5 = $0.0000005 → 0 micro-USD
    expect(valueMicroUsd(1n, 6, "0.5")).toBe(0n);
    // 3 base units (0 decimals) at $0.3333333 → $0.9999999 → 999_999 micro-USD
    expect(valueMicroUsd(3n, 0, "0.3333333")).toBe(999_999n);
  });

  it("is zero for zero amount or zero price", () => {
    expect(valueMicroUsd(0n, 6, "1")).toBe(0n);
    expect(valueMicroUsd(5n, 6, "0")).toBe(0n);
  });

  it("rejects negative amounts", () => {
    expect(() => valueMicroUsd(-1n, 6, "1")).toThrow(/amount/);
  });
});

describe("microUsdToBaseUnits", () => {
  it("converts USD back to token base units, rounding down", () => {
    // $850 at $0.85 with 6 decimals = 1,000 tokens
    expect(microUsdToBaseUnits(850_000_000n, 6, "0.85")).toBe(1_000_000_000n);
    // $1 at $3 with 0 decimals = 0.333… → 0
    expect(microUsdToBaseUnits(1_000_000n, 0, "3")).toBe(0n);
  });

  it("round-trips without exceeding the original amount", () => {
    const amount = 123_456_789n;
    const value = valueMicroUsd(amount, 6, "0.4567");
    expect(microUsdToBaseUnits(value, 6, "0.4567") <= amount).toBe(true);
  });

  it("rejects a zero price", () => {
    expect(() => microUsdToBaseUnits(1n, 6, "0")).toThrow(/price/);
  });
});

describe("shareBps", () => {
  it("computes basis points, rounding down", () => {
    expect(shareBps(1n, 3n)).toBe(3333n);
    expect(shareBps(5n, 10n)).toBe(5000n);
    expect(shareBps(10n, 10n)).toBe(10000n);
  });

  it("is zero when the total is zero", () => {
    expect(shareBps(0n, 0n)).toBe(0n);
  });

  it("rejects negatives and part > total", () => {
    expect(() => shareBps(-1n, 10n)).toThrow();
    expect(() => shareBps(11n, 10n)).toThrow();
  });
});

describe("parseUsdToMicro", () => {
  it("parses policy USD strings", () => {
    expect(parseUsdToMicro("20000")).toBe(20_000_000_000n);
    expect(parseUsdToMicro("0.5")).toBe(500_000n);
    expect(parseUsdToMicro("1.0000009")).toBe(1_000_000n);
  });
});

describe("formatting", () => {
  it("formats micro-USD with two decimals, rounded down", () => {
    expect(formatMicroUsd(850_000_000n)).toBe("$850.00");
    expect(formatMicroUsd(1_234_567_891n)).toBe("$1,234.56");
    expect(formatMicroUsd(0n)).toBe("$0.00");
  });

  it("formats token base units", () => {
    expect(formatUnits(1_000_000_000n, 6)).toBe("1,000");
    expect(formatUnits(1_500_000n, 6)).toBe("1.5");
    expect(formatUnits(5n, 5)).toBe("0.00005");
    expect(formatUnits(42n, 0)).toBe("42");
  });
});
