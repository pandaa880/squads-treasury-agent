import { describe, expect, it } from "vitest";
import type { CoinGeckoClient, Fetched } from "../src/coingecko/client.ts";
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

  it.each([null, "0", "-1", " 1.0", "abc", 1])(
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

describe("price fallback: guards", () => {
  it("accepts an exponent form like the batch path does", async () => {
    const market = await fetchMarket(clientWithNullBatchPrice(MINTS.USDC, "1e0"), ALL);
    expect(market.prices?.prices.get(MINTS.USDC)).toBe("1e0");
  });

  it("ignores a token response that is about a different mint", async () => {
    const client: CoinGeckoClient = {
      async get(path, query) {
        const got = await clientWithNullBatchPrice(MINTS.USDC).get(path, query);
        if (!path.includes(MINTS.USDC) || path.endsWith("/info")) return got;
        const body = got.body as { data: { attributes: Record<string, unknown> } };
        body.data.attributes.address = MINTS.JUP;
        return { ...got, body };
      },
    };
    const market = await fetchMarket(client, ALL);
    expect(market.prices?.missing).toEqual([MINTS.USDC]);
  });

  it("a stale fallback price makes the data stale", async () => {
    const { evaluate } = await import("../src/policy/evaluate.ts");
    const { testPolicy, TIME_LOCK_OK } = await import("./helpers/policy.ts");
    const market = await fetchMarket(clientWithNullBatchPrice(MINTS.USDC), ALL);
    const old = {
      endpoint: "/onchain/networks/solana/tokens/x",
      fetchedAt: "2020-01-01T00:00:00.000Z",
    };
    market.prices!.fallbacks.set(MINTS.USDC, old);
    market.liquidity.delete(MINTS.USDC);
    const snapshot = buildSnapshot([holdWhole(0, "tUSDC", 100n)], market, FETCHED_AT);
    const plan = evaluate({
      snapshot,
      policy: testPolicy(),
      timeLock: TIME_LOCK_OK,
      now: new Date(FETCHED_AT),
    });
    expect(plan.breaches.some((b) => b.kind === "stale_data")).toBe(true);
  });
});

describe("joinSources", () => {
  it("joins different endpoints and keeps the oldest time; refuses an empty list", async () => {
    const { joinSources } = await import("../src/coingecko/parse.ts");
    const batch = { endpoint: "/token_price", fetchedAt: "2026-12-14T20:00:00.000Z" };
    const fallback = { endpoint: "/tokens/usdc", fetchedAt: "2026-12-14T19:59:00.000Z" };
    expect(joinSources([batch, fallback, batch])).toEqual({
      endpoint: "/token_price + /tokens/usdc",
      fetchedAt: "2026-12-14T19:59:00.000Z",
    });
    expect(() => joinSources([])).toThrow();
  });
});
