/**
 * Treasury value and token prices for the size rule, taken from a treasury snapshot. Without a
 * snapshot, or with a price missing, a transfer is reported as unpriced, never as $0.
 */
import type { Source } from "../coingecko/parse.ts";
import { type Snapshot, totalMicroUsd } from "../treasury/snapshot.ts";

export type MintPrice = {
  symbol: string;
  decimals: number;
  priceUsd: string | null;
  /** Where this mint's price came from (batch call or token-endpoint fallback); null when unpriced. */
  priceSource: Source | null;
};

export type Pricing = {
  totalMicroUsd: bigint;
  /** False when a held token has no price: the total is then too low to compare against. */
  complete: boolean;
  /**
   * Keyed by mint on this cluster ("native" for SOL). Each mint carries its own price source; there
   * is deliberately no single batch-wide one.
   */
  byMint: Map<string, MintPrice>;
  totalSource: Source;
};

export const NATIVE_MINT_KEY = "native";

export function pricingFromSnapshot(snapshot: Snapshot): Pricing {
  const { total, complete } = totalMicroUsd(snapshot.holdings);
  const byMint = new Map<string, MintPrice>();
  for (const h of snapshot.holdings) {
    const fallback = snapshot.market.prices?.fallbacks.get(h.priceMint);
    const priceSource =
      h.priceUsd === null ? null : (fallback ?? snapshot.market.prices?.source ?? null);
    byMint.set(h.mint, {
      symbol: h.symbol,
      decimals: h.decimals,
      priceUsd: h.priceUsd,
      priceSource,
    });
  }
  return {
    totalMicroUsd: total,
    complete,
    byMint,
    totalSource: { endpoint: "snapshot:treasury_total", fetchedAt: snapshot.takenAt },
  };
}
