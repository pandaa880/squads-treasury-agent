import { describe, expect, it } from "vitest";
import type { CoinGeckoClient } from "../src/coingecko/client.ts";
import { fetchMarket } from "../src/coingecko/market.ts";
import type { Holding } from "../src/treasury/balances.ts";
import { buildSnapshot, totalMicroUsd } from "../src/treasury/snapshot.ts";
import { FETCHED_AT, fetchedFrom, fixture, MINTS, UNKNOWN_MINT } from "./helpers/coingecko.ts";

/** Serves captured fixtures by endpoint; anything else fails like a broken API. */
const fixtureClient: CoinGeckoClient = {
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

const holding = (priceMint: string, amount: bigint, decimals = 6): Holding => ({
  vaultIndex: 0,
  symbol: "t",
  mint: "devnet-mint",
  priceMint,
  decimals,
  amount,
});

describe("fetchMarket + buildSnapshot (captured responses)", () => {
  it("values holdings at the CoinGecko price, rounded down", async () => {
    const market = await fetchMarket(fixtureClient, [MINTS.USDC, MINTS.JUP]);
    const snap = buildSnapshot([holding(MINTS.USDC, 1_000_000n)], market, FETCHED_AT);
    // 1 USDC at ~$1.0002 → 1_000_207 micro-USD (exact digits of the captured price, rounded down)
    const price = market.prices?.prices.get(MINTS.USDC) ?? "";
    expect(snap.holdings[0]?.valueMicroUsd).toBe(BigInt(price.replace(".", "").slice(0, 7)));
    expect(snap.problems).toEqual([]);
    expect(market.risk.get(MINTS.JUP)?.source.endpoint).toContain("/info");
  });

  // Invariant 5: missing data is reported, and a holding without a price is not counted as $0.
  it("records unknown tokens as problems and marks the total incomplete", async () => {
    const market = await fetchMarket(fixtureClient, [MINTS.USDC, UNKNOWN_MINT]);
    const snap = buildSnapshot(
      [holding(MINTS.USDC, 5_000_000n), holding(UNKNOWN_MINT, 1n)],
      market,
      FETCHED_AT,
    );
    expect(snap.holdings[1]?.valueMicroUsd).toBeNull();
    expect(snap.problems).toEqual(
      expect.arrayContaining([
        `no usable price for ${UNKNOWN_MINT}`,
        expect.stringMatching(/^risk info for .* unavailable: CoinGecko 404/),
        expect.stringMatching(/^liquidity for .* unavailable/),
      ]),
    );
    expect(totalMicroUsd(snap.holdings).complete).toBe(false);
  });

  it("an unpriced zero balance does not make the total incomplete", () => {
    const market = { prices: null, risk: new Map(), liquidity: new Map(), problems: [] };
    const snap = buildSnapshot([holding(UNKNOWN_MINT, 0n)], market, FETCHED_AT);
    expect(totalMicroUsd(snap.holdings)).toEqual({ total: 0n, complete: true });
  });
});

describe("fetchMarket problems (invariant 5)", () => {
  it("reports a failed price call; every holding is then unpriced, never $0", async () => {
    const client: CoinGeckoClient = {
      async get(path, query) {
        if (path.includes("/token_price/")) throw new Error("CoinGecko 500");
        return fixtureClient.get(path, query);
      },
    };
    const market = await fetchMarket(client, [MINTS.USDC]);
    expect(market.prices).toBeNull();
    expect(market.problems).toEqual(["prices unavailable: CoinGecko 500"]);
    const snap = buildSnapshot([holding(MINTS.USDC, 1_000_000n)], market, FETCHED_AT);
    expect(snap.holdings[0]?.valueMicroUsd).toBeNull();
    expect(totalMicroUsd(snap.holdings).complete).toBe(false);
  });

  it("reports fields that came back null or unknown, not only failed calls", async () => {
    const client: CoinGeckoClient = {
      async get(path) {
        if (path.includes("/token_price/")) return fixture("token-price", path);
        return fetchedFrom({ data: { attributes: { mint_authority: null } } });
      },
    };
    const market = await fetchMarket(client, [MINTS.JUP]);
    expect(market.problems).toEqual([
      `no gt_score for ${MINTS.JUP}`,
      `mint authority unknown for ${MINTS.JUP}`,
      `freeze authority unknown for ${MINTS.JUP}`,
      `no pool liquidity for ${MINTS.JUP}`,
    ]);
  });

  it("makes no calls for an empty token list", async () => {
    const client: CoinGeckoClient = {
      async get() {
        throw new Error("should not be called");
      },
    };
    expect((await fetchMarket(client, [])).problems).toEqual([]);
  });
});
