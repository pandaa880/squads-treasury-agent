import { describe, expect, it } from "vitest";
import { fetchMarket } from "../src/coingecko/market.ts";
import { ceilDiv, valueMicroUsd } from "../src/money/index.ts";
import { evaluate } from "../src/policy/evaluate.ts";
import { valueOf } from "../src/policy/values.ts";
import type { Breach, BreachKind, Plan, Policy, Transfer } from "../src/policy/types.ts";
import type { Holding } from "../src/treasury/balances.ts";
import { buildSnapshot, type Snapshot } from "../src/treasury/snapshot.ts";
import { FETCHED_AT, fixtureClient, MINTS } from "./helpers/coingecko.ts";
import {
  hold,
  holdWhole,
  NOW,
  type Sym,
  testMarket,
  testPolicy,
  testSnapshot,
  TIME_LOCK_OK,
} from "./helpers/policy.ts";

const USD = 1_000_000n; // micro-USD per dollar

function run(snapshot: Snapshot, policy: Policy = testPolicy(), timeLockSeconds = 60): Plan {
  return evaluate({
    snapshot,
    policy,
    timeLock: { ...TIME_LOCK_OK, seconds: timeLockSeconds },
    now: NOW,
  });
}

const kinds = (plan: Plan): BreachKind[] => plan.breaches.map((b) => b.kind);
const transfers = (plan: Plan): Transfer[] =>
  plan.remedies.filter((r): r is Transfer => r.kind === "transfer");
const alerts = (plan: Plan): BreachKind[] =>
  plan.remedies.flatMap((r) => (r.kind === "alert" ? [r.breach] : []));
function breach<K extends BreachKind>(plan: Plan, kind: K): Extract<Breach, { kind: K }> {
  const found = plan.breaches.find((b) => b.kind === kind);
  if (!found) throw new Error(`no ${kind} breach in ${kinds(plan).join(", ")}`);
  return found as Extract<Breach, { kind: K }>;
}

/** Applies a plan's transfers to the holdings, as executing the proposals would. */
function applyTransfers(holdings: Holding[], plan: Plan): Holding[] {
  const after = holdings.map((h) => ({ ...h }));
  for (const t of transfers(plan)) {
    const from = after.find((h) => h.vaultIndex === t.fromVault && h.symbol === t.symbol);
    const to = after.find((h) => h.vaultIndex === t.toVault && h.symbol === t.symbol);
    if (!from) throw new Error("transfer from a holding that does not exist");
    from.amount -= t.amount;
    if (to) to.amount += t.amount;
    else after.push({ ...from, vaultIndex: t.toVault, amount: t.amount });
  }
  return after;
}

/** Healthy: runway covered, vault 0 volatility 25%, no token over 50% of the treasury. */
const HEALTHY: Holding[] = [
  holdWhole(0, "tUSDC", 60_000n),
  holdWhole(0, "tJUP", 10_000n), // $20,000
  holdWhole(1, "tUSDC", 100_000n),
];

describe("evaluate: healthy treasury", () => {
  it("finds no breaches and plans nothing", () => {
    const plan = run(testSnapshot(HEALTHY));
    expect(plan).toEqual({
      breaches: [],
      remedies: [],
      transfersBlocked: false,
      evaluatedAt: NOW.toISOString(),
    });
  });

  it("an empty treasury still needs runway, and has nothing to move", () => {
    const plan = run(testSnapshot([hold(0, "tUSDC", 0n), hold(1, "tUSDC", 0n)]));
    expect(kinds(plan)).toEqual(["operating_runway"]);
    expect(transfers(plan)).toEqual([]);
    expect(alerts(plan)).toEqual(["operating_runway"]);
  });
});

describe("evaluate: operating runway", () => {
  it("tops vault 0 up from the reserve by exactly the shortfall", () => {
    const plan = run(
      testSnapshot([holdWhole(0, "tUSDC", 50_000n), holdWhole(1, "tUSDC", 40_000n)]),
    );
    expect(breach(plan, "operating_runway")).toMatchObject({
      haveMicroUsd: 50_000n * USD,
      needMicroUsd: 60_000n * USD,
      shortfallAfterPlanMicroUsd: 0n,
    });
    expect(transfers(plan)).toEqual([
      {
        kind: "transfer",
        breach: "operating_runway",
        symbol: "tUSDC",
        mint: "devnet-tUSDC",
        decimals: 6,
        amount: 10_000_000_000n,
        fromVault: 1,
        toVault: 0,
        valueMicroUsd: 10_000n * USD,
      },
    ]);
    expect(alerts(plan)).toEqual([]);
  });

  it("rounds the amount up so an off-peg price still covers the shortfall", () => {
    const market = testMarket({ prices: { tUSDC: "0.9997" } });
    const snap = testSnapshot(
      [holdWhole(0, "tUSDC", 50_000n), holdWhole(1, "tUSDC", 40_000n)],
      market,
    );
    const plan = run(snap);
    const [t] = transfers(plan);
    const usdc0 = snap.holdings.find((h) => h.vaultIndex === 0 && h.symbol === "tUSDC");
    const shortfall = 60_000n * USD - (usdc0?.valueMicroUsd ?? 0n);
    expect(t && valueMicroUsd(t.amount, 6, "0.9997")).toBeGreaterThanOrEqual(shortfall);
    expect(t && valueMicroUsd(t.amount - 1n, 6, "0.9997")).toBeLessThan(shortfall);
    expect(breach(plan, "operating_runway").shortfallAfterPlanMicroUsd).toBe(0n);
  });

  it("is capped by the reserve balance and keeps alerting about the rest", () => {
    const plan = run(testSnapshot([holdWhole(0, "tUSDC", 50_000n), holdWhole(1, "tUSDC", 3_000n)]));
    expect(transfers(plan).map((t) => t.amount)).toEqual([3_000_000_000n]);
    expect(breach(plan, "operating_runway").shortfallAfterPlanMicroUsd).toBe(7_000n * USD);
    expect(alerts(plan)).toEqual(["operating_runway"]);
  });

  it("never moves anything but a policy stablecoin for runway", () => {
    const plan = run(testSnapshot([holdWhole(0, "tUSDC", 1_000n), holdWhole(1, "tJUP", 900_000n)]));
    expect(transfers(plan).filter((t) => t.breach === "operating_runway")).toEqual([]);
    expect(alerts(plan)).toContain("operating_runway");
  });
});

describe("evaluate: operating volatility", () => {
  it("moves the exact excess so vault 0 ends at (not over) the cap", () => {
    // V = $60,000, T = $120,000, cap 30% → E = ceil((10000·V − 3000·T) / 7000) = $34,285.714286
    const holdings = [holdWhole(0, "tUSDC", 60_000n), holdWhole(0, "tJUP", 30_000n)];
    const plan = run(testSnapshot(holdings));
    expect(breach(plan, "operating_volatility")).toMatchObject({
      volatileMicroUsd: 60_000n * USD,
      totalMicroUsd: 120_000n * USD,
      shareBps: 5000n,
      maxBps: 3000n,
      excessAfterPlanMicroUsd: 0n,
    });
    expect(transfers(plan)).toMatchObject([
      { symbol: "tJUP", amount: 17_142_857_143n, fromVault: 0, toVault: 1 },
    ]);
    expect(vault0ShareBps(applyTransfers(holdings, plan))).toBeLessThanOrEqual(3000n);
  });

  it("moves the largest volatile holding first, then the next", () => {
    const holdings = [
      holdWhole(0, "tUSDC", 60_000n),
      holdWhole(0, "tJUP", 15_000n), // $30,000
      holdWhole(0, "tBONK", 2_000_000_000n), // $40,000
    ];
    const plan = run(testSnapshot(holdings));
    expect(transfers(plan).map((t) => t.symbol)).toEqual(["tBONK", "tJUP"]);
    expect(transfers(plan)[0]?.amount).toBe(200_000_000_000_000n); // the whole tBONK balance
    expect(vault0ShareBps(applyTransfers(holdings, plan))).toBeLessThanOrEqual(3000n);
  });

  it("counts SOL as volatile but never moves it", () => {
    const holdings = [holdWhole(0, "tUSDC", 60_000n), holdWhole(0, "SOL", 1_000n)]; // $100,000 SOL
    const plan = run(testSnapshot(holdings));
    expect(breach(plan, "operating_volatility").excessAfterPlanMicroUsd).toBeGreaterThan(0n);
    expect(transfers(plan)).toEqual([]);
    // SOL is also 62.5% of the treasury, so concentration alerts too.
    expect(alerts(plan)).toEqual(["operating_volatility", "concentration"]);
  });

  it("no volatility breach when the runway top-up alone brings vault 0 under the cap", () => {
    // Now: $15,000 of $45,000 volatile (33.3% > 30%). The $30,000 runway top-up makes it
    // $15,000 of $75,000 (20%), so the breach is measured after the top-up and is gone.
    const holdings = [
      holdWhole(0, "tUSDC", 30_000n),
      holdWhole(0, "tJUP", 7_500n), // $15,000
      holdWhole(1, "tUSDC", 40_000n),
    ];
    const plan = run(testSnapshot(holdings));
    expect(kinds(plan)).toContain("operating_runway");
    expect(kinds(plan)).not.toContain("operating_volatility");
    expect(transfers(plan).map((t) => t.breach)).toEqual(["operating_runway"]);
    expect(vault0ShareBps(applyTransfers(holdings, plan))).toBeLessThanOrEqual(3000n);
  });

  it("runs after the runway top-up, on the post-runway vault 0", () => {
    const holdings = [
      holdWhole(0, "tUSDC", 50_000n),
      holdWhole(0, "tJUP", 30_000n),
      holdWhole(1, "tUSDC", 40_000n),
    ];
    const plan = run(testSnapshot(holdings));
    // Breach reports the vault as it is now; the remedy sizes against the vault after the top-up.
    expect(breach(plan, "operating_volatility")).toMatchObject({
      totalMicroUsd: 110_000n * USD,
      shareBps: 5455n, // 5454.5 rounded up
    });
    expect(transfers(plan).map((t) => [t.breach, t.symbol, t.amount])).toEqual([
      ["operating_runway", "tUSDC", 10_000_000_000n],
      ["operating_volatility", "tJUP", 17_142_857_143n],
    ]);
    expect(vault0ShareBps(applyTransfers(holdings, plan))).toBeLessThanOrEqual(3000n);
  });
});

describe("evaluate: tokens are told apart by mint, not symbol", () => {
  it("two mints sharing a symbol are checked separately", () => {
    const other = { ...holdWhole(0, "tJUP", 1_000n), mint: "devnet-other", priceMint: MINTS.BONK };
    const market = testMarket({
      risk: { tJUP: { freezeAuthority: "yes" } },
      topPoolUsd: { tJUP: "1000000000", tBONK: "0" }, // the second "tJUP" is priced and risk-checked as BONK
    });
    const plan = run(testSnapshot([...HEALTHY, other], market));
    expect(plan.breaches.filter((b) => b.kind === "risky_token")).toHaveLength(1);
    expect(breach(plan, "thin_liquidity")).toMatchObject({ symbol: "tJUP" });
  });
});

describe("evaluate: alerts", () => {
  it("concentration: a volatile token over the max share of the whole treasury", () => {
    const plan = run(testSnapshot([holdWhole(0, "tUSDC", 60_000n), holdWhole(1, "tJUP", 50_000n)]));
    expect(breach(plan, "concentration")).toMatchObject({
      symbol: "tJUP",
      shareBps: 6250n,
      maxBps: 5000n,
    });
    expect(alerts(plan)).toEqual(["concentration"]);
  });

  it("concentration: stablecoins are exempt (a mostly-USDC treasury is the goal)", () => {
    const plan = run(testSnapshot([...HEALTHY, holdWhole(1, "tUSDC", 1_000_000n)]));
    expect(kinds(plan)).toEqual([]);
  });

  it("risky token: freeze and mint authority, unless the issuer is trusted", () => {
    const market = testMarket({
      risk: {
        tJUP: { freezeAuthority: "yes", mintAuthority: "yes" },
        tUSDC: { freezeAuthority: "yes", mintAuthority: "yes" },
      },
    });
    const plan = run(testSnapshot(HEALTHY, market));
    expect(plan.breaches.filter((b) => b.kind === "risky_token")).toEqual([
      expect.objectContaining({ symbol: "tJUP", reason: "freeze_authority" }),
      expect.objectContaining({ symbol: "tJUP", reason: "mint_authority" }),
    ]);
  });

  it("risky token: freeze authority is allowed when the policy says so", () => {
    const market = testMarket({ risk: { tJUP: { freezeAuthority: "yes" } } });
    const plan = run(testSnapshot(HEALTHY, market), testPolicy({ blockFreezeAuthority: false }));
    expect(kinds(plan)).toEqual([]);
  });

  it("risky token: a low GT score alerts even for a trusted issuer", () => {
    const market = testMarket({ risk: { tUSDC: { gtScore: "49.99" } } });
    const plan = run(testSnapshot(HEALTHY, market));
    expect(breach(plan, "risky_token")).toMatchObject({ symbol: "tUSDC", reason: "low_gt_score" });
  });

  it("risky token and liquidity: tokens the treasury does not hold are ignored", () => {
    const market = testMarket({
      risk: { tBONK: { freezeAuthority: "yes", gtScore: "1" } },
      topPoolUsd: { tBONK: "1" },
    });
    const plan = run(testSnapshot([...HEALTHY, hold(0, "tBONK", 0n)], market));
    expect(kinds(plan)).toEqual([]);
  });

  it("thin liquidity: the holding is too big a share of its top pool", () => {
    const market = testMarket({ topPoolUsd: { tJUP: "100000.5" } });
    const plan = run(testSnapshot(HEALTHY, market));
    expect(breach(plan, "thin_liquidity")).toMatchObject({
      symbol: "tJUP",
      liquidityMicroUsd: 100_000_500_000n,
      maxBps: 500n,
    });
  });

  it("weak time lock: below the policy minimum", () => {
    const plan = run(testSnapshot(HEALTHY), testPolicy(), 0);
    expect(breach(plan, "weak_time_lock")).toMatchObject({ seconds: 0, minSeconds: 60 });
    expect(breach(plan, "weak_time_lock").sources).toEqual([TIME_LOCK_OK.source]);
    expect(alerts(plan)).toEqual(["weak_time_lock"]);
  });

  it("every breach cites its sources", () => {
    const market = testMarket({ topPoolUsd: { tJUP: "1" } });
    const holdings = [holdWhole(0, "tUSDC", 1_000n), holdWhole(0, "tJUP", 50_000n)];
    const plan = run(testSnapshot(holdings, market));
    for (const b of plan.breaches) expect(b.sources.length).toBeGreaterThan(0);
    expect(breach(plan, "operating_runway").sources).toEqual(
      expect.arrayContaining([expect.objectContaining({ endpoint: "/token_price" })]),
    );
  });
});

describe("evaluate: missing or stale data (invariant 5)", () => {
  const SHORT = [holdWhole(0, "tUSDC", 50_000n), holdWhole(1, "tUSDC", 40_000n)];

  it("any snapshot problem blocks every transfer and becomes an alert", () => {
    const market = testMarket({ problems: ["no gt_score for X"] });
    const plan = run(testSnapshot(SHORT, market));
    expect(plan.transfersBlocked).toBe(true);
    expect(transfers(plan)).toEqual([]);
    expect(breach(plan, "missing_data")).toMatchObject({ what: "no gt_score for X" });
    expect(alerts(plan)).toContain("missing_data");
  });

  it("a missing price is never treated as $0", () => {
    const market = testMarket();
    market.prices?.prices.delete(MINTS.USDC);
    const plan = run(
      buildSnapshot(SHORT, { ...market, problems: ["no usable price"] }, FETCHED_AT),
    );
    expect(plan.transfersBlocked).toBe(true);
    expect(kinds(plan)).not.toContain("operating_runway");
  });

  it("data older than maxDataAgeSeconds blocks transfers", () => {
    const plan = evaluate({
      snapshot: testSnapshot(SHORT),
      policy: testPolicy(),
      timeLock: TIME_LOCK_OK,
      now: new Date(Date.parse(FETCHED_AT) + 301_000),
    });
    expect(plan.transfersBlocked).toBe(true);
    expect(transfers(plan)).toEqual([]);
    expect(breach(plan, "stale_data")).toMatchObject({ ageSeconds: 301, maxSeconds: 300 });
  });

  it("a policy stablecoin that is not a tracked token blocks transfers (typo safety)", () => {
    // "USDC" instead of "tUSDC": without the check, tUSDC would count as volatile and move out.
    const holdings = [holdWhole(0, "tUSDC", 60_000n), holdWhole(1, "tUSDC", 40_000n)];
    const plan = run(testSnapshot(holdings), testPolicy({ stablecoins: ["USDC"] }));
    expect(plan.transfersBlocked).toBe(true);
    expect(transfers(plan)).toEqual([]);
    expect(breach(plan, "missing_data").what).toMatch(/stablecoin "USDC"/);
  });

  it("an unpriced holding with no matching problem still blocks transfers, never $0", () => {
    const market = testMarket();
    market.prices?.prices.delete(MINTS.USDC);
    const snap = buildSnapshot(SHORT, market, FETCHED_AT); // problems left empty on purpose
    const plan = run(snap);
    expect(plan.transfersBlocked).toBe(true);
    expect(transfers(plan)).toEqual([]);
    expect(breach(plan, "missing_data").what).toMatch(/no price for tUSDC in vault 0/);
  });

  it("valueOf stays a hard assertion behind the gate", () => {
    const [h] = buildSnapshot(
      [holdWhole(0, "tUSDC", 1n)],
      { ...testMarket(), prices: null },
      FETCHED_AT,
    ).holdings;
    expect(() => h && valueOf(h)).toThrow(/unpriced/);
  });

  it("a policy vault missing from the snapshot blocks transfers (never looks like $0)", () => {
    const plan = run(testSnapshot(SHORT), testPolicy({ vaults: { operating: 2, reserve: 1 } }));
    expect(plan.transfersBlocked).toBe(true);
    expect(transfers(plan)).toEqual([]);
    expect(breach(plan, "missing_data").what).toMatch(/vault 2/);
  });

  it.each([
    ["300 s old", -300_000, false],
    ["300.5 s old", -300_500, true],
    ["300.5 s in the future", 300_500, true],
  ])("data %s: stale = %s (exact, symmetric)", (_, offsetMs, stale) => {
    const market = testMarket();
    if (market.prices)
      market.prices.source = {
        ...market.prices.source,
        fetchedAt: new Date(NOW.getTime() + offsetMs).toISOString(),
      };
    const plan = run(testSnapshot(SHORT, market));
    expect(kinds(plan).includes("stale_data")).toBe(stale);
  });

  it.each([
    ["the time lock read", "timeLock"],
    ["one CoinGecko risk call", "risk"],
    ["the price call, from the future", "future"],
  ] as const)("only %s out of date still blocks transfers", (_, which) => {
    const old = new Date(Date.parse(FETCHED_AT) - 400_000).toISOString();
    const market = testMarket();
    const jup = market.risk.get(MINTS.JUP);
    if (which === "risk" && jup)
      market.risk.set(MINTS.JUP, { ...jup, source: { ...jup.source, fetchedAt: old } });
    if (which === "future" && market.prices)
      market.prices.source = {
        ...market.prices.source,
        fetchedAt: new Date(NOW.getTime() + 400_000).toISOString(),
      };
    const timeLock =
      which === "timeLock"
        ? { ...TIME_LOCK_OK, source: { ...TIME_LOCK_OK.source, fetchedAt: old } }
        : TIME_LOCK_OK;
    const plan = evaluate({
      snapshot: testSnapshot(SHORT, market),
      policy: testPolicy(),
      timeLock,
      now: NOW,
    });
    expect(plan.transfersBlocked).toBe(true);
    expect(transfers(plan)).toEqual([]);
    expect(kinds(plan)).toContain("stale_data");
  });

  it("an unreadable timestamp is missing data", () => {
    const snap = { ...testSnapshot(SHORT), takenAt: "yesterday-ish" };
    const plan = run(snap);
    expect(plan.transfersBlocked).toBe(true);
    expect(kinds(plan)).toContain("missing_data");
  });
});

describe("evaluate: captured CoinGecko data (demo treasury)", () => {
  it("finds runway, volatility, JUP pool share and the weak time lock; small BONK position is fine; USDC is trusted", async () => {
    const market = await fetchMarket(fixtureClient, [MINTS.USDC, MINTS.JUP, MINTS.BONK, MINTS.SOL]);
    const holdings = [
      holdWhole(0, "SOL", 1n), // held SOL is risk-checked as wrapped SOL: no authority alerts
      holdWhole(0, "tUSDC", 50_000n),
      holdWhole(0, "tJUP", 400_000n),
      holdWhole(0, "tBONK", 2_000_000_000n),
      hold(1, "SOL", 0n),
      holdWhole(1, "tUSDC", 40_000n),
    ];
    const plan = run(buildSnapshot(holdings, market, FETCHED_AT), testPolicy(), 0);
    expect(plan.transfersBlocked).toBe(false);
    expect(kinds(plan).toSorted()).toEqual([
      "operating_runway",
      "operating_volatility",
      "thin_liquidity",
      "weak_time_lock",
    ]);
    // ~$76k of tJUP is 5.8% of JUP's best pool (over 5%); ~$3.7k of tBONK is a tiny share of its pool.
    expect(breach(plan, "thin_liquidity")).toMatchObject({ symbol: "tJUP", shareBps: 582n });
    expect(transfers(plan).map((t) => [t.breach, t.symbol])).toEqual([
      ["operating_runway", "tUSDC"],
      ["operating_volatility", "tJUP"],
    ]);
  });
});

describe("evaluate: transfer safety (seeded random treasuries)", () => {
  const SYMBOLS: Sym[] = ["tUSDC", "tJUP", "tBONK", "SOL"];

  it("transfers are positive, within balance, between policy vaults only, never SOL", () => {
    const random = seeded(20261212);
    const amount = () =>
      BigInt(Math.floor(random() * 1e6)) * 10n ** BigInt(Math.floor(random() * 12));
    for (let i = 0; i < 300; i++) {
      const holdings = [0, 1].flatMap((v) => SYMBOLS.map((s) => hold(v, s, amount())));
      const market = testMarket({
        prices: {
          tUSDC: (0.98 + random() * 0.04).toFixed(6),
          tJUP: (0.01 + random() * 5).toFixed(9),
        },
      });
      const plan = run(testSnapshot(holdings, market));
      const moved = new Map<string, bigint>();
      for (const t of transfers(plan)) {
        expect(t.amount).toBeGreaterThan(0n);
        expect(t.symbol).not.toBe("SOL");
        expect([
          [1, 0],
          [0, 1],
        ]).toContainEqual([t.fromVault, t.toVault]);
        const key = `${t.fromVault}:${t.symbol}`;
        moved.set(key, (moved.get(key) ?? 0n) + t.amount);
      }
      for (const [key, total] of moved) {
        const [vault, symbol] = key.split(":");
        const balance = holdings.find((h) => `${h.vaultIndex}` === vault && h.symbol === symbol);
        expect(total).toBeLessThanOrEqual(balance?.amount ?? 0n);
      }
      const runway = plan.breaches.find((b) => b.kind === "operating_runway");
      if (runway?.kind === "operating_runway" && runway.shortfallAfterPlanMicroUsd === 0n) {
        const after = testSnapshot(applyTransfers(holdings, plan), market).holdings;
        const stable = after
          .filter((h) => h.vaultIndex === 0 && h.symbol === "tUSDC")
          .reduce((sum, h) => sum + (h.valueMicroUsd ?? 0n), 0n);
        expect(stable).toBeGreaterThanOrEqual(runway.needMicroUsd);
      }
      const vol = plan.breaches.find((b) => b.kind === "operating_volatility");
      if (vol?.kind === "operating_volatility" && vol.excessAfterPlanMicroUsd === 0n) {
        expect(vault0ShareBps(applyTransfers(holdings, plan), market)).toBeLessThanOrEqual(3000n);
      }
    }
  });
});

/** Non-stable share of vault 0, valued with `market` (default test prices if omitted). */
function vault0ShareBps(holdings: Holding[], market = testMarket()): bigint {
  const valued = testSnapshot(holdings, market).holdings.filter((h) => h.vaultIndex === 0);
  const value = (h: (typeof valued)[number]) => h.valueMicroUsd ?? 0n;
  const total = valued.reduce((sum, h) => sum + value(h), 0n);
  const volatile = valued.filter((h) => h.symbol !== "tUSDC").reduce((s, h) => s + value(h), 0n);
  return ceilDiv(volatile * 10_000n, total); // rounded up: a share just over the cap fails `<=`
}

/** mulberry32: a tiny deterministic PRNG, so failures reproduce. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
