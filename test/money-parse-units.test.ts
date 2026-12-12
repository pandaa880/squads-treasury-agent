import { describe, expect, it } from "vitest";
import { formatUnits, parseUnits } from "../src/money/index.ts";

describe("parseUnits", () => {
  it("converts whole and fractional token amounts exactly", () => {
    expect(parseUnits("2000", 6)).toBe(2_000_000_000n);
    expect(parseUnits("1.5", 6)).toBe(1_500_000n);
    expect(parseUnits("0.000001", 6)).toBe(1n);
    expect(parseUnits(" 42 ", 0)).toBe(42n);
  });

  it("round-trips with formatUnits", () => {
    expect(formatUnits(parseUnits("0.00005", 5), 5)).toBe("0.00005");
  });

  it("rejects more fraction digits than the mint has", () => {
    expect(() => parseUnits("1.0000001", 6)).toThrow(/decimals/);
    expect(() => parseUnits("1.5", 0)).toThrow(/decimals/);
  });

  it.each([-1, 1.5, 256])("rejects decimals %s", (decimals) => {
    expect(() => parseUnits("1", decimals)).toThrow(/0\.\.255/);
  });

  it.each(["", "-1", "1e3", "1,000", "abc", ".5", "1."])("rejects %j", (text) => {
    expect(() => parseUnits(text, 6)).toThrow(/token amount/);
  });
});
