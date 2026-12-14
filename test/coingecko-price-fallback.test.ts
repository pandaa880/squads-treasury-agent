import { describe, expect, it } from "vitest";
import type { CoinGeckoClient, Fetched } from "../src/coingecko/client.ts";
import { parseJsonExact } from "../src/coingecko/client.ts";
import { fetchMarket } from "../src/coingecko/market.ts";
import { valueSources } from "../src/policy/values.ts";
import { pricingFromSnapshot } from "../src/review/pricing.ts";
import { buildSnapshot } from "../src/treasury/snapshot.ts";
import { FETCHED_AT, fixture, fixtureClient, MINTS } from "./helpers/coingecko.ts";
import { holdWhole } from "./helpers/policy.ts";

/** Captured responses, except that the batch price call returns `null` for one mint (as seen live). */
function clientWithNullBatchPrice(mint: string, tokenPrice?: unknown): CoinGeckoClient {
  return {
    async get(path, query) {
      if (path.includes("/token_price/")) {
        const real = fixture("token-price", path);
        const body = real.body as {
          data: { attributes: { token_prices: Record<string, unknown> } };
        };
        body.data.attributes.token_prices[mint] = null;
        return { ...real, body };
      }
      const got = await fixtureClient.get(path, query);
      if (tokenPrice === undefined || !path.includes(mint) || path.endsWith("/info")) return got;
      const body = got.body as { data: { attributes: Record<string, unknown> } };
      body.data.attributes.price_usd = tokenPrice;
      return { ...got, body } satisfies Fetched;
    },
  };
}

const ALL = [MINTS.USDC, MINTS.JUP, MINTS.BONK, MINTS.SOL];

describe("price fallback: batch price missing, token endpoint has one", () => {
  it("prices the mint from the token endpoint and raises no missing-price problem", async () => {
    const market = await fetchMarket(clientWithNullBatchPrice(MINTS.USDC), ALL);
    expect(market.prices?.prices.get(MINTS.USDC)).toBe("1.0002071139");
    expect(market.prices?.missing).toEqual([]);
    expect(market.problems.filter((p) => p.includes("price"))).toEqual([]);
  });

  it("records the token endpoint as that price's source, not the batch call", async () => {
    const market = await fetchMarket(clientWithNullBatchPrice(MINTS.USDC), ALL);
    const fallback = market.prices?.fallbacks.get(MINTS.USDC);
    expect(fallback?.endpoint).toContain(`/onchain/networks/solana/tokens/${MINTS.USDC}`);
    expect(fallback?.fetchedAt).toBe(FETCHED_AT);
    expect(market.prices?.fallbacks.has(MINTS.JUP)).toBe(false);
  });

  it.each([null, "0", "-1", " 1.0", "abc"])(
    "keeps the mint missing when the token price is %j",
    async (bad) => {
      const market = await fetchMarket(clientWithNullBatchPrice(MINTS.USDC, bad), ALL);
      expect(market.prices?.prices.has(MINTS.USDC)).toBe(false);
      expect(market.prices?.missing).toEqual([MINTS.USDC]);
      expect(market.problems).toContain(`no usable price for ${MINTS.USDC}`);
    },
  );

  it("does not replace a price the batch call did return", async () => {
    const market = await fetchMarket(clientWithNullBatchPrice(MINTS.USDC), ALL);
    const batch = await fetchMarket(fixtureClient, ALL);
    expect(market.prices?.prices.get(MINTS.JUP)).toBe(batch.prices?.prices.get(MINTS.JUP));
    expect(market.prices?.fallbacks.size).toBe(1);
  });
});

describe("price fallback: citations", () => {
  it("values cite the fallback source too", async () => {
    const market = await fetchMarket(clientWithNullBatchPrice(MINTS.USDC), ALL);
    const snapshot = buildSnapshot([holdWhole(0, "tUSDC", 100n)], market, FETCHED_AT);
    const endpoints = valueSources(snapshot).map((s) => s.endpoint);
    expect(endpoints.some((e) => e.includes(`/tokens/${MINTS.USDC}`))).toBe(true);
    expect(endpoints.some((e) => e.includes("/token_price/"))).toBe(true);
  });

  it("the proposal review cites each token's own price source", async () => {
    const market = await fetchMarket(clientWithNullBatchPrice(MINTS.USDC), ALL);
    const snapshot = buildSnapshot(
      [holdWhole(0, "tUSDC", 100n), holdWhole(0, "tJUP", 100n)],
      market,
      FETCHED_AT,
    );
    const pricing = pricingFromSnapshot(snapshot);
    const usdc = snapshot.holdings.find((h) => h.symbol === "tUSDC")!;
    const jup = snapshot.holdings.find((h) => h.symbol === "tJUP")!;
    expect(pricing.byMint.get(usdc.mint)?.priceSource?.endpoint).toContain(`/tokens/${MINTS.USDC}`);
    expect(pricing.byMint.get(jup.mint)?.priceSource?.endpoint).toContain("/token_price/");
  });
});

void parseJsonExact;
