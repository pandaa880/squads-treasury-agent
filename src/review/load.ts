/**
 * Reads what the review needs from the chain, in batches: the multisig, its open proposals and
 * their transactions (vault, config or batch), lookup tables and the accounts instructions touch.
 * RPC is untrusted: an account is decoded only when its owner program and discriminator match, and
 * an account that fails to decode becomes an "unreadable" entry, never a silent skip.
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
type Info = AccountInfo<Buffer> | null;

export type MultisigInfo = {
  threshold: number;
  /** Seconds. */
  timeLock: number;
  transactionIndex: bigint;
  staleTransactionIndex: bigint;
  source: Source;
};

/** One inner message: the vault transaction's, or one transaction of a batch. */
export type VaultMessageRef = { label: string; account: PublicKey; message: VaultMessage };
export type UnreadableRef = { label: string; account: PublicKey };

export type PendingTransaction =
  | {
      kind: "vault" | "batch";
      vaultIndex: number;
      messages: VaultMessageRef[];
      /** Batch transactions that are missing or fail to decode. */
      unreadable: UnreadableRef[];
    }
  | { kind: "config"; actions: ConfigAction[] }
  /** Missing, not a known Squads transaction, or failed to decode. */
  | { kind: "unreadable"; account: PublicKey; reason: string };

export type ProposalStatus = "Active" | "Approved" | "Executing" | "Unreadable";

export type PendingProposal = {
  index: bigint;
  status: ProposalStatus;
  approvals: number;
  proposalAccount: PublicKey;
  transaction: PendingTransaction;
  /** When the proposal and transaction accounts were read. */
  fetchedAt: string;
};

export type TokenAccountInfo = {
  owner: PublicKey;
  mint: PublicKey;
  delegate: PublicKey | null;
  delegatedAmount: bigint;
  closeAuthority: PublicKey | null;
};

/** Raw accounts keyed by base58; `null` = does not exist. */
export type ChainAccounts = { infos: Map<string, Info>; source: Source };

const now = () => new Date().toISOString();

/**
 * Counts read from RPC are untrusted: caps keep a hostile value from hanging the run. Squads batches
 * are small; a treasury multisig is far below this many transactions.
 */
export const MAX_BATCH_SIZE = 64;
export const MAX_TRANSACTION_INDEX = 100_000n;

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

/**
 * Every index ever used. Stale proposals can no longer be voted on, but an Approved vault or batch
 * transaction at or below the stale index can still execute, so all indexes are read and only
 * stale Active proposals are dropped.
 */
export function proposalIndexes(info: MultisigInfo): bigint[] {
  if (info.transactionIndex > MAX_TRANSACTION_INDEX) {
    throw new Error(
      `multisig transaction index ${info.transactionIndex} is above ${MAX_TRANSACTION_INDEX}: review it by hand`,
    );
  }
  const indexes: bigint[] = [];
  for (let i = 1n; i <= info.transactionIndex; i += 1n) indexes.push(i);
  return indexes;
}

type BatchHeader = { kind: "batch_header"; vaultIndex: number; size: number };

/**
 * Proposals that can still be approved or executed, with their transactions. Draft proposals are
 * left out: they cannot be approved until activated, and are reviewed on the run after that.
 */
export async function loadPendingProposals(
  read: AccountReader,
  multisigPda: PublicKey,
  info: MultisigInfo,
): Promise<PendingProposal[]> {
  const indexes = proposalIndexes(info);
  const proposalKeys = indexes.map(
    (index) => multisig.getProposalPda({ multisigPda, transactionIndex: index })[0],
  );
  const transactionKeys = indexes.map(
    (index) => multisig.getTransactionPda({ multisigPda, index })[0],
  );
  const infos = await read([...proposalKeys, ...transactionKeys]);
  const fetchedAt = now();
  const open = indexes.flatMap((index, i) => {
    const proposal = decodeProposal(infos[i] ?? null);
    if (!proposal) return [];
    if (proposal.status === "Active" && index <= info.staleTransactionIndex) return [];
    const transaction = decodeTransaction(transactionKeys[i]!, infos[indexes.length + i] ?? null);
    return [{ index, ...proposal, proposalAccount: proposalKeys[i]!, transaction, fetchedAt }];
  });
  const batches = await loadBatches(read, multisigPda, open);
  return open.map((p) =>
    p.transaction.kind === "batch_header"
      ? { ...p, transaction: batches.get(p.index)! }
      : { ...p, transaction: p.transaction },
  );
}

/**
 * null only when there is no proposal account (a transaction may exist without one). An account that
 * is there but not a Squads Proposal (other owner or discriminator) is Unreadable, never skipped: a
 * hostile RPC must not be able to hide a proposal by mislabelling it.
 */
function decodeProposal(info: Info): { status: ProposalStatus; approvals: number } | null {
  if (!info) return null;
  if (!isSquads(info, generated.proposalDiscriminator))
    return { status: "Unreadable", approvals: 0 };
  try {
    const [proposal] = accounts.Proposal.fromAccountInfo(info);
    // oxlint-disable-next-line no-underscore-dangle -- SDK discriminant field
    const status = proposal.status.__kind;
    if (status !== "Active" && status !== "Approved" && status !== "Executing") return null;
    return { status, approvals: proposal.approved.length };
  } catch {
    return { status: "Unreadable", approvals: 0 };
  }
}

function decodeTransaction(key: PublicKey, info: Info): PendingTransaction | BatchHeader {
  const unreadable = (reason: string): PendingTransaction => ({
    kind: "unreadable",
    account: key,
    reason,
  });
  if (!info) return unreadable("transaction account is missing");
  try {
    if (isSquads(info, generated.vaultTransactionDiscriminator)) {
      const [tx] = accounts.VaultTransaction.fromAccountInfo(info);
      const messages = [{ label: "vault transaction", account: key, message: tx.message }];
      return { kind: "vault", vaultIndex: tx.vaultIndex, messages, unreadable: [] };
    }
    if (isSquads(info, generated.configTransactionDiscriminator)) {
      return {
        kind: "config",
        actions: accounts.ConfigTransaction.fromAccountInfo(info)[0].actions,
      };
    }
    if (isSquads(info, generated.batchDiscriminator)) {
      const [batch] = accounts.Batch.fromAccountInfo(info);
      if (batch.size > MAX_BATCH_SIZE) {
        return unreadable(`batch size ${batch.size} is above ${MAX_BATCH_SIZE}`);
      }
      return { kind: "batch_header", vaultIndex: batch.vaultIndex, size: batch.size };
    }
  } catch {
    return unreadable("transaction account failed to decode");
  }
  return unreadable("not a vault, config or batch transaction");
}

/** Reads every transaction of every batch (`1..size`) in one batched call. */
async function loadBatches(
  read: AccountReader,
  multisigPda: PublicKey,
  open: { index: bigint; transaction: PendingTransaction | BatchHeader }[],
): Promise<Map<bigint, PendingTransaction>> {
  const wanted = open.flatMap(({ index, transaction }) =>
    transaction.kind === "batch_header"
      ? Array.from({ length: transaction.size }, (_, i) => ({
          batchIndex: index,
          label: `batch transaction ${i + 1}`,
          account: multisig.getBatchTransactionPda({
            multisigPda,
            batchIndex: index,
            transactionIndex: i + 1,
          })[0],
        }))
      : [],
  );
  const infos = wanted.length > 0 ? await read(wanted.map((w) => w.account)) : [];
  const out = new Map<bigint, PendingTransaction>();
  for (const { index, transaction } of open) {
    if (transaction.kind !== "batch_header") continue;
    out.set(index, {
      kind: "batch",
      vaultIndex: transaction.vaultIndex,
      messages: [],
      unreadable: [],
    });
  }
  for (const [i, w] of wanted.entries()) {
    const tx = out.get(w.batchIndex);
    if (tx?.kind !== "batch") continue;
    const message = batchMessage(infos[i] ?? null);
    if (message) tx.messages.push({ label: w.label, account: w.account, message });
    else tx.unreadable.push({ label: w.label, account: w.account });
  }
  return out;
}

function batchMessage(info: Info): VaultMessage | null {
  if (!info || !isSquads(info, generated.vaultBatchTransactionDiscriminator)) return null;
  try {
    return accounts.VaultBatchTransaction.fromAccountInfo(info)[0].message;
  } catch {
    return null;
  }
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
  const infos = unique.length > 0 ? await read(unique) : [];
  const out: LookupTables = new Map();
  unique.forEach((key, i) => out.set(key.toBase58(), lookupAddresses(infos[i] ?? null)));
  return out;
}

function lookupAddresses(info: Info): PublicKey[] | null {
  if (!info || !info.owner.equals(AddressLookupTableProgram.programId)) return null;
  try {
    return AddressLookupTableAccount.deserialize(info.data).addresses;
  } catch {
    return null;
  }
}

/** Raw accounts that instructions touch (token accounts, programs), read in one batch. */
export async function loadAccounts(read: AccountReader, keys: PublicKey[]): Promise<ChainAccounts> {
  const unique = uniqueKeys(keys);
  const infos = unique.length > 0 ? await read(unique) : [];
  const source = rpcSource("token_account", now());
  const out = new Map<string, Info>();
  unique.forEach((key, i) => out.set(key.toBase58(), infos[i] ?? null));
  return { infos: out, source };
}

/** A Token or Token-2022 account, or `null` when missing or anything else. */
export function tokenAccountOf(key: PublicKey, info: Info | undefined): TokenAccountInfo | null {
  if (!info) return null;
  const program = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].find((p) => p.equals(info.owner));
  if (!program) return null;
  try {
    const account = unpackAccount(key, info, program);
    return {
      owner: account.owner,
      mint: account.mint,
      delegate: account.delegate,
      delegatedAmount: account.delegatedAmount,
      closeAuthority: account.closeAuthority,
    };
  } catch {
    return null;
  }
}

function uniqueKeys(keys: PublicKey[]): PublicKey[] {
  const seen = new Map<string, PublicKey>();
  for (const key of keys) seen.set(key.toBase58(), key);
  return [...seen.values()];
}
