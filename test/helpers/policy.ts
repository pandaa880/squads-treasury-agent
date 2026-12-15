import type { TokenLiquidity, TokenRisk } from "../../src/coingecko/parse.ts";
import type { MarketData } from "../../src/coingecko/market.ts";
import type { Policy, TimeLock } from "../../src/policy/types.ts";
import { type Holding, SOL } from "../../src/treasury/balances.ts";
import { buildSnapshot, type Snapshot } from "../../src/treasury/snapshot.ts";
import { FETCHED_AT, MINTS } from "./coingecko.ts";

/** One minute after the fixtures were fetched: fresh under the default 300 s limit. */
export const NOW = new Date(Date.parse(FETCHED_AT) + 60_000);

export type Sym = "tUSDC" | "tJUP" | "tBONK" | "SOL";

export const TOKENS: Record<Sym, { priceMint: string; decimals: number; mint: string }> = {
  tUSDC: { priceMint: MINTS.USDC, decimals: 6, mint: "devnet-tUSDC" },
  tJUP: { priceMint: MINTS.JUP, decimals: 6, mint: "devnet-tJUP" },
  tBONK: { priceMint: MINTS.BONK, decimals: 5, mint: "devnet-tBONK" },
  SOL: { priceMint: SOL.priceMint, decimals: 9, mint: SOL.mint },
};

export function testPolicy(overrides: Partial<Policy> = {}): Policy {
  return {
    vaults: { operating: 0, reserve: 1 },
    stablecoins: ["tUSDC"],
    monthlyBurnUsd: "20000",
    operatingRunwayMonths: 3,
    operatingVolatileMaxBps: 3000n,
    maxTokenShareBps: 5000n,
    minGtScore: "50",
    maxPoolShareBps: 500n,
    blockFreezeAuthority: true,
    trustedIssuers: [MINTS.USDC],
    ownTokens: [],
    maxDataAgeSeconds: 300,
    minTimeLockSeconds: 60,
    ...overrides,
  };
}

export const TIME_LOCK_OK: TimeLock = {
  seconds: 60,
  source: { endpoint: "rpc:multisig", fetchedAt: FETCHED_AT },
};

/** A holding of `amount` base units. */
export function hold(vaultIndex: number, symbol: Sym, amount: bigint): Holding {
  const { priceMint, decimals, mint } = TOKENS[symbol];
  return { vaultIndex, symbol, mint, priceMint, decimals, amount };
}

/** A holding of `whole` tokens. */
export function holdWhole(vaultIndex: number, symbol: Sym, whole: bigint): Holding {
  return hold(vaultIndex, symbol, whole * 10n ** BigInt(TOKENS[symbol].decimals));
}

const source = (endpoint: string) => ({ endpoint, fetchedAt: FETCHED_AT });

const DEFAULT_PRICES: Record<Sym, string> = {
  tUSDC: "1",
  tJUP: "2",
  tBONK: "0.00002",
  SOL: "100",
};

/** Hand-built market data: safe risk and deep liquidity unless overridden. */
export function testMarket(
  options: {
    prices?: Partial<Record<Sym, string>>;
    risk?: Partial<Record<Sym, Partial<TokenRisk>>>;
    topPoolUsd?: Partial<Record<Sym, string | null>>;
    problems?: string[];
  } = {},
): MarketData {
  const prices = { ...DEFAULT_PRICES, ...options.prices };
  const market: MarketData = {
    prices: {
      prices: new Map(Object.entries(prices).map(([s, p]) => [TOKENS[s as Sym].priceMint, p])),
      missing: [],
      source: source("/token_price"),
      fallbacks: new Map(),
    },
    risk: new Map(),
    liquidity: new Map(),
    problems: options.problems ?? [],
  };
  for (const [symbol, { priceMint }] of Object.entries(TOKENS) as [Sym, { priceMint: string }][]) {
    const risk: TokenRisk = {
      mint: priceMint,
      gtScore: "80",
      mintAuthority: "no",
      freezeAuthority: "no",
      holdersCount: "1000",
      source: source(`/tokens/${symbol}/info`),
      ...options.risk?.[symbol],
    };
    const liquidity: TokenLiquidity = {
      mint: priceMint,
      topPoolReserveUsd:
        options.topPoolUsd?.[symbol] === undefined ? "1000000000" : options.topPoolUsd[symbol],
      totalReserveUsd: null,
      priceUsd: null,
      source: source(`/tokens/${symbol}?include=top_pools`),
    };
    market.risk.set(priceMint, risk);
    market.liquidity.set(priceMint, liquidity);
  }
  return market;
}

/**
 * Like a real read of vaults 0 and 1: `readVaultHoldings` always emits a SOL row per vault, so a
 * zero SOL row is added for any of them the test did not list.
 */
export function testSnapshot(holdings: Holding[], market = testMarket()): Snapshot {
  const solRows = [0, 1]
    .filter((v) => !holdings.some((h) => h.vaultIndex === v && h.symbol === "SOL"))
    .map((v) => hold(v, "SOL", 0n));
  return buildSnapshot([...solRows, ...holdings], market, FETCHED_AT);
}
