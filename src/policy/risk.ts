/**
 * Alert-only rules: token concentration across the whole treasury, risky tokens, thin liquidity and
 * a weak time lock. A vault-to-vault transfer can't fix any of these, so they never plan transfers.
 */
import { ceilDiv, compareDecimal, parseUsdToMicro } from "../money/index.ts";
import { type Snapshot, type ValuedHolding, totalMicroUsd } from "../treasury/snapshot.ts";
import type { Breach, Policy, RiskReason, TimeLock } from "./types.ts";
import { heldTokens, sumValues, valueSources } from "./values.ts";

const BPS = 10_000n;

/**
 * Runs on stale data too (an alert), but needs a price for every held token: an unpriced holding
 * makes the total unknown (already a `missing_data` breach). Stablecoins are exempt.
 */
export function concentrationBreaches(snapshot: Snapshot, policy: Policy): Breach[] {
  const { total, complete } = totalMicroUsd(snapshot.holdings);
  if (!complete || total === 0n) return [];
  return heldTokens(snapshot.holdings).flatMap((rows): Breach[] => {
    const { symbol, mint, priceMint } = rows[0] ?? { symbol: "", mint: "", priceMint: "" };
    if (policy.stablecoins.includes(symbol) || policy.ownTokens.includes(priceMint)) return [];
    const value = sumValues(rows);
    // Exact: compared before rounding, so 50.009% is over a 5000 bps cap.
    if (value * BPS <= policy.maxTokenShareBps * total) return [];
    // Rounded up for display, so a breach never reads as "at" the cap.
    const share = ceilDiv(value * BPS, total);
    const sources = valueSources(snapshot);
    return [
      {
        kind: "concentration",
        symbol,
        mint,
        shareBps: share,
        maxBps: policy.maxTokenShareBps,
        sources,
      },
    ];
  });
}

/** Works on whatever risk data arrived; anything missing is already a `missing_data` breach. */
export function tokenRiskBreaches(snapshot: Snapshot, policy: Policy): Breach[] {
  return heldTokens(snapshot.holdings).flatMap((rows): Breach[] => {
    const { symbol, mint, priceMint } = rows[0] ?? { symbol: "", mint: "", priceMint: "" };
    const breaches: Breach[] = riskReasons(snapshot, policy, priceMint).map((reason) => ({
      kind: "risky_token",
      symbol,
      mint,
      reason,
      sources: [snapshot.market.risk.get(priceMint)?.source].filter((s) => s !== undefined),
    }));
    const thin = poolShareBreach(snapshot, policy, rows);
    return thin ? [...breaches, thin] : breaches;
  });
}

/** A trusted issuer (e.g. USDC) is expected to hold mint and freeze authority; its GT score still counts. */
function riskReasons(snapshot: Snapshot, policy: Policy, priceMint: string): RiskReason[] {
  const risk = snapshot.market.risk.get(priceMint);
  if (!risk) return [];
  const trusted = policy.trustedIssuers.includes(priceMint);
  const reasons: RiskReason[] = [];
  if (!trusted && policy.blockFreezeAuthority && risk.freezeAuthority === "yes")
    reasons.push("freeze_authority");
  // The DAO usually holds its own token's mint authority: expected, not a risk.
  const own = policy.ownTokens.includes(priceMint);
  if (!trusted && !own && risk.mintAuthority === "yes") reasons.push("mint_authority");
  if (risk.gtScore !== null && compareDecimal(risk.gtScore, policy.minGtScore) < 0)
    reasons.push("low_gt_score");
  return reasons;
}

export function timeLockBreaches(timeLock: TimeLock, policy: Policy): Breach[] {
  if (timeLock.seconds >= policy.minTimeLockSeconds) return [];
  return [
    {
      kind: "weak_time_lock",
      seconds: timeLock.seconds,
      minSeconds: policy.minTimeLockSeconds,
      sources: [timeLock.source],
    },
  ];
}

/**
 * Judged by position size, not pool size: a small pool is fine when the treasury's holding is a
 * small part of it. Breach when the holding (all vaults) is over `maxPoolShareBps` of the token's
 * best pool. Unpriced holding or no pool data: no verdict (already a `missing_data` breach).
 */
function poolShareBreach(snapshot: Snapshot, policy: Policy, rows: ValuedHolding[]): Breach | null {
  const { symbol, mint, priceMint } = rows[0] ?? { symbol: "", mint: "", priceMint: "" };
  // A DAO is normally the biggest holder of its own token's pool.
  if (policy.ownTokens.includes(priceMint)) return null;
  const liquidity = snapshot.market.liquidity.get(priceMint);
  if (!liquidity?.topPoolReserveUsd || rows.some((h) => h.valueMicroUsd === null)) return null;
  const holdingMicroUsd = sumValues(rows);
  const liquidityMicroUsd = parseUsdToMicro(liquidity.topPoolReserveUsd);
  const maxBps = policy.maxPoolShareBps;
  // Exact: compared before rounding, so a share just over the cap is a breach.
  if (holdingMicroUsd * BPS <= maxBps * liquidityMicroUsd) return null;
  const shareBps =
    liquidityMicroUsd === 0n ? null : ceilDiv(holdingMicroUsd * BPS, liquidityMicroUsd);
  return {
    kind: "thin_liquidity",
    symbol,
    mint,
    holdingMicroUsd,
    liquidityMicroUsd,
    shareBps,
    maxBps,
    sources: [liquidity.source, ...valueSources(snapshot)],
  };
}
