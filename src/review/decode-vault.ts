/**
 * Decodes a vault transaction's inner instructions into the actions the rules check. Pure. Works on
 * raw instruction bytes and account indexes, so an account behind an unreadable lookup table stays
 * `null` instead of failing the whole decode.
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
const SYSTEM_TRANSFER = 2;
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
      /** Known for `transferChecked`; for `transfer` it comes from the destination account. */
      mint: Key;
      amount: bigint;
      decimals: number | null;
    }
  | { kind: "sol_transfer"; from: Key; to: Key; lamports: bigint }
  | { kind: "token_set_authority"; program: TokenProgramName; account: Key; authority: Key }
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
  | { kind: "create_ata"; ata: Key; owner: Key; mint: Key }
  /** Compute budget and memo: no effect on funds. */
  | { kind: "harmless"; programId: PublicKey }
  /** A known program, but an instruction the review does not decode. */
  | { kind: "other_instruction"; programId: PublicKey; tag: number | null }
  | { kind: "unknown_program"; programId: PublicKey }
  | { kind: "unresolved_program" };

export function decodeVaultInstructions(
  instructions: CompiledInstruction[],
  keys: Key[],
): VaultAction[] {
  return instructions.map((ix) => {
    const programId = keys[ix.programIdIndex] ?? null;
    if (programId === null) return { kind: "unresolved_program" };
    const account = (n: number): Key => {
      const index = ix.accountIndexes[n];
      return index === undefined ? null : (keys[index] ?? null);
    };
    return decodeOne(programId, Buffer.from(ix.data), account);
  });
}

function decodeOne(programId: PublicKey, data: Buffer, account: (n: number) => Key): VaultAction {
  if (programId.equals(TOKEN_PROGRAM_ID)) return decodeToken("token", programId, data, account);
  if (programId.equals(TOKEN_2022_PROGRAM_ID)) {
    return decodeToken("token-2022", programId, data, account);
  }
  if (programId.equals(SystemProgram.programId)) return decodeSystem(programId, data, account);
  if (programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) return decodeAta(programId, data, account);
  if (programId.equals(ComputeBudgetProgram.programId)) return { kind: "harmless", programId };
  if (MEMO_PROGRAM_IDS.includes(programId.toBase58())) return { kind: "harmless", programId };
  return { kind: "unknown_program", programId };
}

function decodeToken(
  program: TokenProgramName,
  programId: PublicKey,
  data: Buffer,
  account: (n: number) => Key,
): VaultAction {
  const tag = data.length > 0 ? data[0]! : null;
  const other: VaultAction = { kind: "other_instruction", programId, tag };
  switch (tag) {
    case TokenInstruction.Transfer:
      if (data.length < 9) return other;
      return {
        kind: "token_transfer",
        program,
        source: account(0),
        destination: account(1),
        authority: account(2),
        mint: null,
        amount: data.readBigUInt64LE(1),
        decimals: null,
      };
    case TokenInstruction.TransferChecked:
      if (data.length < 10) return other;
      return {
        kind: "token_transfer",
        program,
        source: account(0),
        mint: account(1),
        destination: account(2),
        authority: account(3),
        amount: data.readBigUInt64LE(1),
        decimals: data[9]!,
      };
    case TokenInstruction.Approve:
    case TokenInstruction.ApproveChecked: {
      if (data.length < 9) return other;
      const checked = tag === TokenInstruction.ApproveChecked;
      return {
        kind: "token_approve",
        program,
        account: account(0),
        delegate: account(checked ? 2 : 1),
        authority: account(checked ? 3 : 2),
        amount: data.readBigUInt64LE(1),
      };
    }
    case TokenInstruction.SetAuthority:
      return { kind: "token_set_authority", program, account: account(0), authority: account(1) };
    case TokenInstruction.CloseAccount:
      return {
        kind: "token_close",
        program,
        account: account(0),
        destination: account(1),
        authority: account(2),
      };
    default:
      return other;
  }
}

function decodeSystem(
  programId: PublicKey,
  data: Buffer,
  account: (n: number) => Key,
): VaultAction {
  if (data.length >= 12 && data.readUInt32LE(0) === SYSTEM_TRANSFER) {
    return {
      kind: "sol_transfer",
      from: account(0),
      to: account(1),
      lamports: data.readBigUInt64LE(4),
    };
  }
  return {
    kind: "other_instruction",
    programId,
    tag: data.length >= 4 ? data.readUInt32LE(0) : null,
  };
}

function decodeAta(programId: PublicKey, data: Buffer, account: (n: number) => Key): VaultAction {
  const tag = data.length === 0 ? ATA_CREATE : data[0]!;
  if (tag === ATA_CREATE || tag === ATA_CREATE_IDEMPOTENT) {
    return { kind: "create_ata", ata: account(1), owner: account(2), mint: account(3) };
  }
  return { kind: "other_instruction", programId, tag };
}
