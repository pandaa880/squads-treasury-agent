/**
 * Builders for the demo's suspicious proposals: what a careless or compromised member could put up
 * for approval. They exist so the review has something real to flag on devnet. Never used by the
 * agent: its own transfers go through `buildVaultTransfer`, which refuses outside destinations.
 */
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { PublicKey, TransactionMessage } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";

type ConfigAction = multisig.generated.ConfigAction;
const { Permissions } = multisig.types;
const UNUSED_BLOCKHASH = PublicKey.default.toBase58();

/** Vault → outside wallet: creates the wallet's token account (vault pays rent), then sends. */
export function buildOutsideTransfer(input: {
  vault: PublicKey;
  mint: PublicKey;
  decimals: number;
  outsideOwner: PublicKey;
  amount: bigint;
  tokenProgramId?: PublicKey;
}): TransactionMessage {
  if (input.amount <= 0n) throw new Error("amount must be positive");
  const programId = input.tokenProgramId ?? TOKEN_PROGRAM_ID;
  const source = getAssociatedTokenAddressSync(input.mint, input.vault, true, programId);
  const destination = getAssociatedTokenAddressSync(
    input.mint,
    input.outsideOwner,
    true,
    programId,
  );
  return new TransactionMessage({
    payerKey: input.vault,
    recentBlockhash: UNUSED_BLOCKHASH,
    instructions: [
      createAssociatedTokenAccountIdempotentInstruction(
        input.vault,
        destination,
        input.outsideOwner,
        input.mint,
        programId,
      ),
      createTransferCheckedInstruction(
        source,
        input.mint,
        destination,
        input.vault,
        input.amount,
        input.decimals,
        [],
        programId,
      ),
    ],
  });
}

/** Adds an outsider with every permission and lowers the threshold by one (never below 1). */
export function suspiciousConfigActions(input: {
  newMember: PublicKey;
  currentThreshold: number;
}): ConfigAction[] {
  return [
    { __kind: "AddMember", newMember: { key: input.newMember, permissions: Permissions.all() } },
    { __kind: "ChangeThreshold", newThreshold: Math.max(1, input.currentThreshold - 1) },
  ];
}

/** 90% of a balance: big enough to trip the size rule, leaves dust so it can still be executed. */
export function mostOf(balance: bigint): bigint {
  return (balance * 9n) / 10n;
}
