import { describe, expect, it } from "vitest";
import { formatBps } from "../src/money/index.ts";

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
