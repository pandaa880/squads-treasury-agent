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
  chooseRoute,
  type ProposalReason,
  type RouteContext,
  type SpendingLimitState,
} from "../squads/spending-limit.ts";
import { PLAN_OPTION_ID, planTransfers } from "./adapt.ts";
import { type OpenKeys, transferKey, transferMemo } from "./idempotency.ts";

export type Route = "spending_limit" | "proposal";

export type ActResult = { transfer: Transfer; key: string } & (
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
  openKeys: OpenKeys;
  limit: SpendingLimitState | null;
  route: Omit<RouteContext, "transfersBlocked">;
  dryRun: boolean;
  sender: Sender;
};

/** Transfers the run may make: the plan's, only when the plan option was chosen. */
export function approvedTransfers(plan: Plan, result: Pick<AgentResult, "choice">): Transfer[] {
  return result.choice === PLAN_OPTION_ID ? planTransfers(plan) : [];
}

export async function act(args: ActArgs): Promise<ActResult[]> {
  const out: ActResult[] = [];
  for (const transfer of approvedTransfers(args.plan, args.result)) {
    out.push(await actOne(transfer, args));
  }
  return out;
}

async function actOne(transfer: Transfer, args: ActArgs): Promise<ActResult> {
  const key = transferKey(transfer);
  const open = args.openKeys.get(key);
  if (open !== undefined) return { transfer, key, kind: "already_proposed", index: open };
  const decision = chooseRoute(transfer, args.limit, {
    ...args.route,
    transfersBlocked: args.plan.transfersBlocked,
  });
  const route = decision.route;
  if (args.dryRun) {
    return decision.route === "proposal"
      ? { transfer, key, kind: "dry_run", route, reason: decision.reason }
      : { transfer, key, kind: "dry_run", route };
  }
  const memo = transferMemo(transfer);
  try {
    if (route === "spending_limit" && args.limit) {
      const signature = await args.sender.spend(transfer, args.limit, memo);
      return { transfer, key, kind: "spent", signature };
    }
    const { index, signature } = await args.sender.propose(transfer, memo);
    return { transfer, key, kind: "proposed", index, signature };
  } catch (error) {
    return { transfer, key, kind: "failed", route, error: errorText(error) };
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}
