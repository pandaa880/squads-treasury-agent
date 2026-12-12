/**
 * Invariant 6: one open proposal per breach. A transfer remedy's key is (mint, source vault,
 * destination vault): in this policy the runway top-up (stablecoin, reserve → operating) and the
 * volatility move (non-stable, operating → reserve) never share a key, so the key names the breach.
 *
 * Squads does not store a vault transaction's memo in the account (the memo argument is only logged),
 * and any member could write any memo. So open keys are derived from what the pending proposals
 * would actually do: their decoded token transfers. The memo still carries the key for logs.
 */
import { getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import type { PublicKey } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import type { BreachKind } from "../policy/types.ts";
import { decodeVaultInstructions, type VaultAction } from "../review/decode-vault.ts";
import { type LookupTables, resolveAccountKeys } from "../review/keys.ts";
import {
  loadLookupTables,
  loadMultisig,
  loadPendingProposals,
  type PendingProposal,
} from "../review/load.ts";
import type { AccountReader } from "../review/reader.ts";

export type TransferKeyInput = { mint: string; fromVault: number; toVault: number };

/** Open transfer keys → the pending proposal index that already covers them. */
export type OpenKeys = Map<string, bigint>;

export function transferKey(t: TransferKeyInput): string {
  return `${t.mint}:${t.fromVault}->${t.toVault}`;
}

/** Memo written with the vault transaction (and spending-limit use): breach + key. */
export function transferMemo(t: TransferKeyInput & { breach: BreachKind }): string {
  return `treasury-agent ${t.breach} ${transferKey(t)}`;
}

/**
 * Keys of every token transfer in the open (Active, Approved, Executing) vault or batch proposals that moves a mint
 * from one listed vault's token account to another listed vault's associated token account.
 */
export function openTransferKeys(args: {
  pending: PendingProposal[];
  multisigPda: PublicKey;
  vaultIndexes: number[];
  tables: LookupTables;
}): OpenKeys {
  const vaults = args.vaultIndexes.map((index) => ({
    index,
    key: multisig.getVaultPda({ multisigPda: args.multisigPda, index })[0],
  }));
  const open: OpenKeys = new Map();
  for (const p of args.pending) {
    if (p.transaction.kind !== "vault" && p.transaction.kind !== "batch") continue;
    const { vaultIndex, messages } = p.transaction;
    for (const { message } of messages) {
      const { keys } = resolveAccountKeys(message, args.tables);
      for (const action of decodeVaultInstructions(message.instructions, keys)) {
        const key = keyOf(action, vaultIndex, vaults);
        if (key && !open.has(key)) open.set(key, p.index);
      }
    }
  }
  return open;
}

function keyOf(
  action: VaultAction,
  vaultIndex: number,
  vaults: { index: number; key: PublicKey }[],
): string | null {
  if (action.kind !== "token_transfer" || !action.mint || !action.destination) return null;
  const { mint, destination } = action;
  const programId = action.program === "token-2022" ? TOKEN_2022_PROGRAM_ID : undefined;
  const to = vaults.find(
    (v) =>
      v.index !== vaultIndex &&
      getAssociatedTokenAddressSync(mint, v.key, true, programId).equals(destination),
  );
  return to
    ? transferKey({ mint: mint.toBase58(), fromVault: vaultIndex, toVault: to.index })
    : null;
}

/** Reads the pending proposals (PR #11 loader, batched and owner-checked) and returns open keys. */
export async function readOpenTransferKeys(
  read: AccountReader,
  multisigPda: PublicKey,
  vaultIndexes: number[],
): Promise<OpenKeys> {
  const info = await loadMultisig(read, multisigPda);
  const pending = await loadPendingProposals(read, multisigPda, info);
  const tableKeys = pending.flatMap((p) =>
    p.transaction.kind === "vault" || p.transaction.kind === "batch"
      ? p.transaction.messages.flatMap((m) =>
          m.message.addressTableLookups.map((l) => l.accountKey),
        )
      : [],
  );
  const tables = await loadLookupTables(read, tableKeys);
  return openTransferKeys({ pending, multisigPda, vaultIndexes, tables });
}
