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
  const { instruction } = await multisig.instructions.vaultTransactionExecute({
    connection,
    multisigPda,
    transactionIndex,
    member: member.publicKey,
  });
  return sendInstructions(connection, member, [instruction]);
}
