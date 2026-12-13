/**
 * A treasury snapshot: every vault holding valued at its CoinGecko price, plus the risk and liquidity
 * data the policy reads. Building it is pure (tested with captured fixtures); `takeSnapshot` wires in
 * the chain and the API. A holding with no usable price has `valueMicroUsd: null`: the policy must
 * treat that as missing data (alert, no proposal), never as $0.
 */
import type { Connection, PublicKey } from "@solana/web3.js";
import type { CoinGeckoClient } from "../coingecko/client.ts";
import { fetchMarket, type MarketData } from "../coingecko/market.ts";
import { parseDecimal, valueMicroUsd } from "../money/index.ts";
import { type Holding, readVaultHoldings, SOL, type TrackedToken } from "./balances.ts";

export type ValuedHolding = Holding & { priceUsd: string | null; valueMicroUsd: bigint | null };

export type Snapshot = {
  takenAt: string;
  holdings: ValuedHolding[];
  /** Keyed by mainnet price mint. */
  market: MarketData;
  /** Everything missing or unusable; each becomes an alert. */
  problems: string[];
};

export function buildSnapshot(holdings: Holding[], market: MarketData, takenAt: string): Snapshot {
  const prices = market.prices?.prices ?? new Map<string, string>();
  const valued = holdings.map((h): ValuedHolding => {
    const priceUsd = usablePrice(prices.get(h.priceMint));
    return {
      ...h,
      priceUsd,
      valueMicroUsd: priceUsd === null ? null : valueMicroUsd(h.amount, h.decimals, priceUsd),
    };
  });
  return { takenAt, holdings: valued, market, problems: [...market.problems] };
}

/** A positive decimal price, else null (never valued at $0 or guessed), even if one slipped past parsing. */
function usablePrice(price: string | undefined): string | null {
  if (price === undefined) return null;
  try {
    return parseDecimal(price).units > 0n ? price : null;
  } catch {
    return null;
  }
}

/** Sum of priced holdings in micro-USD, and whether any holding was left out for lack of a price. */
export function totalMicroUsd(holdings: ValuedHolding[]): { total: bigint; complete: boolean } {
  let total = 0n;
  let complete = true;
  for (const h of holdings) {
    if (h.valueMicroUsd === null) complete = h.amount === 0n && complete;
    else total += h.valueMicroUsd;
  }
  return { total, complete };
}

export async function takeSnapshot(options: {
  connection: Connection;
  client: CoinGeckoClient;
  multisigPda: PublicKey;
  vaultIndexes: number[];
  tokens: TrackedToken[];
}): Promise<Snapshot> {
  const { connection, client, multisigPda, vaultIndexes, tokens } = options;
  const holdings = await readVaultHoldings(connection, multisigPda, vaultIndexes, tokens);
  // Stamped when balances were read, so a slow CoinGecko run can't make them look fresher.
  const takenAt = new Date().toISOString();
  const priceMints = [...new Set([SOL, ...tokens].map((t) => t.priceMint))];
  const market = await fetchMarket(client, priceMints);
  return buildSnapshot(holdings, market, takenAt);
}
