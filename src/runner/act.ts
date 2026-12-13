/**
 * Acts on the code's plan, within limits. Transfers happen only when the chosen option is the code's
 * own plan option: the model's choice can only narrow (alerts only), never add a transfer. Each
 * transfer is skipped when an open proposal already covers it (invariant 6), routed to the members'
 * spending limit only when `chooseRoute` says the program would accept it, and otherwise proposed
 * for the human threshold. Amounts, mints and vaults all come from the plan, never from the model.
 */
import type { AgentResult } from "../agent/types.ts";
import type { Plan, Transfer } from "../policy/types.ts";
import {
  availableNow,
  chooseRoute,
  type ProposalReason,
  type RouteContext,
  type SpendingLimitState,
} from "../squads/spending-limit.ts";
import { PLAN_OPTION_ID, planTransfers } from "./adapt.ts";
import { redactSecrets } from "../redact.ts";
import { coverage, type OpenProposal, transferKey, transferMemo } from "./idempotency.ts";

export type Route = "spending_limit" | "proposal";

/**
 * `ignored`: open proposals touching the same key that don't cover it (unclean or smaller), reported
 * as "decoy or partial proposal #n ignored".
 */
export type ActResult = { transfer: Transfer; key: string; ignored: bigint[] } & (
  | { kind: "proposed"; index: bigint; signature: string }
  | { kind: "spent"; signature: string }
  | { kind: "already_proposed"; index: bigint }
  | { kind: "dry_run"; route: Route; reason?: ProposalReason }
  | { kind: "failed"; route: Route; error: string }
);

/** The two ways money can move; both are injected so tests never touch the network. */
export type Sender = {
  propose(transfer: Transfer, memo: string): Promise<{ index: bigint; signature: string }>;
  spend(transfer: Transfer, limit: SpendingLimitState, memo: string): Promise<string>;
};

export type ActArgs = {
  plan: Plan;
  result: Pick<AgentResult, "choice">;
  open: OpenProposal[];
  limit: SpendingLimitState | null;
  route: Omit<RouteContext, "transfersBlocked">;
  dryRun: boolean;
  sender: Sender;
  /** The policy's vault indexes (invariant 3): the only allowed transfer endpoints. */
  allowedVaults: readonly number[];
};

/** Transfers the run may make: the plan's, only when the plan option was chosen. */
export function approvedTransfers(plan: Plan, result: Pick<AgentResult, "choice">): Transfer[] {
  return result.choice === PLAN_OPTION_ID ? planTransfers(plan) : [];
}

export async function act(args: ActArgs): Promise<ActResult[]> {
  const out: ActResult[] = [];
  // A local copy: each successful spend lowers what is left, so the next transfer routes correctly.
  let limit = args.limit ? { ...args.limit } : null;
  for (const transfer of approvedTransfers(args.plan, args.result)) {
    const result = await actOne(transfer, { ...args, limit });
    if (result.kind === "spent" && limit)
      limit = spentFrom(limit, transfer.amount, args.route.nowSeconds);
    out.push(result);
  }
  return out;
}

/**
 * The limit after a spend, for routing the rest of this run: what was available now (period reset
 * applied, like the program) minus the amount. `lastReset = now` keeps a reset from re-applying.
 */
function spentFrom(
  limit: SpendingLimitState,
  amount: bigint,
  nowSeconds: bigint,
): SpendingLimitState {
  const left = availableNow(limit, nowSeconds) - amount;
  return { ...limit, remainingAmount: left > 0n ? left : 0n, lastReset: nowSeconds };
}

const isU8 = (n: number): boolean => Number.isInteger(n) && n >= 0 && n <= 255;

/**
 * Why a transfer must not be sent, or null. Defence in depth: the policy engine already only plans
 * allowlisted moves, but nothing reaches a sender unless it is checked again here (invariant 3).
 */
export function refusalReason(transfer: Transfer, allowedVaults: readonly number[]): string | null {
  if (!isU8(transfer.fromVault) || !isU8(transfer.toVault)) return "vault index is not 0-255";
  if (!allowedVaults.includes(transfer.fromVault))
    return `vault ${transfer.fromVault} is not allowlisted`;
  if (!allowedVaults.includes(transfer.toVault))
    return `vault ${transfer.toVault} is not allowlisted`;
  if (transfer.fromVault === transfer.toVault) return "source and destination vault are the same";
  if (transfer.amount <= 0n) return "amount is not positive";
  return null;
}

async function actOne(transfer: Transfer, args: ActArgs): Promise<ActResult> {
  const key = transferKey(transfer);
  // Checked first: the coverage maths below assumes a positive amount.
  const refused = refusalReason(transfer, args.allowedVaults);
  if (refused) {
    const error = `refused before sending: ${refused}`;
    return { transfer, key, ignored: [], kind: "failed", route: "proposal", error };
  }
  const { covered, ignored } = coverage(transfer, args.open);
  const base = { transfer, key, ignored };
  if (covered !== null) return { ...base, kind: "already_proposed", index: covered };
  const decision = chooseRoute(transfer, args.limit, {
    ...args.route,
    transfersBlocked: args.plan.transfersBlocked,
  });
  const route = decision.route;
  if (args.dryRun) {
    return decision.route === "proposal"
      ? { ...base, kind: "dry_run", route, reason: decision.reason }
      : { ...base, kind: "dry_run", route };
  }
  const memo = transferMemo(transfer);
  try {
    if (route === "spending_limit" && args.limit) {
      const signature = await args.sender.spend(transfer, args.limit, memo);
      return { ...base, kind: "spent", signature };
    }
    const { index, signature } = await args.sender.propose(transfer, memo);
    return { ...base, kind: "proposed", index, signature };
  } catch (error) {
    return { ...base, kind: "failed", route, error: errorText(error) };
  }
}

function errorText(error: unknown): string {
  return redactSecrets(error instanceof Error ? error.message : "unknown error");
}
