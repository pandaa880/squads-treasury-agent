import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadPolicy, parsePolicy } from "../src/policy/load.ts";
import { MINTS } from "./helpers/coingecko.ts";

const example = (): Record<string, unknown> =>
  JSON.parse(readFileSync("policy.json", "utf8")) as Record<string, unknown>;

describe("parsePolicy", () => {
  it("loads the example policy.json with the plan's defaults", () => {
    const policy = loadPolicy("policy.json");
    expect(policy).toEqual({
      vaults: { operating: 0, reserve: 1 },
      stablecoins: ["tUSDC"],
      monthlyBurnUsd: "20000",
      operatingRunwayMonths: 3,
      operatingVolatileMaxBps: 3000n,
      maxTokenShareBps: 5000n,
      minGtScore: "50",
      maxPoolShareBps: 500n,
      blockFreezeAuthority: true,
      trustedIssuers: [MINTS.USDC],
      ownTokens: [],
      maxDataAgeSeconds: 300,
      minTimeLockSeconds: 60,
    });
  });

  it.each([
    ["operatingVolatileMaxBps", 10001, /operatingVolatileMaxBps/],
    ["maxTokenShareBps", -1, /maxTokenShareBps/],
    ["maxTokenShareBps", 1.5, /maxTokenShareBps/],
    ["operatingRunwayMonths", -1, /operatingRunwayMonths/],
    ["maxDataAgeSeconds", 0, /maxDataAgeSeconds/],
    ["minTimeLockSeconds", "60", /minTimeLockSeconds/],
    ["monthlyBurnUsd", "abc", /monthlyBurnUsd/],
    ["monthlyBurnUsd", 20000, /monthlyBurnUsd/],
    ["minGtScore", "1e999", /minGtScore/],
    ["maxPoolShareBps", 0, /maxPoolShareBps/],
    ["blockFreezeAuthority", "yes", /blockFreezeAuthority/],
    ["trustedIssuers", ["not-a-mint"], /trustedIssuers\[0\]/],
    ["trustedIssuers", ["1".repeat(44)], /trustedIssuers\[0\]/], // base58 alphabet, but 44 bytes
    ["ownTokens", ["not-a-mint"], /ownTokens\[0\]/],
    ["stablecoins", [""], /stablecoins\[0\]/],
    ["stablecoins", ["tUSDC", "tUSDC"], /stablecoins\[1\]/],
    ["stablecoins", [], /stablecoins/],
    ["stablecoins", ["SOL"], /stablecoins/],
    ["vaults", { operating: 0, reserve: 0 }, /vaults/],
    ["vaults", { operating: 0, reserve: 256 }, /vaults\.reserve/],
  ])("rejects bad %s (%j)", (key, value, message) => {
    expect(() => parsePolicy({ ...example(), [key]: value })).toThrow(message);
  });

  it("rejects missing and unknown keys (typos must not be silently ignored)", () => {
    const { maxTokenShareBps: _, ...missing } = example();
    expect(() => parsePolicy(missing)).toThrow(/maxTokenShareBps/);
    expect(() => parsePolicy({ ...example(), maxTokenShare: 1 })).toThrow(/maxTokenShare\b/);
  });

  it("rejects a non-object", () => {
    expect(() => parsePolicy(null)).toThrow(/policy/);
    expect(() => parsePolicy([])).toThrow(/policy/);
  });
});

describe("parsePolicy ownTokens", () => {
  it("parses own-token mints; rejects SOL and duplicates", () => {
    expect(parsePolicy({ ...example(), ownTokens: [MINTS.JUP] }).ownTokens).toEqual([MINTS.JUP]);
    expect(() => parsePolicy({ ...example(), ownTokens: [MINTS.SOL] })).toThrow(/SOL/);
    expect(() => parsePolicy({ ...example(), ownTokens: [MINTS.JUP, MINTS.JUP] })).toThrow(
      /duplicate/,
    );
  });
});
