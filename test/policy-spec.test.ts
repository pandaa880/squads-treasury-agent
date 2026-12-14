/**
 * Adversarial tests written from the approved plan (d2b-policy-engine), AGENTS.md invariants 2, 3,
 * 5, 6, 8 and the "Policy engine" section of docs/architecture.md. Only rules that
 * test/policy-load.test.ts and test/policy-evaluate.test.ts do not already pin down.
 * "SPEC-GAP" marks a choice made where the spec is silent.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ceilDiv } from "../src/money/index.ts";
import { evaluate } from "../src/policy/evaluate.ts";
import { parsePolicy } from "../src/policy/load.ts";
import type { Breach, BreachKind, Plan, Policy, TimeLock, Transfer } from "../src/policy/types.ts";
import { type Holding, SOL } from "../src/treasury/balances.ts";
import type { Snapshot } from "../src/treasury/snapshot.ts";
import { FETCHED_AT, MINTS } from "./helpers/coingecko.ts";
import {
  hold,
  holdWhole,
  NOW,
  testMarket,
  testPolicy,
  testSnapshot,
  TIME_LOCK_OK,
  TOKENS,
} from "./helpers/policy.ts";

const USD = 1_000_000n;

function run(
  snapshot: Snapshot,
  policy: Policy = testPolicy(),
  timeLock: TimeLock = TIME_LOCK_OK,
  now: Date = NOW,
): Plan {
  return evaluate({ snapshot, policy, timeLock, now });
}

const kinds = (plan: Plan): BreachKind[] => plan.breaches.map((b) => b.kind);
const transfers = (plan: Plan): Transfer[] =>
  plan.remedies.filter((r): r is Transfer => r.kind === "transfer");
function breach<K extends BreachKind>(plan: Plan, kind: K): Extract<Breach, { kind: K }> {
  const found = plan.breaches.find((b) => b.kind === kind);
  if (!found) throw new Error(`no ${kind} breach in [${kinds(plan).join(", ")}]`);
  return found as Extract<Breach, { kind: K }>;
}

/** Healthy: runway covered (60k tUSDC), vault 0 volatility 25%, nothing else wrong. */
const BASE: Holding[] = [holdWhole(0, "tUSDC", 60_000n), holdWhole(0, "tJUP", 10_000n)];

const example = (): Record<string, unknown> =>
  JSON.parse(readFileSync("policy.json", "utf8")) as Record<string, unknown>;

describe("policy loading", () => {
  it.each(Object.keys(example()))("rejects a policy without %s, naming it", (key) => {
    const policy = example();
    delete policy[key];
    expect(() => parsePolicy(policy)).toThrow(new RegExp(key));
  });

  it.each(Object.keys(example()))("rejects %s set to null, naming it", (key) => {
    expect(() => parsePolicy({ ...example(), [key]: null })).toThrow(new RegExp(key));
  });

  it.each(["operatingVolatileMaxBps", "maxTokenShareBps"])(
    "%s accepts exactly 0 and 10000 and rejects NaN, Infinity, 1e21 and fractions",
    (key) => {
      expect(parsePolicy({ ...example(), [key]: 0 })).toHaveProperty(key, 0n);
      expect(parsePolicy({ ...example(), [key]: 10000 })).toHaveProperty(key, 10000n);
      for (const bad of [1e21, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => parsePolicy({ ...example(), [key]: bad }), String(bad)).toThrow(
          new RegExp(key),
        );
      }
    },
  );

  it("rejects operatingRunwayMonths of zero", () => {
    // SPEC-GAP: the plan gives no range; the review checklist says zero runway is invalid.
    expect(() => parsePolicy({ ...example(), operatingRunwayMonths: 0 })).toThrow(
      /operatingRunwayMonths/,
    );
  });

  it.each([-1, 1.5, Number.NaN, 0.5])("rejects vault index %s, naming the field", (bad) => {
    // SPEC-GAP: parsePolicy has no multisig, so "a vault the multisig cannot have" can only mean
    // outside the Squads index range 0..255 or not an integer.
    expect(() => parsePolicy({ ...example(), vaults: { operating: bad, reserve: 1 } })).toThrow(
      /vaults\.operating/,
    );
  });

  it("rejects extra or missing members inside vaults", () => {
    expect(() => parsePolicy({ ...example(), vaults: { operating: 0 } })).toThrow(/vaults/);
    expect(() =>
      parsePolicy({ ...example(), vaults: { operating: 0, reserve: 1, spare: 2 } }),
    ).toThrow(/vaults/);
  });

  it.each(["", "-1", "1.2.3"])("rejects decimal string %j", (bad) => {
    expect(() => parsePolicy({ ...example(), monthlyBurnUsd: bad })).toThrow(/monthlyBurnUsd/);
  });
});

describe("freshness (invariant 5)", () => {
  const NEEDS_BOTH: Holding[] = [holdWhole(0, "tJUP", 40_000n), holdWhole(1, "tUSDC", 100_000n)];

  it("a source 301 s old reports age and limit, and drops every transfer", () => {
    const now = new Date(Date.parse(FETCHED_AT) + 301_000);
    const plan = run(testSnapshot(NEEDS_BOTH), testPolicy(), TIME_LOCK_OK, now);
    const stale = breach(plan, "stale_data");
    expect([stale.ageSeconds, stale.maxSeconds]).toEqual([301, 300]);
    expect(plan.transfersBlocked).toBe(true);
    expect(transfers(plan)).toEqual([]);
  });

  it("maxDataAgeSeconds comes from the policy", () => {
    const tight = testPolicy({ maxDataAgeSeconds: 10 });
    const ten = new Date(Date.parse(FETCHED_AT) + 10_000);
    const eleven = new Date(Date.parse(FETCHED_AT) + 11_000);
    expect(run(testSnapshot(NEEDS_BOTH), tight, TIME_LOCK_OK, ten).transfersBlocked).toBe(false);
    expect(run(testSnapshot(NEEDS_BOTH), tight, TIME_LOCK_OK, eleven).transfersBlocked).toBe(true);
  });

  it("a stale plan keeps the alerts of the other rules", () => {
    const snapshot = testSnapshot(
      [...NEEDS_BOTH, holdWhole(1, "tJUP", 400_000n)],
      testMarket({ risk: { tJUP: { freezeAuthority: "yes" } } }),
    );
    const plan = run(
      snapshot,
      testPolicy(),
      TIME_LOCK_OK,
      new Date(Date.parse(FETCHED_AT) + 10_000_000),
    );
    expect(plan.transfersBlocked).toBe(true);
    expect(kinds(plan)).toEqual(
      expect.arrayContaining(["risky_token", "concentration", "stale_data"]),
    );
    const alerted = plan.remedies.flatMap((r) => (r.kind === "alert" ? [r.breach] : []));
    expect(alerted).toEqual(expect.arrayContaining(["risky_token", "concentration"]));
  });

  it("an unpriced zero-balance row (unheld SOL) keeps the concentration alert, no throw", () => {
    const market = testMarket();
    market.prices!.prices.delete(SOL.priceMint);
    const plan = run(testSnapshot([...NEEDS_BOTH, holdWhole(1, "tJUP", 400_000n)], market));
    expect(plan.transfersBlocked).toBe(true);
    expect(kinds(plan)).toContain("concentration");
  });

  it("a held token with no price: no concentration verdict, no throw, transfers blocked", () => {
    const market = testMarket();
    market.prices!.prices.delete(TOKENS.tJUP.priceMint);
    const plan = run(testSnapshot([...NEEDS_BOTH, holdWhole(1, "tJUP", 400_000n)], market));
    expect(plan.transfersBlocked).toBe(true);
    expect(kinds(plan)).not.toContain("concentration");
  });

  it("an unparseable fetchedAt in a source blocks transfers instead of passing as fresh", () => {
    const market = testMarket();
    market.prices!.source.fetchedAt = "not a date";
    const plan = run(testSnapshot(NEEDS_BOTH, market));
    expect(plan.transfersBlocked).toBe(true);
    expect(transfers(plan)).toEqual([]);
  });

  it("an unparseable fetchedAt in the time-lock source blocks transfers", () => {
    const timeLock: TimeLock = { seconds: 60, source: { endpoint: "rpc", fetchedAt: "garbage" } };
    const plan = run(testSnapshot(NEEDS_BOTH), testPolicy(), timeLock);
    expect(plan.transfersBlocked).toBe(true);
    expect(transfers(plan)).toEqual([]);
  });

  it("no price response at all is missing_data and blocks transfers", () => {
    const market = testMarket();
    (market as unknown as { prices: null }).prices = null;
    const plan = run(testSnapshot(NEEDS_BOTH, market));
    expect(kinds(plan)).toContain("missing_data");
    expect(transfers(plan)).toEqual([]);
  });

  it("every snapshot problem is reported, not only the first", () => {
    const plan = run(
      testSnapshot(NEEDS_BOTH, testMarket({ problems: ["problem one", "problem two"] })),
    );
    expect(plan.breaches.filter((b) => b.kind === "missing_data").length).toBeGreaterThanOrEqual(2);
  });

  it("a stale liquidity source of a held token blocks transfers", () => {
    const market = testMarket();
    market.liquidity.get(TOKENS.tJUP.priceMint)!.source.fetchedAt = "2026-12-11T00:00:00.000Z";
    const plan = run(testSnapshot(NEEDS_BOTH, market));
    expect(plan.transfersBlocked).toBe(true);
    expect(transfers(plan)).toEqual([]);
  });

  it("evaluatedAt is the supplied now, not the wall clock", () => {
    expect(run(testSnapshot(BASE)).evaluatedAt).toBe(NOW.toISOString());
  });
});

/** Zero rows so policy vaults 2 and 3 exist in the snapshot (a missing vault blocks transfers). */
const EMPTY_2_3: Holding[] = [2, 3].flatMap((v) => [hold(v, "SOL", 0n), hold(v, "tUSDC", 0n)]);

describe("runway", () => {
  it("exactly at target is no breach; one base unit short moves exactly one base unit", () => {
    const at = run(testSnapshot([holdWhole(0, "tUSDC", 60_000n), holdWhole(1, "tUSDC", 50_000n)]));
    expect(kinds(at)).not.toContain("operating_runway");
    expect(transfers(at)).toEqual([]);
    const short = run(
      testSnapshot([hold(0, "tUSDC", 60_000n * USD - 1n), holdWhole(1, "tUSDC", 50_000n)]),
    );
    expect(breach(short, "operating_runway").haveMicroUsd).toBe(60_000n * USD - 1n);
    expect(transfers(short)).toMatchObject([
      { symbol: "tUSDC", amount: 1n, fromVault: 1, toVault: 0 },
    ]);
  });

  it("a fractional monthlyBurnUsd is multiplied by the months exactly", () => {
    const plan = run(
      testSnapshot([holdWhole(1, "tUSDC", 1_000_000n)]),
      testPolicy({ monthlyBurnUsd: "1234.5", operatingRunwayMonths: 4 }),
    );
    expect(breach(plan, "operating_runway").needMicroUsd).toBe(4938n * USD);
    expect(transfers(plan)[0]!.amount).toBe(4938n * USD);
  });

  it("SOL in the operating vault does not count toward the stablecoin runway", () => {
    const plan = run(testSnapshot([holdWhole(0, "SOL", 10_000n), holdWhole(1, "tUSDC", 100_000n)]));
    expect(breach(plan, "operating_runway").haveMicroUsd).toBe(0n);
  });

  it("a reserve that holds only SOL or volatile tokens gives no transfer", () => {
    const plan = run(
      testSnapshot([
        holdWhole(1, "SOL", 1_000_000n),
        holdWhole(1, "tJUP", 1_000_000n),
        hold(1, "tUSDC", 0n),
      ]),
    );
    expect(kinds(plan)).toContain("operating_runway");
    expect(transfers(plan).filter((t) => t.breach === "operating_runway")).toEqual([]);
  });

  it("uses the policy's vault indexes and never sources from a vault it does not name", () => {
    const policy = testPolicy({ vaults: { operating: 2, reserve: 3 } });
    const plan = run(
      testSnapshot([
        holdWhole(0, "tUSDC", 60_000n),
        holdWhole(1, "tUSDC", 900_000n),
        holdWhole(3, "tUSDC", 100_000n),
        ...EMPTY_2_3,
      ]),
      policy,
    );
    expect(breach(plan, "operating_runway").haveMicroUsd).toBe(0n);
    expect(transfers(plan)).toMatchObject([{ fromVault: 3, toVault: 2, amount: 60_000n * USD }]);
  });

  it("funds only in a vault outside the policy give no transfer", () => {
    const policy = testPolicy({ vaults: { operating: 2, reserve: 3 } });
    expect(
      transfers(run(testSnapshot([holdWhole(7, "tUSDC", 900_000n), ...EMPTY_2_3]), policy)),
    ).toEqual([]);
  });
});

describe("volatility", () => {
  it("exactly at the cap is no breach; one base unit over moves the smallest fixing amount", () => {
    const at = run(testSnapshot([holdWhole(0, "tUSDC", 70_000n), holdWhole(0, "tJUP", 15_000n)]));
    expect(kinds(at)).not.toContain("operating_volatility");
    const over = run(
      testSnapshot([holdWhole(0, "tUSDC", 70_000n), hold(0, "tJUP", 15_000n * USD + 1n)]),
    );
    const b = breach(over, "operating_volatility");
    expect([b.volatileMicroUsd, b.totalMicroUsd]).toEqual([
      30_000n * USD + 2n,
      100_000n * USD + 2n,
    ]);
    expect(transfers(over)).toMatchObject([
      { symbol: "tJUP", fromVault: 0, toVault: 1, amount: 1n },
    ]);
  });

  it("when the top-up is not enough the excess is E = ceil((10000V - XT) / (10000 - X)), rounded up", () => {
    const plan = run(
      testSnapshot([holdWhole(0, "tJUP", 40_000n), holdWhole(1, "tUSDC", 100_000n)]),
    );
    // after the $60,000 top-up: V = 80,000, T = 140,000; 2 micro-USD per tJUP base unit.
    const e = ceilDiv(80_000n * USD * 10_000n - 3_000n * 140_000n * USD, 7_000n);
    const vol = transfers(plan).find((t) => t.breach === "operating_volatility")!;
    expect(vol.amount).toBe(ceilDiv(e, 2n));
    expect(vol.valueMicroUsd).toBe(e);
  });

  it("volatile holdings in the reserve do not count toward vault 0's share", () => {
    const plan = run(testSnapshot([...BASE, holdWhole(1, "tJUP", 1_000_000n)]));
    expect(kinds(plan)).not.toContain("operating_volatility");
  });

  it("a cap of 0 bps moves every non-SOL volatile token out; a cap of 10000 never breaches", () => {
    const zero = run(testSnapshot(BASE), testPolicy({ operatingVolatileMaxBps: 0n }));
    expect(transfers(zero)).toMatchObject([{ symbol: "tJUP", amount: 10_000n * USD }]);
    const full = run(
      testSnapshot([holdWhole(0, "tUSDC", 60_000n), holdWhole(0, "tJUP", 900_000n)]),
      testPolicy({ operatingVolatileMaxBps: 10_000n }),
    );
    expect(kinds(full)).not.toContain("operating_volatility");
  });
});

describe("combined plan", () => {
  it("never moves one mint twice or in both directions, and never drains the stablecoin it tops up", () => {
    const plan = run(
      testSnapshot([
        holdWhole(0, "tUSDC", 100n),
        holdWhole(0, "tJUP", 40_000n),
        hold(0, "tBONK", 50_000_000_000_000n),
        holdWhole(1, "tUSDC", 100_000n),
        holdWhole(1, "tJUP", 5n),
      ]),
    );
    expect(transfers(plan).length).toBeGreaterThan(1);
    const perMint = transfers(plan).map((t) => t.mint);
    expect(new Set(perMint).size).toBe(perMint.length);
    expect(transfers(plan).filter((t) => t.symbol === "tUSDC" && t.fromVault === 0)).toEqual([]);
  });

  it("does not mutate its inputs", () => {
    const snapshot = testSnapshot([holdWhole(0, "tJUP", 40_000n), holdWhole(1, "tUSDC", 100_000n)]);
    const policy = testPolicy();
    const before = [structuredClone(snapshot), structuredClone(policy)];
    run(snapshot, policy);
    expect([snapshot, policy]).toEqual(before);
  });
});

const withLock = (seconds: number, policy = testPolicy()) =>
  run(testSnapshot(BASE), policy, { ...TIME_LOCK_OK, seconds });

describe("risk rules are alert-only and exact at their boundaries", () => {
  it("concentration at exactly the cap is no breach, above it is, and only an alert", () => {
    const at = run(testSnapshot([holdWhole(0, "tUSDC", 60_000n), holdWhole(1, "tJUP", 30_000n)]));
    expect(kinds(at)).not.toContain("concentration");
    // 50.0008%: over the cap by less than one bps, so the comparison must be exact.
    const over = run(testSnapshot([holdWhole(0, "tUSDC", 60_000n), holdWhole(1, "tJUP", 30_001n)]));
    expect(breach(over, "concentration").symbol).toBe("tJUP");
    expect(breach(over, "concentration").shareBps).toBe(5001n);
    expect(transfers(over)).toEqual([]);
  });

  it("concentration counts SOL in the whole-treasury denominator", () => {
    // tJUP $70,000 of $170,000 = 41% with SOL; 53.8% if SOL were left out.
    const plan = run(
      testSnapshot([
        holdWhole(0, "tUSDC", 60_000n),
        holdWhole(1, "tJUP", 35_000n),
        holdWhole(1, "SOL", 400n),
      ]),
    );
    expect(kinds(plan)).not.toContain("concentration");
  });

  it("mint authority alerts even when blockFreezeAuthority is false", () => {
    const plan = run(
      testSnapshot(BASE, testMarket({ risk: { tJUP: { mintAuthority: "yes" } } })),
      testPolicy({ blockFreezeAuthority: false }),
    );
    expect(plan.breaches).toContainEqual(
      expect.objectContaining({ kind: "risky_token", symbol: "tJUP", reason: "mint_authority" }),
    );
  });

  it("the trusted-issuer exemption is by mint: another trusted mint does not exempt tUSDC", () => {
    const plan = run(
      testSnapshot(
        BASE,
        testMarket({ risk: { tUSDC: { freezeAuthority: "yes", mintAuthority: "yes" } } }),
      ),
      testPolicy({ trustedIssuers: [MINTS.JUP] }),
    );
    const reasons = plan.breaches.flatMap((b) =>
      b.kind === "risky_token" && b.symbol === "tUSDC" ? [b.reason] : [],
    );
    expect(reasons.toSorted()).toEqual(["freeze_authority", "mint_authority"]);
  });

  it("GT score exactly at the minimum (also written 50.000) passes; just under alerts", () => {
    for (const gtScore of ["50", "50.000"]) {
      const ok = run(testSnapshot(BASE, testMarket({ risk: { tJUP: { gtScore } } })));
      expect(kinds(ok)).not.toContain("risky_token");
    }
    const under = run(
      testSnapshot(BASE, testMarket({ risk: { tJUP: { gtScore: "49.999999999" } } })),
    );
    expect(under.breaches).toContainEqual(
      expect.objectContaining({ kind: "risky_token", symbol: "tJUP", reason: "low_gt_score" }),
    );
  });

  it("a zero balance does not count as held for risk checks", () => {
    const plan = run(
      testSnapshot(
        [...BASE, hold(0, "tBONK", 0n)],
        testMarket({ risk: { tBONK: { freezeAuthority: "yes" } } }),
      ),
    );
    expect(kinds(plan)).not.toContain("risky_token");
  });

  it("thin liquidity: exactly 250,000 passes, 249,999.99 alerts with exact micro-USD", () => {
    const equal = run(testSnapshot(BASE, testMarket({ topPoolUsd: { tJUP: "250000" } })));
    expect(kinds(equal)).not.toContain("thin_liquidity");
    const below = run(testSnapshot(BASE, testMarket({ topPoolUsd: { tJUP: "249999.99" } })));
    expect(breach(below, "thin_liquidity")).toMatchObject({
      symbol: "tJUP",
      liquidityMicroUsd: 249_999_990_000n,
      minMicroUsd: 250_000n * USD,
    });
  });

  it("time lock: 59 s alerts, 60 s and above pass, a 0 s lock alerts, minimum 0 never alerts", () => {
    expect(breach(withLock(59), "weak_time_lock")).toMatchObject({ seconds: 59, minSeconds: 60 });
    expect(kinds(withLock(0))).toContain("weak_time_lock");
    for (const seconds of [60, 61, 86_400])
      expect(kinds(withLock(seconds))).not.toContain("weak_time_lock");
    expect(kinds(withLock(0, testPolicy({ minTimeLockSeconds: 0 })))).not.toContain(
      "weak_time_lock",
    );
  });
});

describe("determinism", () => {
  const SCENARIO: Holding[] = [
    holdWhole(0, "tJUP", 40_000n),
    hold(0, "tBONK", 50_000_000_000_000n),
    holdWhole(0, "SOL", 3n),
    holdWhole(1, "tUSDC", 100_000n),
    holdWhole(1, "tJUP", 70_000n),
    holdWhole(1, "SOL", 2n),
  ];

  it("the same inputs and any order of holdings give the same plan", () => {
    const base = run(testSnapshot(SCENARIO));
    expect(run(testSnapshot(SCENARIO))).toEqual(base);
    expect(run(testSnapshot(SCENARIO.toReversed()))).toEqual(base);
    expect(run(testSnapshot([...SCENARIO.slice(2), ...SCENARIO.slice(0, 2)]))).toEqual(base);
  });

  it("several concentration breaches come out in the same order for any holdings order", () => {
    const policy = testPolicy({ maxTokenShareBps: 100n });
    const base = run(testSnapshot(SCENARIO), policy);
    expect(kinds(base).filter((k) => k === "concentration").length).toBeGreaterThan(1);
    const swapped = [SCENARIO[1]!, SCENARIO[0]!, ...SCENARIO.slice(2)]; // tBONK before tJUP
    expect(run(testSnapshot(swapped), policy).breaches).toEqual(base.breaches);
  });

  it("equally valued volatile holdings are tie-broken the same way in every order", () => {
    // tJUP 5,000 = $10,000 and tBONK 500,000,000 = $10,000.
    const holdings = [
      holdWhole(0, "tUSDC", 20_000n),
      holdWhole(0, "tJUP", 5_000n),
      hold(0, "tBONK", 50_000_000_000_000n),
    ];
    expect(transfers(run(testSnapshot(holdings.toReversed())))).toEqual(
      transfers(run(testSnapshot(holdings))),
    );
  });
});

describe("exactness (invariant 8)", () => {
  it("a runway top-up beyond 2^53 base units stays exact", () => {
    const burn = 9_007_199_254_740_993n; // 2^53 + 1 dollars
    const plan = run(
      testSnapshot([hold(1, "tUSDC", 2n ** 80n)]),
      testPolicy({ monthlyBurnUsd: burn.toString(), operatingRunwayMonths: 1 }),
    );
    expect(breach(plan, "operating_runway").needMicroUsd).toBe(burn * USD);
    expect(transfers(plan)[0]).toMatchObject({ amount: burn * USD, valueMicroUsd: burn * USD });
  });

  it("volatility maths on 2^70 base units is exact", () => {
    const plan = run(testSnapshot([holdWhole(0, "tUSDC", 60_000n), hold(0, "tJUP", 2n ** 70n)]));
    const v = 2n ** 70n * 2n;
    const b = breach(plan, "operating_volatility");
    expect([b.volatileMicroUsd, b.totalMicroUsd]).toEqual([v, v + 60_000n * USD]);
    // Shown rounded up (never understates the risk), like concentration.
    expect(b.shareBps).toBe(ceilDiv(v * 10_000n, v + 60_000n * USD));
    const e = ceilDiv(10_000n * v - 3_000n * (v + 60_000n * USD), 7_000n);
    expect(transfers(plan).find((t) => t.breach === "operating_volatility")!.amount).toBe(
      ceilDiv(e, 2n),
    );
  });
});
