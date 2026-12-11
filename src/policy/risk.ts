/**
 * Alert-only rules: token concentration across the whole treasury, risky tokens, thin liquidity and
 * a weak time lock. A vault-to-vault transfer can't fix any of these, so they never plan transfers.
 */
import { compareDecimal, parseUsdToMicro, shareBps } from "../money/index.ts";
import type { Snapshot } from "../treasury/snapshot.ts";
import type { Breach, Policy, RiskReason, TimeLock } from "./types.ts";
import { heldTokens, sumValues, valueSources } from "./values.ts";

/** Needs every holding priced: only called when the data is complete. Stablecoins are exempt. */
export function concentrationBreaches(snapshot: Snapshot, policy: Policy): Breach[] {
  const total = sumValues(snapshot.holdings);
  if (total === 0n) return [];
  return heldTokens(snapshot.holdings).flatMap((rows): Breach[] => {
    const symbol = rows[0]?.symbol ?? "";
    if (policy.stablecoins.includes(symbol)) return [];
    const share = shareBps(sumValues(rows), total);
    if (share <= policy.maxTokenShareBps) return [];
    const sources = valueSources(snapshot);
    return [
      { kind: "concentration", symbol, shareBps: share, maxBps: policy.maxTokenShareBps, sources },
    ];
  });
}

/** Works on whatever risk data arrived; anything missing is already a `missing_data` breach. */
export function tokenRiskBreaches(snapshot: Snapshot, policy: Policy): Breach[] {
  const minLiquidity = parseUsdToMicro(policy.minPoolLiquidityUsd);
  return heldTokens(snapshot.holdings).flatMap((rows): Breach[] => {
    const { symbol, priceMint } = rows[0] ?? { symbol: "", priceMint: "" };
    const breaches: Breach[] = riskReasons(snapshot, policy, priceMint).map((reason) => ({
      kind: "risky_token",
      symbol,
      reason,
      sources: [snapshot.market.risk.get(priceMint)?.source].filter((s) => s !== undefined),
    }));
    const liquidity = snapshot.market.liquidity.get(priceMint);
    if (liquidity?.topPoolReserveUsd) {
      const liquidityMicroUsd = parseUsdToMicro(liquidity.topPoolReserveUsd);
      if (liquidityMicroUsd < minLiquidity)
        breaches.push({
          kind: "thin_liquidity",
          symbol,
          liquidityMicroUsd,
          minMicroUsd: minLiquidity,
          sources: [liquidity.source],
        });
    }
    return breaches;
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
  if (!trusted && risk.mintAuthority === "yes") reasons.push("mint_authority");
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
