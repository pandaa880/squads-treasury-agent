/**
 * Runtime checks for the three CoinGecko onchain responses we use. Shapes follow the official OpenAPI
 * spec (`docs/coingecko/openapi-subset.json`, from https://docs.coingecko.com/openapi-specs/pro-api.json)
 * and the captured responses in `test/fixtures/coingecko/`. Only the fields we read are checked.
 *
 * Responses are untrusted: a missing or malformed field never throws past this module for one token;
 * the token is reported as missing instead, so the policy raises an alert and proposes nothing
 * (invariant 5). Numbers arrive as exact source text (see `parseJsonExact`), never as floats.
 */
import { compareDecimal, parseDecimal } from "../money/index.ts";
import type { Fetched } from "./client.ts";

/** Where a number came from: cited in alerts (invariant 4). */
export type Source = { endpoint: string; fetchedAt: string };

/** Several sources as one citation: endpoints joined, the oldest time (conservative for staleness). */
export function joinSources(sources: Source[]): Source {
  if (sources.length === 0) throw new Error("joinSources needs at least one source");
  if (sources.length === 1) return sources[0]!;
  const fetchedAt = sources.map((s) => s.fetchedAt).toSorted()[0]!;
  return { endpoint: [...new Set(sources.map((s) => s.endpoint))].join(" + "), fetchedAt };
}

export type PriceResult = {
  /** Mint address → USD price as an exact decimal string; only valid, positive prices. */
  prices: Map<string, string>;
  /** Requested mints with no usable price (unknown to CoinGecko, zero, or malformed). */
  missing: string[];
  /** Source of the batch call (`token_price`): cites every price not in `fallbacks`. */
  source: Source;
  /** Mint → source of a price taken from the token endpoint because the batch call had none. */
  fallbacks: Map<string, Source>;
};

/** `'yes'` and `'no'` are the values observed in real responses; anything else is `unknown`. */
export type AuthorityStatus = "yes" | "no" | "unknown";

export type TokenRisk = {
  mint: string;
  /** GeckoTerminal trust score 0–100, exact decimal string. */
  gtScore: string | null;
  mintAuthority: AuthorityStatus;
  freezeAuthority: AuthorityStatus;
  holdersCount: string | null;
  source: Source;
};

export type TokenLiquidity = {
  mint: string;
  /** Largest `reserve_in_usd` among the top pools, exact decimal string. */
  topPoolReserveUsd: string | null;
  /** Reserve of this token across all its pools (`total_reserve_in_usd`). */
  totalReserveUsd: string | null;
  /** The token's own `price_usd`: a positive exact decimal, used only when the batch price is missing. */
  priceUsd: string | null;
  source: Source;
};

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function attributes(body: unknown): Obj {
  const data = isObj(body) ? body.data : undefined;
  const attrs = isObj(data) ? data.attributes : undefined;
  if (!isObj(attrs)) throw new Error("CoinGecko response has no data.attributes");
  return attrs;
}

/** A non-negative decimal string, or null when absent or malformed. */
export function decimalOrNull(value: unknown): string | null {
  // Padded text is malformed, not a number to trim and trust.
  if (typeof value !== "string" || value !== value.trim()) return null;
  try {
    parseDecimal(value);
    return value;
  } catch {
    return null;
  }
}

/** A count: digits only. */
function integerOrNull(value: unknown): string | null {
  const text = decimalOrNull(value);
  return text !== null && /^\d+$/.test(text) ? text : null;
}

function positiveDecimalOrNull(value: unknown): string | null {
  const text = decimalOrNull(value);
  return text !== null && parseDecimal(text).units > 0n ? text : null;
}

function authority(value: unknown): AuthorityStatus {
  return value === "yes" || value === "no" ? value : "unknown";
}

function sourceOf(fetched: Fetched): Source {
  return { endpoint: fetched.endpoint, fetchedAt: fetched.fetchedAt };
}

/** GET /onchain/simple/networks/solana/token_price/{addresses} */
export function parseTokenPrices(fetched: Fetched, requested: string[]): PriceResult {
  const map = attributes(fetched.body).token_prices;
  const raw = isObj(map) ? map : {};
  const prices = new Map<string, string>();
  const missing: string[] = [];
  for (const mint of new Set(requested)) {
    const price = positiveDecimalOrNull(Object.hasOwn(raw, mint) ? raw[mint] : undefined);
    if (price === null) missing.push(mint);
    else prices.set(mint, price);
  }
  return { prices, missing, source: sourceOf(fetched), fallbacks: new Map() };
}

/** GET /onchain/networks/solana/tokens/{address}/info */
export function parseTokenInfo(fetched: Fetched, mint: string): TokenRisk {
  const attrs = attributes(fetched.body);
  const holders = isObj(attrs.holders) ? attrs.holders : {};
  return {
    mint,
    gtScore: decimalOrNull(attrs.gt_score),
    mintAuthority: authority(attrs.mint_authority),
    freezeAuthority: authority(attrs.freeze_authority),
    holdersCount: integerOrNull(holders.count),
    source: sourceOf(fetched),
  };
}

/** GET /onchain/networks/solana/tokens/{address}?include=top_pools */
export function parseTokenLiquidity(fetched: Fetched, mint: string): TokenLiquidity {
  const attrs = attributes(fetched.body);
  const included =
    isObj(fetched.body) && Array.isArray(fetched.body.included) ? fetched.body.included : [];
  const reserves = included
    .map((pool) =>
      isObj(pool) && isObj(pool.attributes) ? decimalOrNull(pool.attributes.reserve_in_usd) : null,
    )
    .filter((r): r is string => r !== null);
  return {
    mint,
    topPoolReserveUsd: reserves.reduce<string | null>(
      (best, r) => (best === null || compareDecimal(r, best) > 0 ? r : best),
      null,
    ),
    totalReserveUsd: decimalOrNull(attrs.total_reserve_in_usd),
    // The price values holdings: only trust it from a response about the mint we asked for.
    priceUsd: attrs.address === mint ? positiveDecimalOrNull(attrs.price_usd) : null,
    source: sourceOf(fetched),
  };
}
