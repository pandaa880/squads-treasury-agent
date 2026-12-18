import { describe, expect, it } from "vitest";
import { formatBps, formatBpsDecimal } from "../src/money/index.ts";

describe("formatBps", () => {
  it.each([
    [0n, "0.00%"],
    [1n, "0.01%"],
    [3000n, "30.00%"],
    [3333n, "33.33%"],
    [10_000n, "100.00%"],
    [1_234_567n, "12,345.67%"],
  ])("formats %s", (bps, text) => {
    expect(formatBps(bps)).toBe(text);
  });

  it("rejects negatives", () => {
    expect(() => formatBps(-1n)).toThrow(/negative/);
  });
});

describe("formatBpsDecimal", () => {
  it.each([
    ["3112.9", "31.13%"],
    ["3112.5", "31.13%"],
    ["3112.4", "31.12%"],
    ["3112.49", "31.12%"],
    ["1000", "10.00%"],
    ["1000.00", "10.00%"],
    ["0", "0.00%"],
    ["0.4", "0.00%"],
    ["0.5", "0.01%"],
    ["1.5", "0.02%"],
    ["10000", "100.00%"],
    ["999.95", "10.00%"],
    ["1234567.4", "12,345.67%"],
  ])("rounds %s half up to %s", (bps, text) => {
    expect(formatBpsDecimal(bps)).toBe(text);
  });

  it.each(["", "nope", "-1", "3112.9.1"])("rejects %j", (bps) => {
    expect(() => formatBpsDecimal(bps)).toThrow(/decimal/);
  });
});
