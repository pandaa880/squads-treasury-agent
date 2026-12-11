import * as multisig from "@sqds/multisig";
import type { Connection, Keypair, PublicKey, TransactionMessage } from "@solana/web3.js";
import { sendInstructions } from "../solana/send.ts";

export type ProposalRef = {
  multisigPda: PublicKey;
  transactionIndex: bigint;
  proposalPda: PublicKey;
  signature: string;
};

export async function nextTransactionIndex(
  connection: Connection,
  multisigPda: PublicKey,
): Promise<bigint> {
  const account = await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda);
  return BigInt(account.transactionIndex.toString()) + 1n;
}

/**
 * Creates the vault transaction and its proposal in one atomic transaction, signed and paid by
 * the proposer (an Initiate-only member).
 */
export async function proposeVaultTransaction(args: {
  connection: Connection;
  multisigPda: PublicKey;
  proposer: Keypair;
  vaultIndex: number;
  message: TransactionMessage;
  memo?: string;
}): Promise<ProposalRef> {
  const { connection, multisigPda, proposer } = args;
  assertMessageFromVault(multisigPda, args.vaultIndex, args.message);
  const transactionIndex = await nextTransactionIndex(connection, multisigPda);
  const createTx = multisig.instructions.vaultTransactionCreate({
    multisigPda,
    transactionIndex,
    creator: proposer.publicKey,
    vaultIndex: args.vaultIndex,
    ephemeralSigners: 0,
    transactionMessage: args.message,
    memo: args.memo,
  });
  const createProposal = multisig.instructions.proposalCreate({
    multisigPda,
    transactionIndex,
    creator: proposer.publicKey,
  });
  const signature = await sendInstructions(connection, proposer, [createTx, createProposal]);
  const [proposalPda] = multisig.getProposalPda({ multisigPda, transactionIndex });
  return { multisigPda, transactionIndex, proposalPda, signature };
}

/**
 * The inner message must be paid and signed by the vault the proposal executes from; otherwise
 * members could approve a proposal that can only fail at execution.
 */
export function assertMessageFromVault(
  multisigPda: PublicKey,
  vaultIndex: number,
  message: TransactionMessage,
): void {
  const [vault] = multisig.getVaultPda({ multisigPda, index: vaultIndex });
  if (!message.payerKey.equals(vault)) {
    throw new Error(`message is not from vault ${vaultIndex}`);
  }
}

export async function proposalStatus(
  connection: Connection,
  proposalPda: PublicKey,
): Promise<string> {
  const proposal = await multisig.accounts.Proposal.fromAccountAddress(connection, proposalPda);
  // oxlint-disable-next-line no-underscore-dangle -- SDK discriminant field
  return proposal.status.__kind;
}
