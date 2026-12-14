/**
 * An in-memory chain for review tests: Squads accounts serialised with the SDK's own serialisers,
 * lookup tables and token accounts in their on-chain layouts. Keys are generated per test.
 */
import { ACCOUNT_SIZE, AccountLayout, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  type AccountInfo,
  AddressLookupTableAccount,
  AddressLookupTableProgram,
  Keypair,
  PublicKey,
  type TransactionMessage,
} from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import type { AccountReader } from "../../src/review/reader.ts";

const { accounts, types, utils } = multisig;
type ConfigAction = multisig.generated.ConfigAction;
type Member = multisig.generated.Member;
export type Status = "Active" | "Approved" | "Executing" | "Executed" | "Rejected" | "Cancelled";

const LOOKUP_TABLE_META_SIZE = 56;

export class FakeChain {
  readonly multisigPda = Keypair.generate().publicKey;
  readonly creator = Keypair.generate().publicKey;
  private readonly store = new Map<string, AccountInfo<Buffer>>();

  readonly read: AccountReader = async (keys) =>
    keys.map((k) => this.store.get(k.toBase58()) ?? null);

  vault(index: number): PublicKey {
    return multisig.getVaultPda({ multisigPda: this.multisigPda, index })[0];
  }

  set(
    key: PublicKey,
    data: Buffer,
    owner: PublicKey = multisig.PROGRAM_ID,
    executable = false,
  ): void {
    this.store.set(key.toBase58(), { data, owner, lamports: 1, executable });
  }

  /** A deployed program (for transfer-hook tests). */
  setProgram(key: PublicKey): void {
    this.set(
      key,
      Buffer.alloc(0),
      new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"),
      true,
    );
  }

  delete(key: PublicKey): void {
    this.store.delete(key.toBase58());
  }

  setMultisig(settings: {
    threshold: number;
    timeLock?: number;
    transactionIndex: number;
    staleTransactionIndex?: number;
    members?: Member[];
  }): void {
    const account = accounts.Multisig.fromArgs({
      createKey: Keypair.generate().publicKey,
      configAuthority: PublicKey.default,
      threshold: settings.threshold,
      timeLock: settings.timeLock ?? 0,
      transactionIndex: settings.transactionIndex,
      staleTransactionIndex: settings.staleTransactionIndex ?? 0,
      rentCollector: null,
      bump: 255,
      members: settings.members ?? [],
    });
    this.set(this.multisigPda, account.serialize()[0]);
  }

  setProposal(index: number, status: Status, approvals = 0): void {
    const account = accounts.Proposal.fromArgs({
      multisig: this.multisigPda,
      transactionIndex: index,
      status: (status === "Executing"
        ? { __kind: status }
        : { __kind: status, timestamp: 0 }) as multisig.generated.ProposalStatus,
      bump: 255,
      approved: Array.from({ length: approvals }, () => Keypair.generate().publicKey),
      rejected: [],
      cancelled: [],
    });
    const [pda] = multisig.getProposalPda({
      multisigPda: this.multisigPda,
      transactionIndex: BigInt(index),
    });
    this.set(pda, account.serialize()[0]);
  }

  setVaultTransaction(
    index: number,
    vaultIndex: number,
    message: TransactionMessage,
    lookupTables: AddressLookupTableAccount[] = [],
  ): void {
    const account = accounts.VaultTransaction.fromArgs({
      multisig: this.multisigPda,
      creator: this.creator,
      index,
      bump: 255,
      vaultIndex,
      vaultBump: 255,
      ephemeralSignerBumps: new Uint8Array(),
      message: this.compile(vaultIndex, message, lookupTables),
    });
    this.set(this.transactionPda(index), account.serialize()[0]);
  }

  /** A batch at `index` with one stored transaction per message (`null` = leave that one missing). */
  setBatch(index: number, vaultIndex: number, messages: (TransactionMessage | null)[]): void {
    const batch = accounts.Batch.fromArgs({
      multisig: this.multisigPda,
      creator: this.creator,
      index,
      bump: 255,
      vaultIndex,
      vaultBump: 255,
      size: messages.length,
      executedTransactionIndex: 0,
    });
    this.set(this.transactionPda(index), batch.serialize()[0]);
    messages.forEach((message, i) => {
      if (!message) return;
      const tx = accounts.VaultBatchTransaction.fromArgs({
        bump: 255,
        ephemeralSignerBumps: new Uint8Array(),
        message: this.compile(vaultIndex, message, []),
      });
      const [pda] = multisig.getBatchTransactionPda({
        multisigPda: this.multisigPda,
        batchIndex: BigInt(index),
        transactionIndex: i + 1,
      });
      this.set(pda, tx.serialize()[0]);
    });
  }

  private compile(
    vaultIndex: number,
    message: TransactionMessage,
    lookupTables: AddressLookupTableAccount[],
  ): multisig.generated.VaultTransactionMessage {
    const bytes = utils.transactionMessageToMultisigTransactionMessageBytes({
      message,
      addressLookupTableAccounts: lookupTables,
      vaultPda: this.vault(vaultIndex),
    });
    const [compiled] = types.transactionMessageBeet.deserialize(Buffer.from(bytes));
    return {
      ...compiled,
      instructions: compiled.instructions.map((ix) => ({
        programIdIndex: ix.programIdIndex,
        accountIndexes: Uint8Array.from(ix.accountIndexes),
        data: Uint8Array.from(ix.data),
      })),
      addressTableLookups: compiled.addressTableLookups.map((l) => ({
        accountKey: l.accountKey,
        writableIndexes: Uint8Array.from(l.writableIndexes),
        readonlyIndexes: Uint8Array.from(l.readonlyIndexes),
      })),
    };
  }

  setConfigTransaction(index: number, actions: ConfigAction[]): void {
    const account = accounts.ConfigTransaction.fromArgs({
      multisig: this.multisigPda,
      creator: this.creator,
      index,
      bump: 255,
      actions,
    });
    this.set(this.transactionPda(index), account.serialize()[0]);
  }

  proposalPda(index: number): PublicKey {
    return multisig.getProposalPda({
      multisigPda: this.multisigPda,
      transactionIndex: BigInt(index),
    })[0];
  }

  transactionPda(index: number): PublicKey {
    return multisig.getTransactionPda({ multisigPda: this.multisigPda, index: BigInt(index) })[0];
  }

  /** Stores a lookup table on chain and returns it for compiling messages. */
  setLookupTable(addresses: PublicKey[]): AddressLookupTableAccount {
    const key = Keypair.generate().publicKey;
    const data = Buffer.alloc(LOOKUP_TABLE_META_SIZE + 32 * addresses.length);
    data.writeUInt32LE(1, 0); // LookupTable type
    data.writeBigUInt64LE(2n ** 64n - 1n, 4); // not deactivated
    addresses.forEach((a, i) => a.toBuffer().copy(data, LOOKUP_TABLE_META_SIZE + 32 * i));
    this.set(key, data, AddressLookupTableProgram.programId);
    return new AddressLookupTableAccount({
      key,
      state: AddressLookupTableAccount.deserialize(data),
    });
  }

  setTokenAccount(
    key: PublicKey,
    account: {
      mint: PublicKey;
      owner: PublicKey;
      amount?: bigint;
      delegate?: PublicKey;
      closeAuthority?: PublicKey;
    },
    programId: PublicKey = TOKEN_PROGRAM_ID,
  ): void {
    const data = Buffer.alloc(ACCOUNT_SIZE);
    AccountLayout.encode(
      {
        mint: account.mint,
        owner: account.owner,
        amount: account.amount ?? 0n,
        delegateOption: account.delegate ? 1 : 0,
        delegate: account.delegate ?? PublicKey.default,
        state: 1,
        isNativeOption: 0,
        isNative: 0n,
        delegatedAmount: account.delegate ? 1n : 0n,
        closeAuthorityOption: account.closeAuthority ? 1 : 0,
        closeAuthority: account.closeAuthority ?? PublicKey.default,
      },
      data,
    );
    this.set(key, data, programId);
  }
}
