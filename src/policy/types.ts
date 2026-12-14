/**
 * The policy the members write, and what evaluating a snapshot against it produces. Amounts are
 * `bigint` (micro-USD, base units, basis points); the model never produces any of them (invariant 2).
 */
import type { Source } from "../coingecko/parse.ts";

export type Policy = {
  /** The only transfer endpoints (invariant 3): the multisig's own operating and reserve vaults. */
  vaults: { operating: number; reserve: number };
  /** Test symbols treated as stablecoins, e.g. ["tUSDC"]. */
  stablecoins: string[];
  monthlyBurnUsd: string;
  operatingRunwayMonths: number;
  operatingVolatileMaxBps: bigint;
  maxTokenShareBps: bigint;
  minGtScore: string;
  /** Max share of a token's best pool the treasury may hold (bps): above it, exiting moves the price. */
  maxPoolShareBps: bigint;
  blockFreezeAuthority: boolean;
  /** Mainnet mints whose mint/freeze authority is expected (e.g. USDC): no authority alert. */
  trustedIssuers: string[];
  /**
   * Mainnet mints of the DAO's own tokens: not an alert just for being large, mintable by the DAO, or
   * a big share of their own pool. Still priced, still non-stable, still checked for freeze/GT score.
   * Keep own tokens out of `stablecoins` (listed by symbol, so the loader cannot cross-check them).
   */
  ownTokens: string[];
  maxDataAgeSeconds: number;
  minTimeLockSeconds: number;
};

/** The multisig's time lock, read from the chain. */
export type TimeLock = { seconds: number; source: Source };

export type RiskReason = "freeze_authority" | "mint_authority" | "low_gt_score";

/** `sources` lists every input a breach's numbers came from (for the D3 citation check). */
export type Breach = { sources: Source[] } & (
  | {
      kind: "operating_runway";
      haveMicroUsd: bigint;
      needMicroUsd: bigint;
      /** What is still missing after the planned transfers (> 0 when the reserve can't cover it). */
      shortfallAfterPlanMicroUsd: bigint;
    }
  | {
      kind: "operating_volatility";
      volatileMicroUsd: bigint;
      totalMicroUsd: bigint;
      shareBps: bigint;
      maxBps: bigint;
      /** Excess still in the operating vault after the planned transfers. */
      excessAfterPlanMicroUsd: bigint;
    }
  /** `mint` (devnet mint) identifies the token: symbols are untrusted and not unique. */
  | { kind: "concentration"; symbol: string; mint: string; shareBps: bigint; maxBps: bigint }
  | { kind: "risky_token"; symbol: string; mint: string; reason: RiskReason }
  | {
      kind: "thin_liquidity";
      symbol: string;
      mint: string;
      holdingMicroUsd: bigint;
      liquidityMicroUsd: bigint;
      /** Rounded up; null when the pool has no liquidity at all. */
      shareBps: bigint | null;
      maxBps: bigint;
    }
  | { kind: "missing_data"; what: string }
  | { kind: "stale_data"; what: string; ageSeconds: number; maxSeconds: number }
  | { kind: "weak_time_lock"; seconds: number; minSeconds: number }
);

export type BreachKind = Breach["kind"];

export type Transfer = {
  kind: "transfer";
  breach: "operating_runway" | "operating_volatility";
  symbol: string;
  mint: string;
  decimals: number;
  /** Base units, > 0 and never more than the source vault holds. */
  amount: bigint;
  fromVault: number;
  toVault: number;
  valueMicroUsd: bigint;
};

export type Remedy = Transfer | { kind: "alert"; breach: BreachKind };

export type Plan = {
  breaches: Breach[];
  remedies: Remedy[];
  /** True when data is missing or stale (invariant 5): the plan then holds alerts only. */
  transfersBlocked: boolean;
  evaluatedAt: string;
};
