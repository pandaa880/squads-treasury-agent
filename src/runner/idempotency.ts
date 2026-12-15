/**
 * Invariant 6: one open proposal per breach. A transfer remedy's key is (mint, source vault,
 * destination vault): in this policy the runway top-up (stablecoin, reserve → operating) and the
 * volatility move (non-stable, operating → reserve) never share a key, so the key names the breach.
 *
 * Squads does not store a vault transaction's memo in the account (the memo argument is only logged),
 * and any member could write any memo. So coverage is derived from what the open proposals would
 * actually do: their decoded token transfers. The memo still carries the key for logs.
 */
import { getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import type { PublicKey } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { ceilDiv } from "../money/index.ts";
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

/** What one open proposal would move, per transfer key, and whether it does nothing else. */
export type OpenProposal = {
  index: bigint;
  /**
   * A plain vault transaction: only token transfers from its own vault's token account to another
   * listed vault's ATA, plus ATA creation, memo and compute budget. Anything else (a batch, another
   * instruction, an unresolved account) makes it unclean: it never counts as covering a transfer.
   */
  clean: boolean;
  /** Summed base units per transfer key. */
  amounts: Map<string, bigint>;
};

/**
 * How open proposals cover a transfer. `counted`: clean ones for the same key, added up;
 * `covered`: the first of them when together they reach the threshold; `shortfall`: what is left
 * to propose (0 when covered); `ignored`: unclean ones (bundled with anything else).
 */
export type Coverage = {
  covered: bigint | null;
  /** What the covering proposal itself moves (base units); 0 when nothing covers the transfer. */
  coveredAmount: bigint;
  counted: bigint[];
  ignored: bigint[];
  shortfall: bigint;
};

export function transferKey(t: TransferKeyInput): string {
  return `${t.mint}:${t.fromVault}->${t.toVault}`;
}

/** Memo written with the vault transaction (and spending-limit use): breach + key. */
export function transferMemo(t: TransferKeyInput & { breach: BreachKind }): string {
  return `treasury-agent ${t.breach} ${transferKey(t)}`;
}

/**
 * Invariant 6 without letting a member block the agent: clean open proposals for the same key are
 * added up. Together at or above the plan (less `COVER_TOLERANCE_BPS`) they cover it; otherwise the
 * agent proposes only the shortfall, so a price move between runs never doubles what moves and a
 * 1-unit decoy changes the amount by 1 unit. Unclean proposals are reported and never counted.
 */
export function coverage(
  t: TransferKeyInput & { amount: bigint },
  open: OpenProposal[],
  toleranceBps: bigint = COVER_TOLERANCE_BPS,
): Coverage {
  const key = transferKey(t);
  const enough = coverThreshold(t.amount, toleranceBps);
  const touching = open.filter((p) => p.amounts.has(key));
  const clean = touching.filter((p) => p.clean);
  const openAmount = clean.reduce((sum, p) => sum + p.amounts.get(key)!, 0n);
  // The largest one is the one members should look at (never a 1-unit decoy).
  const largest = clean.toSorted((a, b) => (a.amounts.get(key)! > b.amounts.get(key)! ? -1 : 1))[0];
  const covered = largest && openAmount >= enough ? largest.index : null;
  return {
    covered,
    coveredAmount: covered === null ? 0n : largest!.amounts.get(key)!,
    counted: clean.map((p) => p.index),
    ignored: touching.filter((p) => !p.clean).map((p) => p.index),
    shortfall: covered === null ? t.amount - openAmount : 0n,
  };
}

/**
 * An open proposal still covers a transfer when it moves at least 95% of the plan's amount, so small
 * price moves between runs don't add a new proposal every run.
 * TODO(orchestrator): fold into policy.json later.
 */
export const COVER_TOLERANCE_BPS = 500n;

/** ⌈amount × (10000 − toleranceBps) / 10000⌉, exact in bigint. */
export function coverThreshold(amount: bigint, toleranceBps: bigint): bigint {
  return ceilDiv(amount * (10_000n - toleranceBps), 10_000n);
}

type Vault = { index: number; key: PublicKey };

export function openProposals(args: {
  pending: PendingProposal[];
  multisigPda: PublicKey;
  vaultIndexes: number[];
  tables: LookupTables;
}): OpenProposal[] {
  const vaults: Vault[] = args.vaultIndexes.map((index) => ({
    index,
    key: multisig.getVaultPda({ multisigPda: args.multisigPda, index })[0],
  }));
  return args.pending.flatMap((p) => {
    const tx = p.transaction;
    if (tx.kind !== "vault" && tx.kind !== "batch") return [];
    const own = multisig.getVaultPda({ multisigPda: args.multisigPda, index: tx.vaultIndex })[0];
    const amounts = new Map<string, bigint>();
    let clean = tx.kind === "vault" && tx.unreadable.length === 0;
    for (const { message } of tx.messages) {
      const { keys, unresolvedTables } = resolveAccountKeys(message, args.tables);
      if (unresolvedTables.length > 0) clean = false;
      for (const action of decodeVaultInstructions(message.instructions, keys)) {
        const transfer = vaultTransfer(action, { index: tx.vaultIndex, key: own }, vaults);
        if (transfer)
          amounts.set(transfer.key, (amounts.get(transfer.key) ?? 0n) + transfer.amount);
        else if (action.kind !== "create_ata" && action.kind !== "harmless") clean = false;
      }
    }
    // One plain transfer per proposal: a proposal that also moves another token is not ours to count.
    if (amounts.size > 1) clean = false;
    return amounts.size > 0 ? [{ index: p.index, clean, amounts }] : [];
  });
}

/** A token transfer from `own` vault's ATA, signed by it, to another listed vault's ATA; else null. */
function vaultTransfer(
  action: VaultAction,
  own: Vault,
  vaults: Vault[],
): { key: string; amount: bigint } | null {
  if (action.kind !== "token_transfer") return null;
  const { mint, source, destination, authority } = action;
  if (!mint || !source || !destination || !authority || action.extraAccounts.length > 0)
    return null;
  const programId = action.program === "token-2022" ? TOKEN_2022_PROGRAM_ID : undefined;
  const ata = (owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true, programId);
  if (!authority.equals(own.key) || !source.equals(ata(own.key))) return null;
  const to = vaults.find((v) => v.index !== own.index && ata(v.key).equals(destination));
  if (!to) return null;
  const key = transferKey({ mint: mint.toBase58(), fromVault: own.index, toVault: to.index });
  return { key, amount: action.amount };
}

/** Reads the open proposals (PR #11 loader, batched and owner-checked) and what they would move. */
export async function readOpenProposals(
  read: AccountReader,
  multisigPda: PublicKey,
  vaultIndexes: number[],
): Promise<OpenProposal[]> {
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
  return openProposals({ pending, multisigPda, vaultIndexes, tables });
}
