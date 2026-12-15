/** Small shared helpers for the policy rules: holding values and the sources numbers come from. */
import type { Source } from "../coingecko/parse.ts";
import { SOL } from "../treasury/balances.ts";
import type { Snapshot, ValuedHolding } from "../treasury/snapshot.ts";

/** Vault balances come from Solana RPC at snapshot time. */
export function balancesSource(snapshot: Snapshot): Source {
  return { endpoint: "solana-rpc:vault-balances", fetchedAt: snapshot.takenAt };
}

/** Sources behind any USD value: the balances, the CoinGecko price call and any fallback prices. */
export function valueSources(snapshot: Snapshot): Source[] {
  const prices = snapshot.market.prices;
  if (!prices) return [balancesSource(snapshot)];
  return [prices.source, ...prices.fallbacks.values(), balancesSource(snapshot)];
}

/**
 * A holding's value. Rules that value holdings only run when the snapshot has no problems, so every
 * holding is priced; an unpriced one here is a bug, never $0 (invariant 5).
 */
export function valueOf(h: ValuedHolding): bigint {
  if (h.valueMicroUsd === null) throw new Error(`unpriced holding ${h.symbol} reached the policy`);
  return h.valueMicroUsd;
}

export function sumValues(holdings: ValuedHolding[]): bigint {
  return holdings.reduce((total, h) => total + valueOf(h), 0n);
}

export function isSol(h: { mint: string }): boolean {
  return h.mint === SOL.mint;
}

/**
 * One entry per token held anywhere in the treasury (amount > 0), sorted by mint. Grouped by
 * mint: symbols are not unique on Solana, so two mints sharing one must not merge.
 */
export function heldTokens(holdings: ValuedHolding[]): ValuedHolding[][] {
  const byMint = new Map<string, ValuedHolding[]>();
  for (const h of holdings) {
    if (h.amount === 0n) continue;
    byMint.set(h.mint, [...(byMint.get(h.mint) ?? []), h]);
  }
  // Sorted by mint, so breaches come out in the same order whatever order the RPC listed holdings.
  return [...byMint.entries()]
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, hs]) => hs);
}
