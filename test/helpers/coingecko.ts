import { readFileSync } from "node:fs";
import { type CoinGeckoClient, type Fetched, parseJsonExact } from "../../src/coingecko/client.ts";

export const FIXTURES = "test/fixtures/coingecko";
export const MINTS = JSON.parse(readFileSync(`${FIXTURES}/mainnet-mints.json`, "utf8")) as Record<
  "USDC" | "JUP" | "BONK" | "SOL",
  string
>;
export const UNKNOWN_MINT = "So11111111111111111111111111111111111111111";
export const FETCHED_AT = "2026-12-12T00:00:00.000Z";

/** A captured response as the client would return it. */
export function fixture(name: string, endpoint = `/fixture/${name}`): Fetched {
  const text = readFileSync(`${FIXTURES}/${name}.json`, "utf8");
  return { text, body: parseJsonExact(text), endpoint, fetchedAt: FETCHED_AT };
}

export function fetchedFrom(body: unknown): Fetched {
  const text = JSON.stringify(body);
  return { text, body: parseJsonExact(text), endpoint: "/fake", fetchedAt: FETCHED_AT };
}

/** Serves captured fixtures by endpoint; anything else fails like a broken API. */
export const fixtureClient: CoinGeckoClient = {
  async get(path) {
    if (path.includes("/token_price/")) return fixture("token-price", path);
    const symbol = Object.entries(MINTS).find(([, mint]) => path.includes(mint))?.[0];
    if (!symbol) throw new Error("CoinGecko 404");
    return fixture(
      path.endsWith("/info") ? `token-info-${symbol}` : `token-top-pools-${symbol}`,
      path,
    );
  },
};
