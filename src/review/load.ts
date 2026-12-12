/**
 * Reads what the review needs from the chain, in batches: the multisig, its pending proposals and
 * their transactions, lookup tables and destination token accounts. RPC is untrusted, so every
 * account's owner program and discriminator are checked before it is decoded.
 */
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, unpackAccount } from "@solana/spl-token";
import {
  type AccountInfo,
  AddressLookupTableAccount,
  AddressLookupTableProgram,
  PublicKey,
} from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import type { Source } from "../coingecko/parse.ts";
import type { LookupTables } from "./keys.ts";
import { type AccountReader, rpcSource } from "./reader.ts";

const { accounts, generated } = multisig;
type VaultMessage = multisig.generated.VaultTransactionMessage;
type ConfigAction = multisig.generated.ConfigAction;

export type MultisigInfo = {
  threshold: number;
  /** Seconds. */
  timeLock: number;
  transactionIndex: bigint;
  staleTransactionIndex: bigint;
  source: Source;
};

export type PendingTransaction =
  | { kind: "vault"; vaultIndex: number; message: VaultMessage }
  | { kind: "config"; actions: ConfigAction[] }
  | { kind: "unsupported" };

export type PendingProposal = {
  index: bigint;
  status: "Active" | "Approved";
  approvals: number;
  transaction: PendingTransaction;
  /** When the proposal and transaction accounts were read (together). */
  fetchedAt: string;
};

export type TokenAccountInfo = { owner: PublicKey; mint: PublicKey };
/** Keyed by token account (base58); `null` = missing or not a token account. */
export type TokenAccounts = Map<string, TokenAccountInfo | null>;

const now = () => new Date().toISOString();

export async function loadMultisig(
  read: AccountReader,
  multisigPda: PublicKey,
): Promise<MultisigInfo> {
  const [info] = await read([multisigPda]);
  const fetchedAt = now();
  if (!info || !isSquads(info, generated.multisigDiscriminator)) {
    throw new Error("multisig account not found or not a Squads multisig");
  }
  const [account] = accounts.Multisig.fromAccountInfo(info);
  return {
    threshold: account.threshold,
    timeLock: account.timeLock,
    transactionIndex: BigInt(account.transactionIndex.toString()),
    staleTransactionIndex: BigInt(account.staleTransactionIndex.toString()),
    source: rpcSource("multisig", fetchedAt),
  };
}

/** Indexes that can still be voted on: after the stale index, up to the latest. */
export function pendingIndexes(info: MultisigInfo): bigint[] {
  const indexes: bigint[] = [];
  for (let i = info.staleTransactionIndex + 1n; i <= info.transactionIndex; i += 1n)
    indexes.push(i);
  return indexes;
}

/** Active or Approved proposals with their vault or config transaction. */
export async function loadPendingProposals(
  read: AccountReader,
  multisigPda: PublicKey,
  info: MultisigInfo,
): Promise<PendingProposal[]> {
  const indexes = pendingIndexes(info);
  const keys = indexes.flatMap((index) => [
    multisig.getProposalPda({ multisigPda, transactionIndex: index })[0],
    multisig.getTransactionPda({ multisigPda, index })[0],
  ]);
  const infos = await read(keys);
  const fetchedAt = now();
  const pending: PendingProposal[] = [];
  indexes.forEach((index, i) => {
    const proposal = decodeProposal(infos[2 * i] ?? null);
    if (!proposal) return;
    pending.push({
      index,
      ...proposal,
      transaction: decodeTransaction(infos[2 * i + 1] ?? null),
      fetchedAt,
    });
  });
  return pending;
}

function decodeProposal(
  info: AccountInfo<Buffer> | null,
): { status: "Active" | "Approved"; approvals: number } | null {
  if (!info || !isSquads(info, generated.proposalDiscriminator)) return null;
  const [proposal] = accounts.Proposal.fromAccountInfo(info);
  // oxlint-disable-next-line no-underscore-dangle -- SDK discriminant field
  const status = proposal.status.__kind;
  if (status !== "Active" && status !== "Approved") return null;
  return { status, approvals: proposal.approved.length };
}

function decodeTransaction(info: AccountInfo<Buffer> | null): PendingTransaction {
  if (info && isSquads(info, generated.vaultTransactionDiscriminator)) {
    const [tx] = accounts.VaultTransaction.fromAccountInfo(info);
    return { kind: "vault", vaultIndex: tx.vaultIndex, message: tx.message };
  }
  if (info && isSquads(info, generated.configTransactionDiscriminator)) {
    const [tx] = accounts.ConfigTransaction.fromAccountInfo(info);
    return { kind: "config", actions: tx.actions };
  }
  return { kind: "unsupported" };
}

function isSquads(info: AccountInfo<Buffer>, discriminator: number[]): boolean {
  return (
    info.owner.equals(multisig.PROGRAM_ID) &&
    info.data.length >= 8 &&
    discriminator.every((byte, i) => info.data[i] === byte)
  );
}

export async function loadLookupTables(
  read: AccountReader,
  tables: PublicKey[],
): Promise<LookupTables> {
  const unique = uniqueKeys(tables);
  const infos = await read(unique);
  const out: LookupTables = new Map();
  unique.forEach((key, i) => out.set(key.toBase58(), lookupAddresses(infos[i] ?? null)));
  return out;
}

function lookupAddresses(info: AccountInfo<Buffer> | null): PublicKey[] | null {
  if (!info || !info.owner.equals(AddressLookupTableProgram.programId)) return null;
  try {
    return AddressLookupTableAccount.deserialize(info.data).addresses;
  } catch {
    return null;
  }
}

export async function loadTokenAccounts(
  read: AccountReader,
  keys: PublicKey[],
): Promise<{ accounts: TokenAccounts; source: Source }> {
  const unique = uniqueKeys(keys);
  const infos = unique.length > 0 ? await read(unique) : [];
  const source = rpcSource("token_account", now());
  const out: TokenAccounts = new Map();
  unique.forEach((key, i) => out.set(key.toBase58(), tokenAccount(key, infos[i] ?? null)));
  return { accounts: out, source };
}

function tokenAccount(key: PublicKey, info: AccountInfo<Buffer> | null): TokenAccountInfo | null {
  if (!info) return null;
  const program = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].find((p) => p.equals(info.owner));
  if (!program) return null;
  try {
    const account = unpackAccount(key, info, program);
    return { owner: account.owner, mint: account.mint };
  } catch {
    return null;
  }
}

function uniqueKeys(keys: PublicKey[]): PublicKey[] {
  const seen = new Map<string, PublicKey>();
  for (const key of keys) seen.set(key.toBase58(), key);
  return [...seen.values()];
}
