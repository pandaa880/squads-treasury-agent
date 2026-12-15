/**
 * Acts on the code's plan, within limits. Every plan transfer is acted on whatever the model chose:
 * the model can add a human check, never remove a remedy. When it does not choose the plan option,
 * each transfer goes to a proposal for the members (never the spending limit). Each transfer is
 * skipped when an open proposal already covers it (invariant 6), routed to the members'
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
/** Why a transfer goes to a proposal: the program's rules, or the model asking for a human check. */
export type RouteReason = ProposalReason | "model_review";

/**
 * `transfer`: what this run moves or proposes (the shortfall when open proposals already cover part
 * of the plan; for `already_proposed`, what the covering proposal moves). `counted`: those open proposals. `ignored`: open proposals bundled with anything else.
 */
export type ActResult = {
  transfer: Transfer;
  key: string;
  counted: bigint[];
  ignored: bigint[];
} & (
  | { kind: "proposed"; index: bigint; signature: string }
  | { kind: "spent"; signature: string }
  | { kind: "already_proposed"; index: bigint }
  | { kind: "dry_run"; route: Route; reason?: RouteReason }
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

/** True when the model did not choose the plan: its transfers then wait for the members' vote. */
export function modelWantsReview(result: Pick<AgentResult, "choice">): boolean {
  return result.choice !== PLAN_OPTION_ID;
}

export async function act(args: ActArgs): Promise<ActResult[]> {
  const out: ActResult[] = [];
  // A local copy: each successful spend lowers what is left, so the next transfer routes correctly.
  let limit = args.limit ? { ...args.limit } : null;
  for (const transfer of planTransfers(args.plan)) {
    const result = await actOne(transfer, { ...args, limit });
    // Only what was spent: a partly covered transfer spends its shortfall, not the planned amount.
    const spends =
      result.kind === "spent" || (result.kind === "dry_run" && result.route === "spending_limit");
    if (spends && limit) limit = spentFrom(limit, result.transfer.amount, args.route.nowSeconds);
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

async function actOne(planned: Transfer, args: ActArgs): Promise<ActResult> {
  const key = transferKey(planned);
  // Checked first: the coverage maths below assumes a positive amount.
  const refused = refusalReason(planned, args.allowedVaults);
  if (refused) {
    const error = `refused before sending: ${refused}`;
    return {
      transfer: planned,
      key,
      counted: [],
      ignored: [],
      kind: "failed",
      route: "proposal",
      error,
    };
  }
  const { covered, coveredAmount, counted, ignored, shortfall } = coverage(planned, args.open);
  // The row shows what proposal #covered actually moves on-chain, valued at today's price, so the
  // page and Squads agree even after prices move within the cover tolerance.
  if (covered !== null)
    return {
      transfer: partOf(planned, coveredAmount),
      key,
      counted,
      ignored,
      kind: "already_proposed",
      index: covered,
    };
  const transfer = shortfall === planned.amount ? planned : partOf(planned, shortfall);
  const base = { transfer, key, counted, ignored };
  const decision: { route: "spending_limit" } | { route: "proposal"; reason: RouteReason } =
    modelWantsReview(args.result)
      ? { route: "proposal", reason: "model_review" }
      : chooseRoute(transfer, args.limit, {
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

/** The part of a planned transfer still to propose; its value scales down (display only, floored). */
function partOf(t: Transfer, amount: bigint): Transfer {
  return { ...t, amount, valueMicroUsd: (t.valueMicroUsd * amount) / t.amount };
}
