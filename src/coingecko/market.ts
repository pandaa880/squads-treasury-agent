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
  /**
   * Human-readable reasons data is missing or unusable; each becomes an alert. Covers failed calls
   * and fields that came back null/unknown, so the policy can rely on this list alone.
   */
  problems: string[];
};

const NETWORK = "solana";
/** token_price accepts up to 100 addresses per call (CoinGecko docs). */
const MAX_ADDRESSES = 100;

function tokenPath(mint: string): string {
  return `/onchain/networks/${NETWORK}/tokens/${encodeURIComponent(mint)}`;
}

export async function fetchMarket(
  client: CoinGeckoClient,
  requested: string[],
): Promise<MarketData> {
  const mints = [...new Set(requested)];
  if (mints.length > MAX_ADDRESSES) throw new Error(`at most ${MAX_ADDRESSES} tokens per run`);
  const market: MarketData = { prices: null, risk: new Map(), liquidity: new Map(), problems: [] };
  if (mints.length === 0) return market;

  // Calls run in parallel (the API can be slow); problems are appended in a fixed order afterwards.
  const tasks: Promise<string[]>[] = [
    attempt("prices", async () => {
      const ids = mints.map(encodeURIComponent).join(",");
      const fetched = await client.get(`/onchain/simple/networks/${NETWORK}/token_price/${ids}`);
      market.prices = parseTokenPrices(fetched, mints);
      return market.prices.missing.map((mint) => `no usable price for ${mint}`);
    }),
  ];
  for (const mint of mints) {
    tasks.push(
      attempt(`risk info for ${mint}`, async () => {
        const risk = parseTokenInfo(await client.get(`${tokenPath(mint)}/info`), mint);
        market.risk.set(mint, risk);
        return [
          risk.gtScore === null ? `no gt_score for ${mint}` : "",
          risk.holdersCount === null ? `no holders count for ${mint}` : "",
          risk.mintAuthority === "unknown" ? `mint authority unknown for ${mint}` : "",
          risk.freezeAuthority === "unknown" ? `freeze authority unknown for ${mint}` : "",
        ];
      }),
      attempt(`liquidity for ${mint}`, async () => {
        const liquidity = parseTokenLiquidity(
          await client.get(tokenPath(mint), { include: "top_pools" }),
          mint,
        );
        market.liquidity.set(mint, liquidity);
        return [liquidity.topPoolReserveUsd === null ? `no pool liquidity for ${mint}` : ""];
      }),
    );
  }
  market.problems = (await Promise.all(tasks)).flat().filter((p) => p !== "");
  return market;
}

/** Runs one call; a failure becomes a problem instead of a throw. */
async function attempt(what: string, run: () => Promise<string[]>): Promise<string[]> {
  try {
    return await run();
  } catch (error) {
    return [`${what} unavailable: ${error instanceof Error ? error.message : "unknown error"}`];
  }
}
