/** Small shared helpers for the policy rules: holding values and the sources numbers come from. */
import type { Source } from "../coingecko/parse.ts";
import { SOL } from "../treasury/balances.ts";
import type { Snapshot, ValuedHolding } from "../treasury/snapshot.ts";

/** Vault balances come from Solana RPC at snapshot time. */
export function balancesSource(snapshot: Snapshot): Source {
  return { endpoint: "solana-rpc:vault-balances", fetchedAt: snapshot.takenAt };
}

/** Sources behind any USD value: the balances and the CoinGecko price call. */
export function valueSources(snapshot: Snapshot): Source[] {
  const prices = snapshot.market.prices?.source;
  return prices ? [prices, balancesSource(snapshot)] : [balancesSource(snapshot)];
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

/** One entry per token held anywhere in the treasury (amount > 0), in first-seen order. */
export function heldTokens(holdings: ValuedHolding[]): ValuedHolding[][] {
  const bySymbol = new Map<string, ValuedHolding[]>();
  for (const h of holdings) {
    if (h.amount === 0n) continue;
    bySymbol.set(h.symbol, [...(bySymbol.get(h.symbol) ?? []), h]);
  }
  return [...bySymbol.values()];
}
