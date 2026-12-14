/**
 * Shared check before members approve a saved config proposal (spending limit, time lock). The
 * proposal index is saved before the send, so after a failed send another proposal may sit at that
 * index: members only ever approve our own single-action config transaction, not stale, still open.
 */
import type { PublicKey } from "@solana/web3.js";
import type * as multisig from "@sqds/multisig";

export type ConfigAction = multisig.types.ConfigAction;

export type ConfigProposal = {
  multisig: PublicKey;
  index: bigint;
  actions: ConfigAction[];
};

/** Why the saved proposal at `index` must not be resumed (empty = safe to approve and execute). */
export function configResumeProblems(args: {
  index: bigint;
  staleTransactionIndex: bigint;
  transaction: ConfigProposal | null;
  status: string | null;
  multisigPda: PublicKey;
  /** Problems with the single action (wrong kind or settings); empty = it is ours. */
  actionProblems: (action: ConfigAction) => string[];
}): string[] {
  const { index, transaction: tx } = args;
  if (index <= args.staleTransactionIndex) {
    return [`proposal ${index} is stale (a later config change executed)`];
  }
  if (!tx) return [`no config transaction at index ${index}`];
  const problems: string[] = [];
  if (!tx.multisig.equals(args.multisigPda)) problems.push("another multisig");
  if (tx.index !== index) problems.push(`stored index ${tx.index}`);
  if (tx.actions.length !== 1) problems.push(`${tx.actions.length} actions, wanted one`);
  const action = tx.actions[0];
  if (action) problems.push(...args.actionProblems(action));
  else problems.push("no action");
  if (args.status !== "Active" && args.status !== "Approved") {
    problems.push(`status ${args.status ?? "none"}, wanted Active or Approved`);
  }
  return problems;
}
