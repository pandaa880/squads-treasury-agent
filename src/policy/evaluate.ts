/**
 * Evaluates a snapshot against the members' policy: typed breaches plus one combined remedy plan.
 * Pure and deterministic (time comes in as `now`). Amounts are computed here, never by a model
 * (invariant 2); with missing or stale data the plan holds alerts only (invariant 5).
 */
import type { Snapshot } from "../treasury/snapshot.ts";
import { dataBreaches } from "./freshness.ts";
import { rebalance } from "./rebalance.ts";
import { concentrationBreaches, timeLockBreaches, tokenRiskBreaches } from "./risk.ts";
import type { Breach, Plan, Policy, Remedy, TimeLock } from "./types.ts";

export type EvaluateInput = { snapshot: Snapshot; policy: Policy; timeLock: TimeLock; now: Date };

export function evaluate({ snapshot, policy, timeLock, now }: EvaluateInput): Plan {
  const data = dataBreaches(snapshot, timeLock, policy, now);
  const transfersBlocked = data.length > 0;
  // Valuing holdings needs every price; with bad data these rules don't run at all.
  const valued = transfersBlocked ? { breaches: [], transfers: [] } : rebalance(snapshot, policy);
  const breaches: Breach[] = [
    ...data,
    ...valued.breaches,
    // An alert, so it survives stale data (invariant 5); it only needs a price for every holding.
    ...(everyHoldingPriced(snapshot) ? concentrationBreaches(snapshot, policy) : []),
    ...tokenRiskBreaches(snapshot, policy),
    ...timeLockBreaches(timeLock, policy),
  ];
  const alerts: Remedy[] = breaches
    .filter(needsAlert)
    .map((b) => ({ kind: "alert", breach: b.kind }));
  return {
    breaches,
    remedies: [...valued.transfers, ...alerts],
    transfersBlocked,
    evaluatedAt: now.toISOString(),
  };
}

function everyHoldingPriced(snapshot: Snapshot): boolean {
  return snapshot.holdings.every((h) => h.amount === 0n || h.valueMicroUsd !== null);
}

/** Transfer rules alert only when the plan can't fully fix them; every other breach always alerts. */
function needsAlert(breach: Breach): boolean {
  if (breach.kind === "operating_runway") return breach.shortfallAfterPlanMicroUsd > 0n;
  if (breach.kind === "operating_volatility") return breach.excessAfterPlanMicroUsd > 0n;
  return true;
}
