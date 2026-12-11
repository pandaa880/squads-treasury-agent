import * as multisig from "@sqds/multisig";
import type { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { sendInstructions } from "../solana/send.ts";

type VoteArgs = {
  connection: Connection;
  multisigPda: PublicKey;
  transactionIndex: bigint;
  member: Keypair;
};

export function approve({ connection, multisigPda, transactionIndex, member }: VoteArgs) {
  const ix = multisig.instructions.proposalApprove({
    multisigPda,
    transactionIndex,
    member: member.publicKey,
  });
  return sendInstructions(connection, member, [ix]);
}

export async function execute({ connection, multisigPda, transactionIndex, member }: VoteArgs) {
  const { instruction, lookupTableAccounts } = await multisig.instructions.vaultTransactionExecute({
    connection,
    multisigPda,
    transactionIndex,
    member: member.publicKey,
  });
  return sendInstructions(connection, member, [instruction], { lookupTables: lookupTableAccounts });
}

/** A member votes against; a rejected proposal can then be closed. Needs Vote permission. */
export function reject({ connection, multisigPda, transactionIndex, member }: VoteArgs) {
  const ix = multisig.instructions.proposalReject({
    multisigPda,
    transactionIndex,
    member: member.publicKey,
  });
  return sendInstructions(connection, member, [ix]);
}

/** A member cancels an approved proposal (threshold of cancels). Needs Vote permission. */
export function cancel({ connection, multisigPda, transactionIndex, member }: VoteArgs) {
  const ix = multisig.instructions.proposalCancel({
    multisigPda,
    transactionIndex,
    member: member.publicKey,
  });
  return sendInstructions(connection, member, [ix]);
}

/**
 * Closes a finished (executed, rejected, cancelled or stale) vault transaction and its proposal.
 * Permissionless: any fee payer can call it; rent always goes to the multisig's rent collector.
 */
export function closeAccounts(args: {
  connection: Connection;
  multisigPda: PublicKey;
  transactionIndex: bigint;
  payer: Keypair;
  rentCollector: PublicKey;
}) {
  const ix = multisig.instructions.vaultTransactionAccountsClose({
    multisigPda: args.multisigPda,
    rentCollector: args.rentCollector,
    transactionIndex: args.transactionIndex,
  });
  return sendInstructions(args.connection, args.payer, [ix]);
}
