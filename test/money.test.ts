import { describe, expect, it } from "vitest";
import {
  compareDecimal,
  formatMicroUsd,
  formatUnits,
  microUsdToBaseUnits,
  microUsdToBaseUnitsCeil,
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
    expect(parseDecimal("1e-999999999")).toEqual({ units: 0n, scale: 40 });
    expect(() => parseDecimal("9".repeat(100_000))).toThrow(/range/);
  });

  it("accepts scale boundaries and rejects just past them", () => {
    expect(parseDecimal("1e-40")).toEqual({ units: 1n, scale: 40 });
    expect(parseDecimal("1e40").scale).toBe(0);
    expect(parseDecimal("1e-41")).toEqual({ units: 0n, scale: 40 });
    // Review finding: scales 216–296 used to hit the pow10 cap with an unrelated error.
    expect(parseDecimal("1e-250")).toEqual({ units: 0n, scale: 40 });
    expect(parseDecimal("0." + "0".repeat(219) + "1")).toEqual({ units: 0n, scale: 40 });
    // 250 digits, scale 210: 40 whole digits kept, fraction truncated to 40 digits.
    expect(parseDecimal("7".repeat(250) + "e-210")).toEqual({
      units: (7n * (10n ** 80n - 1n)) / 9n,
      scale: 40,
    });
    // Large whole part hidden behind a big fraction scale is still rejected.
    expect(() => parseDecimal("9".repeat(200) + "." + "0".repeat(50))).toThrow(/range/);
    expect(() => parseDecimal("1e41")).toThrow(/range/);
    expect(() => parseDecimal("1".repeat(128))).toThrow(/range/); // > 10^40
    expect(() => parseDecimal("0." + "1".repeat(255))).toThrow(/range/);
    expect(() => parseDecimal(" ".repeat(300) + "1")).toThrow(/range/);
  });

  it("truncates fraction digits past 40 (real CoinGecko JUP price has 63)", () => {
    // Bug found with the captured fixture: a 65-character price used to be rejected.
    const jup = "0.190545930974919439559446648997365527845254614685978170240517664";
    expect(parseDecimal(jup)).toEqual({
      units: 1905459309749194395594466489973655278452n,
      scale: 40,
    });
    // Captured BONK total_reserve_in_usd: 150 characters.
    const reserve = "1294879." + "2".repeat(142);
    expect(parseDecimal(reserve).units / 10n ** 40n).toBe(1294879n);
    expect(parseDecimal("0.99999999999999999999999999999999999999999")).toEqual({
      units: 10n ** 40n - 1n,
      scale: 40,
    });
  });

  it("accepts a trailing dot and rejects non-strings", () => {
    expect(parseDecimal("5.")).toEqual({ units: 5n, scale: 0 });
    expect(() => parseDecimal(5 as unknown as string)).toThrow(/decimal/);
  });

  it.each([
    "",
    ".",
    "+1",
    "-0",
    "-1",
    "abc",
    "1.2.3",
    "NaN",
    "Infinity",
    "1e",
    "e5",
    "0x10",
    "1,000",
  ])("rejects %s", (input) => {
    expect(() => parseDecimal(input)).toThrow(/decimal/);
  });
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

  it("rejects negative values and impossible decimals", () => {
    expect(() => microUsdToBaseUnits(-1n, 6, "1")).toThrow(/negative/);
    expect(() => valueMicroUsd(1n, 256, "1")).toThrow(/exponent/);
    expect(() => valueMicroUsd(1n, 1.5, "1")).toThrow(/exponent/);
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
    expect(() => shareBps(0n, -10n)).toThrow();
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
    expect(formatMicroUsd(9_999n)).toBe("$0.00");
    expect(formatMicroUsd(1_234_567_890_123_456_789n)).toBe("$1,234,567,890,123.45");
    expect(() => formatMicroUsd(-50_000n)).toThrow(/negative/);
  });

  it("formats token base units", () => {
    expect(formatUnits(1_000_000_000n, 6)).toBe("1,000");
    expect(formatUnits(1_500_000n, 6)).toBe("1.5");
    expect(formatUnits(5n, 5)).toBe("0.00005");
    expect(formatUnits(42n, 0)).toBe("42");
    expect(formatUnits(0n, 6)).toBe("0");
    expect(formatUnits(12_345_678_000_000n, 6)).toBe("12,345,678");
    expect(() => formatUnits(-5n, 5)).toThrow(/negative/);
  });
});

describe("compareDecimal", () => {
  it("compares exactly across scales and forms", () => {
    expect(compareDecimal("1.10", "1.1")).toBe(0);
    expect(compareDecimal("179917.8122", "190086.2267")).toBe(-1);
    expect(compareDecimal("2e3", "1999.9999")).toBe(1);
  });
});

describe("microUsdToBaseUnitsCeil", () => {
  it.each([
    // [microUsd, decimals, price, expected]
    [10_000_000_000n, 6, "1", 10_000_000_000n], // exact: no rounding
    [1n, 6, "1", 1n],
    [1n, 6, "3", 1n], // 0.33 base units → 1
    [10n, 6, "3", 4n], // 3.33 → 4
    [0n, 6, "1", 0n],
    [1_000_000n, 5, "0.00002", 5_000_000_000n],
    [1n, 0, "1000", 1n],
  ])("%s µUSD, %s decimals at $%s → %s", (micro, decimals, price, expected) => {
    expect(microUsdToBaseUnitsCeil(micro, decimals, price)).toBe(expected);
  });

  it("is the floor result, or one more when the floor leaves value uncovered", () => {
    for (const [micro, price] of [
      [9_999_999_999n, "0.9997"],
      [123_456_789n, "0.190545930974919439559446648997365527845254614685978170240517664"],
      [7n, "56.969901772741974745418041137"],
    ] as const) {
      const floor = microUsdToBaseUnits(micro, 6, price);
      const ceil = microUsdToBaseUnitsCeil(micro, 6, price);
      expect(ceil - floor).toBeLessThanOrEqual(1n);
      expect(valueMicroUsd(ceil, 6, price)).toBeGreaterThanOrEqual(micro);
      expect(valueMicroUsd(ceil - 1n, 6, price)).toBeLessThan(micro);
    }
  });

  it("rejects negative values and zero prices", () => {
    expect(() => microUsdToBaseUnitsCeil(-1n, 6, "1")).toThrow(/negative/);
    expect(() => microUsdToBaseUnitsCeil(1n, 6, "0")).toThrow(/positive/);
  });
});
