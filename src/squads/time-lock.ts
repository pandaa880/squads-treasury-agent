/**
 * The members' time lock (plan d4b): a config proposal that sets the multisig's time lock, so every
 * later proposal waits that long between approval and execution and members can still cancel it.
 * Members create, approve and execute it; the agent never does.
 */
import * as multisig from "@sqds/multisig";
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { type ConfigAction, type ConfigProposal, configResumeProblems } from "./config-proposal.ts";

type SetTimeLock = Extract<ConfigAction, { __kind: "SetTimeLock" }>;

/** Squads v4's upper bound for a time lock: three months. */
export const MAX_TIME_LOCK_SECONDS = 7_776_000;

export function setTimeLockAction(seconds: number): SetTimeLock {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_TIME_LOCK_SECONDS) {
    throw new Error(
      `time lock must be a whole number of seconds from 1 to ${MAX_TIME_LOCK_SECONDS}`,
    );
  }
  return { __kind: "SetTimeLock", newTimeLock: seconds };
}

/** Config transaction with the single SetTimeLock action, plus its proposal (one atomic send). */
export function buildSetTimeLockProposal(args: {
  multisigPda: PublicKey;
  transactionIndex: bigint;
  creator: PublicKey;
  seconds: number;
  memo?: string;
}): TransactionInstruction[] {
  const { multisigPda, transactionIndex, creator } = args;
  return [
    multisig.instructions.configTransactionCreate({
      multisigPda,
      transactionIndex,
      creator,
      actions: [setTimeLockAction(args.seconds)],
      memo: args.memo,
    }),
    multisig.instructions.proposalCreate({ multisigPda, transactionIndex, creator }),
  ];
}

/** Empty = the saved proposal is exactly our SetTimeLock to `seconds`, open and not stale. */
export function timeLockResumeProblems(args: {
  index: bigint;
  staleTransactionIndex: bigint;
  transaction: ConfigProposal | null;
  status: string | null;
  multisigPda: PublicKey;
  seconds: number;
}): string[] {
  return configResumeProblems({
    ...args,
    actionProblems: (action) => {
      if (!multisig.types.isConfigActionSetTimeLock(action)) return ["not a SetTimeLock action"];
      return action.newTimeLock === args.seconds ? [] : ["time lock differs"];
    },
  });
}
