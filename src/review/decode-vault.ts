/**
 * Decodes a vault transaction's inner instructions into the actions the rules check. Pure. Works on
 * raw instruction bytes and account indexes, so an account behind an unreadable lookup table stays
 * `null` instead of failing the whole decode. Anything not decoded here is reported, never skipped.
 */
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  TokenInstruction,
} from "@solana/spl-token";
import { ComputeBudgetProgram, PublicKey, SystemProgram } from "@solana/web3.js";
import type * as multisig from "@sqds/multisig";

type CompiledInstruction = multisig.generated.MultisigCompiledInstruction;
type Key = PublicKey | null;

const MEMO_PROGRAM_IDS = [
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  "Memo1UhkJRfHyvLMcVucJwxXeuD728EqME5xvNSkYRT",
];
const TRANSFER_FEE_EXTENSION = 26;
const TRANSFER_CHECKED_WITH_FEE = 1;
const CONFIDENTIAL_TRANSFER_EXTENSION = 27;
const SYSTEM = {
  createAccount: 0,
  assign: 1,
  transfer: 2,
  createAccountWithSeed: 3,
  withdrawNonce: 5,
  assignWithSeed: 10,
  transferWithSeed: 11,
} as const;
const ATA_CREATE = 0;
const ATA_CREATE_IDEMPOTENT = 1;

export type TokenProgramName = "token" | "token-2022";

export type VaultAction =
  | {
      kind: "token_transfer";
      program: TokenProgramName;
      source: Key;
      destination: Key;
      authority: Key;
      /** Known for checked transfers; for `transfer` it comes from the destination account. */
      mint: Key;
      amount: bigint;
      decimals: number | null;
      /** Accounts after the instruction's own (Token-2022 transfer-hook accounts). */
      extraAccounts: Key[];
    }
  | {
      kind: "sol_transfer";
      via: string;
      from: Key;
      to: Key;
      lamports: bigint;
      /** createAccount(WithSeed) only: the program that will own `to` (null = unreadable). */
      newOwner?: PublicKey | null;
    }
  | { kind: "account_assign"; account: Key; newOwner: PublicKey | null }
  | {
      kind: "token_set_authority";
      program: TokenProgramName;
      account: Key;
      authority: Key;
      authorityType: number | null;
      newAuthority: PublicKey | null;
    }
  | {
      kind: "token_approve";
      program: TokenProgramName;
      account: Key;
      delegate: Key;
      authority: Key;
      amount: bigint;
    }
  | {
      kind: "token_close";
      program: TokenProgramName;
      account: Key;
      destination: Key;
      authority: Key;
    }
  | { kind: "token_burn"; program: TokenProgramName; account: Key; authority: Key; amount: bigint }
  | {
      kind: "token_mint";
      program: TokenProgramName;
      mint: Key;
      destination: Key;
      authority: Key;
      amount: bigint;
    }
  | { kind: "confidential_transfer"; programId: PublicKey; accounts: Key[] }
  | { kind: "create_ata"; payer: Key; ata: Key; owner: Key; mint: Key; tokenProgram: Key }
  /** Compute budget and memo: no effect on funds. */
  | { kind: "harmless"; programId: PublicKey }
  /** A known program, but an instruction the review does not decode. */
  | { kind: "other_instruction"; programId: PublicKey; tag: number | null; accounts: Key[] }
  | { kind: "unknown_program"; programId: PublicKey; accounts: Key[] }
  | { kind: "unresolved_program"; accounts: Key[] };

type Accounts = { at: (n: number) => Key; all: Key[] };

export function decodeVaultInstructions(
  instructions: CompiledInstruction[],
  keys: Key[],
): VaultAction[] {
  return instructions.map((ix) => {
    const all = [...ix.accountIndexes].map((index) => keys[index] ?? null);
    const accounts: Accounts = { at: (n) => all[n] ?? null, all };
    const programId = keys[ix.programIdIndex] ?? null;
    if (programId === null) return { kind: "unresolved_program", accounts: all };
    return decodeOne(programId, Buffer.from(ix.data), accounts);
  });
}

function decodeOne(programId: PublicKey, data: Buffer, accounts: Accounts): VaultAction {
  if (programId.equals(TOKEN_PROGRAM_ID)) return decodeToken("token", programId, data, accounts);
  if (programId.equals(TOKEN_2022_PROGRAM_ID)) {
    return decodeToken("token-2022", programId, data, accounts);
  }
  if (programId.equals(SystemProgram.programId)) return decodeSystem(programId, data, accounts);
  if (programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) return decodeAta(programId, data, accounts);
  if (programId.equals(ComputeBudgetProgram.programId)) return { kind: "harmless", programId };
  if (MEMO_PROGRAM_IDS.includes(programId.toBase58())) return { kind: "harmless", programId };
  return { kind: "unknown_program", programId, accounts: accounts.all };
}

function decodeToken(
  program: TokenProgramName,
  programId: PublicKey,
  data: Buffer,
  { at, all }: Accounts,
): VaultAction {
  const tag = data.length > 0 ? data[0]! : null;
  const other: VaultAction = { kind: "other_instruction", programId, tag, accounts: all };
  const amount = () => data.readBigUInt64LE(1);
  switch (tag) {
    case TokenInstruction.Transfer:
      if (data.length < 9) return other;
      return {
        kind: "token_transfer",
        program,
        source: at(0),
        destination: at(1),
        authority: at(2),
        mint: null,
        amount: amount(),
        decimals: null,
        extraAccounts: all.slice(3),
      };
    case TokenInstruction.TransferChecked:
      if (data.length < 10) return other;
      return checkedTransfer(program, at, all, amount(), data[9]!);
    case TRANSFER_FEE_EXTENSION:
      if (data[1] !== TRANSFER_CHECKED_WITH_FEE || data.length < 11) return other;
      return checkedTransfer(program, at, all, data.readBigUInt64LE(2), data[10]!);
    case CONFIDENTIAL_TRANSFER_EXTENSION:
      return { kind: "confidential_transfer", programId, accounts: all };
    case TokenInstruction.Approve:
    case TokenInstruction.ApproveChecked: {
      if (data.length < 9) return other;
      const checked = tag === TokenInstruction.ApproveChecked;
      return {
        kind: "token_approve",
        program,
        account: at(0),
        delegate: at(checked ? 2 : 1),
        authority: at(checked ? 3 : 2),
        amount: amount(),
      };
    }
    case TokenInstruction.SetAuthority:
      return {
        kind: "token_set_authority",
        program,
        account: at(0),
        authority: at(1),
        authorityType: data.length >= 2 ? data[1]! : null,
        newAuthority:
          data.length >= 35 && data[2] === 1 ? new PublicKey(data.subarray(3, 35)) : null,
      };
    case TokenInstruction.CloseAccount:
      return { kind: "token_close", program, account: at(0), destination: at(1), authority: at(2) };
    case TokenInstruction.Burn:
    case TokenInstruction.BurnChecked:
      if (data.length < 9) return other;
      return { kind: "token_burn", program, account: at(0), authority: at(2), amount: amount() };
    case TokenInstruction.MintTo:
    case TokenInstruction.MintToChecked:
      if (data.length < 9) return other;
      return {
        kind: "token_mint",
        program,
        mint: at(0),
        destination: at(1),
        authority: at(2),
        amount: amount(),
      };
    default:
      return other;
  }
}

function checkedTransfer(
  program: TokenProgramName,
  at: (n: number) => Key,
  all: Key[],
  amount: bigint,
  decimals: number,
): VaultAction {
  return {
    kind: "token_transfer",
    program,
    source: at(0),
    mint: at(1),
    destination: at(2),
    authority: at(3),
    amount,
    decimals,
    extraAccounts: all.slice(4),
  };
}

function decodeSystem(programId: PublicKey, data: Buffer, { at, all }: Accounts): VaultAction {
  const tag = data.length >= 4 ? data.readUInt32LE(0) : null;
  const other: VaultAction = { kind: "other_instruction", programId, tag, accounts: all };
  const sol = (via: string, from: Key, to: Key, lamportsAt: number): VaultAction =>
    data.length >= lamportsAt + 8
      ? { kind: "sol_transfer", via, from, to, lamports: data.readBigUInt64LE(lamportsAt) }
      : other;
  // createAccount assigns the new account to `owner` (after lamports u64 and space u64).
  const created = (via: string, from: Key, to: Key, lamportsAt: number): VaultAction => {
    const action = sol(via, from, to, lamportsAt);
    if (action.kind !== "sol_transfer") return action;
    const ownerAt = lamportsAt + 16;
    const newOwner =
      data.length >= ownerAt + 32 ? new PublicKey(data.subarray(ownerAt, ownerAt + 32)) : null;
    return { ...action, newOwner };
  };
  switch (tag) {
    case SYSTEM.transfer:
      return sol("transfer", at(0), at(1), 4);
    case SYSTEM.createAccount:
      return created("createAccount", at(0), at(1), 4);
    case SYSTEM.withdrawNonce:
      return sol("withdrawNonceAccount", at(0), at(1), 4);
    case SYSTEM.transferWithSeed:
      return sol("transferWithSeed", at(0), at(2), 4);
    case SYSTEM.createAccountWithSeed: {
      // tag u32, base pubkey, seed (u64 length + bytes), lamports u64, ...
      const seedLength = data.length >= 44 ? Number(data.readBigUInt64LE(36)) : Infinity;
      return created("createAccountWithSeed", at(0), at(1), 44 + seedLength);
    }
    case SYSTEM.assign:
      return {
        kind: "account_assign",
        account: at(0),
        newOwner: data.length >= 36 ? new PublicKey(data.subarray(4, 36)) : null,
      };
    case SYSTEM.assignWithSeed:
      return { kind: "account_assign", account: at(0), newOwner: null };
    default:
      return other;
  }
}

function decodeAta(programId: PublicKey, data: Buffer, { at, all }: Accounts): VaultAction {
  const tag = data.length === 0 ? ATA_CREATE : data[0]!;
  if (tag === ATA_CREATE || tag === ATA_CREATE_IDEMPOTENT) {
    return {
      kind: "create_ata",
      payer: at(0),
      ata: at(1),
      owner: at(2),
      mint: at(3),
      tokenProgram: at(5),
    };
  }
  return { kind: "other_instruction", programId, tag, accounts: all };
}
