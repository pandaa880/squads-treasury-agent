/**
 * The two rules a vault-to-vault transfer can fix, planned together:
 * 1. Runway: stablecoins in the operating vault ≥ monthly burn × months. Shortfall comes from the
 *    reserve's stablecoins (policy order), rounded up, capped by the reserve balance.
 * 2. Volatility: non-stable share of the operating vault ≤ max, measured after the runway top-up.
 *    Excess E = ceil((10000·V − X·T) / (10000 − X)) moves to the reserve, largest holding first.
 *    SOL counts as volatile but never moves (it pays fees).
 * Only call with complete data: every holding priced (see freshness.ts).
 */
import {
  ceilDiv,
  microUsdToBaseUnitsCeil,
  parseUsdToMicro,
  valueMicroUsd,
} from "../money/index.ts";
import type { Snapshot, ValuedHolding } from "../treasury/snapshot.ts";
import type { Breach, Policy, Transfer } from "./types.ts";
import { isSol, sumValues, valueOf, valueSources } from "./values.ts";

const BPS = 10_000n;

export type Rebalance = { breaches: Breach[]; transfers: Transfer[] };

export function rebalance(snapshot: Snapshot, policy: Policy): Rebalance {
  const runway = planRunway(snapshot, policy);
  const toppedUp = runway.transfers.reduce((sum, t) => sum + t.valueMicroUsd, 0n);
  const volatility = planVolatility(snapshot, policy, toppedUp);
  return {
    breaches: [...runway.breaches, ...volatility.breaches],
    transfers: [...runway.transfers, ...volatility.transfers],
  };
}

function inVault(snapshot: Snapshot, vaultIndex: number): ValuedHolding[] {
  return snapshot.holdings.filter((h) => h.vaultIndex === vaultIndex);
}

function planRunway(snapshot: Snapshot, policy: Policy): Rebalance {
  const { operating, reserve } = policy.vaults;
  const isStable = (h: ValuedHolding) => policy.stablecoins.includes(h.symbol);
  const have = sumValues(inVault(snapshot, operating).filter(isStable));
  const need = parseUsdToMicro(policy.monthlyBurnUsd) * BigInt(policy.operatingRunwayMonths);
  if (have >= need) return { breaches: [], transfers: [] };

  const order = (h: ValuedHolding) => policy.stablecoins.indexOf(h.symbol);
  const sources = inVault(snapshot, reserve)
    .filter(isStable)
    .toSorted((a, b) => order(a) - order(b));
  const cover = coverValue(need - have, sources, operating, "operating_runway");
  const breach: Breach = {
    kind: "operating_runway",
    haveMicroUsd: have,
    needMicroUsd: need,
    shortfallAfterPlanMicroUsd: cover.remaining,
    sources: valueSources(snapshot),
  };
  return { breaches: [breach], transfers: cover.transfers };
}

function planVolatility(snapshot: Snapshot, policy: Policy, toppedUp: bigint): Rebalance {
  const { operating, reserve } = policy.vaults;
  const holdings = inVault(snapshot, operating);
  const nonStable = holdings.filter((h) => !policy.stablecoins.includes(h.symbol));
  const volatile = sumValues(nonStable);
  const total = sumValues(holdings);
  const max = policy.operatingVolatileMaxBps;
  // Judged and sized against the vault after the runway top-up, which already lowers the share:
  // when the top-up alone brings it under the cap there is no volatility breach. The breach still
  // reports the vault as it is now (the snapshot facts the explanation cites).
  const after = total + toppedUp;
  if (after === 0n || volatile * BPS <= max * after) return { breaches: [], transfers: [] };
  const excess = ceilDiv(volatile * BPS - max * after, BPS - max);
  const movable = nonStable
    .filter((h) => !isSol(h) && valueOf(h) > 0n)
    .toSorted(
      (a, b) =>
        compareBigint(valueOf(b), valueOf(a)) ||
        byText(a.symbol, b.symbol) ||
        byText(a.mint, b.mint),
    );
  const cover = coverValue(excess, movable, reserve, "operating_volatility");
  const breach: Breach = {
    kind: "operating_volatility",
    volatileMicroUsd: volatile,
    totalMicroUsd: total,
    shareBps: ceilDiv(volatile * BPS, total), // rounded up: never understates the risk
    maxBps: max,
    excessAfterPlanMicroUsd: cover.remaining,
    sources: valueSources(snapshot),
  };
  return { breaches: [breach], transfers: cover.transfers };
}

/**
 * Moves at least `target` micro-USD from `sources` (in order) to `toVault`. Each amount is rounded
 * up to cover the need and capped by that holding's balance; `remaining` is what could not be covered.
 */
function coverValue(
  target: bigint,
  sources: ValuedHolding[],
  toVault: number,
  breach: Transfer["breach"],
): { transfers: Transfer[]; remaining: bigint } {
  const transfers: Transfer[] = [];
  let remaining = target;
  for (const h of sources) {
    if (remaining === 0n) break;
    if (h.amount === 0n) continue;
    if (h.priceUsd === null) throw new Error(`unpriced holding ${h.symbol} reached the policy`);
    const wanted = microUsdToBaseUnitsCeil(remaining, h.decimals, h.priceUsd);
    const amount = wanted < h.amount ? wanted : h.amount;
    if (amount === 0n) continue;
    const value = valueMicroUsd(amount, h.decimals, h.priceUsd);
    remaining -= value < remaining ? value : remaining;
    transfers.push({
      kind: "transfer",
      breach,
      symbol: h.symbol,
      mint: h.mint,
      decimals: h.decimals,
      amount,
      fromVault: h.vaultIndex,
      toVault,
      valueMicroUsd: value,
    });
  }
  return { transfers, remaining };
}

function compareBigint(a: bigint, b: bigint): number {
  return a === b ? 0 : a > b ? 1 : -1;
}

/** Locale-independent order, so every runner gets the same plan. */
function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
