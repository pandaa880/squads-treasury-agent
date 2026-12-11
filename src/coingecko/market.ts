/**
 * Fetches the CoinGecko data the policy needs for a set of mainnet mints: prices (one batched call),
 * risk info and liquidity (one call each per token). A failed call is recorded as a problem for that
 * token, never thrown, so one bad response can't stop the run or produce a proposal from partial data.
 */
import type { CoinGeckoClient } from "./client.ts";
import {
  parseTokenInfo,
  parseTokenLiquidity,
  parseTokenPrices,
  type PriceResult,
  type TokenLiquidity,
  type TokenRisk,
} from "./parse.ts";

export type MarketData = {
  prices: PriceResult | null;
  risk: Map<string, TokenRisk>;
  liquidity: Map<string, TokenLiquidity>;
  /** Human-readable reasons data is missing; each becomes an alert. */
  problems: string[];
};

const NETWORK = "solana";
/** token_price accepts up to 100 addresses per call (CoinGecko docs). */
const MAX_ADDRESSES = 100;

export async function fetchMarket(client: CoinGeckoClient, mints: string[]): Promise<MarketData> {
  if (mints.length > MAX_ADDRESSES) throw new Error(`at most ${MAX_ADDRESSES} tokens per run`);
  const market: MarketData = { prices: null, risk: new Map(), liquidity: new Map(), problems: [] };

  await attempt(market, "prices", async () => {
    const fetched = await client.get(
      `/onchain/simple/networks/${NETWORK}/token_price/${mints.join(",")}`,
    );
    market.prices = parseTokenPrices(fetched, mints);
    for (const mint of market.prices.missing) market.problems.push(`no usable price for ${mint}`);
  });
  for (const mint of mints) {
    await attempt(market, `risk info for ${mint}`, async () => {
      const fetched = await client.get(`/onchain/networks/${NETWORK}/tokens/${mint}/info`);
      market.risk.set(mint, parseTokenInfo(fetched, mint));
    });
    await attempt(market, `liquidity for ${mint}`, async () => {
      const fetched = await client.get(`/onchain/networks/${NETWORK}/tokens/${mint}`, {
        include: "top_pools",
      });
      market.liquidity.set(mint, parseTokenLiquidity(fetched, mint));
    });
  }
  return market;
}

async function attempt(market: MarketData, what: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    market.problems.push(
      `${what} unavailable: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  }
}
