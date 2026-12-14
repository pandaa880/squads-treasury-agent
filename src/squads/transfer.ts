import { PublicKey, TransactionMessage } from "@solana/web3.js";
import { createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";

const U64_MAX = 2n ** 64n - 1n;

export type VaultTransferInput = {
  /** Source vault PDA: owner of the source token account and signer of the inner transfer. */
  vault: PublicKey;
  mint: PublicKey;
  decimals: number;
  /** Owner of the destination token account (v1: another vault of the same multisig). */
  destinationOwner: PublicKey;
  /** Integer base units. */
  amount: bigint;
  allowedDestinations: readonly PublicKey[];
};

/**
 * Squads stores the inner message without its blockhash (the vault executes it later via CPI), so a
 * fixed placeholder avoids an RPC call and any impression that the proposal can expire.
 */
const UNUSED_BLOCKHASH = PublicKey.default.toBase58();

/**
 * Builds the inner message a Squads vault transaction will execute: one SPL `transferChecked`
 * between associated token accounts. Pure: no network. Refuses anything outside the allowlist.
 */
export function buildVaultTransfer(input: VaultTransferInput): TransactionMessage {
  assertTransferAllowed(input);
  const source = getAssociatedTokenAddressSync(input.mint, input.vault, true);
  const destination = getAssociatedTokenAddressSync(input.mint, input.destinationOwner, true);
  const transfer = createTransferCheckedInstruction(
    source,
    input.mint,
    destination,
    input.vault,
    input.amount,
    input.decimals,
  );
  return new TransactionMessage({
    payerKey: input.vault,
    recentBlockhash: UNUSED_BLOCKHASH,
    instructions: [transfer],
  });
}

function assertTransferAllowed(input: VaultTransferInput): void {
  if (input.mint.equals(PublicKey.default)) {
    throw new Error("native SOL is not an SPL mint: refusing to build a token transfer");
  }
  if (input.amount <= 0n) throw new Error("amount must be positive");
  if (input.amount > U64_MAX) throw new Error("amount exceeds u64");
  if (!Number.isInteger(input.decimals) || input.decimals < 0 || input.decimals > 255) {
    throw new Error("decimals must be an integer 0..255");
  }
  if (input.destinationOwner.equals(input.vault)) {
    throw new Error("destination must differ from the source vault");
  }
  if (!input.allowedDestinations.some((d) => d.equals(input.destinationOwner))) {
    throw new Error("destination is not on the allowlist");
  }
}
