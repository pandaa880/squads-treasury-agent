/**
 * One-line display text for breaches and remedies (report page, Telegram, `pnpm devnet:check`).
 * Every number goes through `src/money`; nothing here is shown to the model.
 */
import { formatBps, formatMicroUsd, formatUnits } from "../money/index.ts";
import type { Breach, Policy, Remedy, Transfer } from "../policy/types.ts";

export function vaultName(policy: Pick<Policy, "vaults">, index: number): string {
  if (index === policy.vaults.operating) return "operating vault";
  if (index === policy.vaults.reserve) return "reserve vault";
  return `vault ${index}`;
}

export function describeBreach(b: Breach, policy: Pick<Policy, "vaults">): string {
  const operating = vaultName(policy, policy.vaults.operating);
  switch (b.kind) {
    case "operating_runway":
      return `${operating} holds ${formatMicroUsd(b.haveMicroUsd)} in stablecoins, needs ${formatMicroUsd(b.needMicroUsd)}${shortfall(b.shortfallAfterPlanMicroUsd)}`;
    case "operating_volatility":
      return `${formatBps(b.shareBps)} of the ${operating} is non-stable (max ${formatBps(b.maxBps)})${shortfall(b.excessAfterPlanMicroUsd)}`;
    case "concentration":
      return `${b.symbol} is ${formatBps(b.shareBps)} of the treasury (max ${formatBps(b.maxBps)})`;
    case "risky_token":
      return `${b.symbol}: ${b.reason.replaceAll("_", " ")}`;
    case "thin_liquidity":
      return b.shareBps === null
        ? `${b.symbol}: its top pool has no liquidity, so the ${formatMicroUsd(b.holdingMicroUsd)} held cannot be sold there`
        : `you hold ${formatBps(b.shareBps)} of ${b.symbol}'s top pool (${formatMicroUsd(b.holdingMicroUsd)} of ${formatMicroUsd(b.liquidityMicroUsd)}; max ${formatBps(b.maxBps)}): selling could move the price`;
    case "missing_data":
      return `missing data: ${b.what}`;
    case "stale_data":
      return `${b.what} is ${b.ageSeconds} s old (max ${b.maxSeconds} s)`;
    case "weak_time_lock":
      return `time lock is ${b.seconds} s (min ${b.minSeconds} s)`;
  }
}

function shortfall(microUsd: bigint): string {
  return microUsd > 0n ? `; ${formatMicroUsd(microUsd)} not covered by the plan` : "";
}

export function describeTransfer(t: Transfer, policy: Pick<Policy, "vaults">): string {
  return `move ${formatUnits(t.amount, t.decimals)} ${t.symbol} (${formatMicroUsd(t.valueMicroUsd)}) from the ${vaultName(policy, t.fromVault)} to the ${vaultName(policy, t.toVault)}`;
}

export function describeRemedy(r: Remedy, policy: Pick<Policy, "vaults">): string {
  if (r.kind === "alert") return `alert members: ${r.breach.replaceAll("_", " ")}`;
  return describeTransfer(r, policy);
}
