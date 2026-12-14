import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parsePolicy } from "../src/policy/load.ts";
import { tokenRiskBreaches } from "../src/policy/risk.ts";
import { hold, holdWhole, testMarket, testPolicy, testSnapshot } from "./helpers/policy.ts";

// tJUP at price "1": one base unit is exactly one micro-USD, so limits can be hit to the unit.
const policy = (maxPoolShareBps: bigint) =>
  testPolicy({ maxPoolShareBps } as Record<string, unknown>);
const market = (topPoolUsd: string | null) =>
  testMarket({ prices: { tJUP: "1" }, topPoolUsd: { tJUP: topPoolUsd } });
const thin = (breaches: ReturnType<typeof tokenRiskBreaches>) =>
  breaches.filter((b) => b.kind === "thin_liquidity");

// 1% of a $100,000 pool = $1,000 = 1_000_000_000 micro-USD.
const LIMIT = 1_000_000_000n;

describe("thin_liquidity by position size", () => {
  it("is not a breach exactly at the limit", () => {
    const snapshot = testSnapshot([hold(0, "tJUP", LIMIT)], market("100000"));
    expect(thin(tokenRiskBreaches(snapshot, policy(100n)))).toEqual([]);
  });

  it("is a breach one micro-USD over, with the share rounded up", () => {
    const snapshot = testSnapshot([hold(0, "tJUP", LIMIT + 1n)], market("100000"));
    expect(thin(tokenRiskBreaches(snapshot, policy(100n)))).toMatchObject([
      {
        kind: "thin_liquidity",
        symbol: "tJUP",
        holdingMicroUsd: LIMIT + 1n,
        liquidityMicroUsd: 100_000_000_000n,
        shareBps: 101n,
        maxBps: 100n,
        sources: expect.arrayContaining([
          expect.objectContaining({ endpoint: "/tokens/tJUP?include=top_pools" }),
        ]),
      },
    ]);
  });

  it("sums the holding across vaults", () => {
    const snapshot = testSnapshot(
      [hold(0, "tJUP", 600_000_000n), hold(1, "tJUP", 600_000_000n)],
      market("100000"),
    );
    expect(thin(tokenRiskBreaches(snapshot, policy(100n)))).toMatchObject([
      { holdingMicroUsd: 1_200_000_000n },
    ]);
  });

  it("a pool with zero liquidity and a holding is a breach with a null share", () => {
    const snapshot = testSnapshot([hold(0, "tJUP", 1n)], market("0"));
    expect(thin(tokenRiskBreaches(snapshot, policy(100n)))).toMatchObject([
      { liquidityMicroUsd: 0n, shareBps: null, maxBps: 100n },
    ]);
  });

  it("an unpriced holding is not a thin_liquidity breach", () => {
    const m = market("1");
    m.prices?.prices.clear();
    const snapshot = testSnapshot([hold(0, "tJUP", LIMIT * 100n)], m);
    expect(thin(tokenRiskBreaches(snapshot, policy(100n)))).toEqual([]);
  });

  it("no liquidity data is not a thin_liquidity breach", () => {
    const snapshot = testSnapshot([hold(0, "tJUP", LIMIT * 100n)], market(null));
    expect(thin(tokenRiskBreaches(snapshot, policy(100n)))).toEqual([]);
  });

  it("a big pool with a big position breaches", () => {
    // default pool is $1B; a $20M position is 2% against a 1% cap
    const snapshot = testSnapshot(
      [holdWhole(0, "tJUP", 10_000_000n)],
      testMarket({ prices: { tJUP: "2" } }),
    );
    expect(thin(tokenRiskBreaches(snapshot, policy(100n)))).toMatchObject([
      { symbol: "tJUP", shareBps: 200n },
    ]);
  });

  it("a small pool with a tiny position does not (no absolute minimum any more)", () => {
    const snapshot = testSnapshot([holdWhole(0, "tJUP", 1n)], market("1000"));
    expect(thin(tokenRiskBreaches(snapshot, policy(1000n)))).toEqual([]);
  });
});

describe("policy.json maxPoolShareBps", () => {
  const example = (): Record<string, unknown> => {
    const { minPoolLiquidityUsd: _, ...rest } = JSON.parse(
      readFileSync("policy.json", "utf8"),
    ) as Record<string, unknown>;
    return rest;
  };

  it("parses to a bigint", () => {
    expect(parsePolicy({ ...example(), maxPoolShareBps: 100 })).toMatchObject({
      maxPoolShareBps: 100n,
    });
  });

  it("rejects a policy that still has minPoolLiquidityUsd, naming maxPoolShareBps", () => {
    const old = { ...example(), maxPoolShareBps: 100, minPoolLiquidityUsd: "250000" };
    expect(() => parsePolicy(old)).toThrow(/maxPoolShareBps/);
  });

  it.each([0, 10001, 1.5, "100"])("rejects maxPoolShareBps %j", (value) => {
    expect(() => parsePolicy({ ...example(), maxPoolShareBps: value })).toThrow(/maxPoolShareBps/);
  });
});
