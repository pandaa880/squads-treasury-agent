import { describe, expect, it } from "vitest";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  decodeTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { Keypair } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { buildOutsideTransfer, mostOf, suspiciousConfigActions } from "../src/demo/suspicious.ts";
import { assertMessageFromVault } from "../src/squads/propose.ts";

const multisigPda = Keypair.generate().publicKey;
const [vault0] = multisig.getVaultPda({ multisigPda, index: 0 });
const mint = Keypair.generate().publicKey;
const outsider = Keypair.generate().publicKey;
const { Permission, Permissions } = multisig.types;

describe("buildOutsideTransfer", () => {
  it("creates the outsider's token account, then transfers from vault 0", () => {
    const message = buildOutsideTransfer({
      vault: vault0,
      mint,
      decimals: 6,
      outsideOwner: outsider,
      amount: 42n,
    });
    expect(() => assertMessageFromVault(multisigPda, 0, message)).not.toThrow();
    const [create, transfer] = message.instructions;
    const destination = getAssociatedTokenAddressSync(mint, outsider, true);
    expect(create!.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
    expect(create!.keys[1]!.pubkey.equals(destination)).toBe(true);
    const decoded = decodeTransferCheckedInstruction(transfer!);
    expect(decoded.programId.equals(TOKEN_PROGRAM_ID)).toBe(true);
    expect(decoded.data.amount).toBe(42n);
    expect(decoded.keys.destination.pubkey.equals(destination)).toBe(true);
    expect(decoded.keys.owner.pubkey.equals(vault0)).toBe(true);
  });

  it("supports Token-2022", () => {
    const message = buildOutsideTransfer({
      vault: vault0,
      mint,
      decimals: 6,
      outsideOwner: outsider,
      amount: 1n,
      tokenProgramId: TOKEN_2022_PROGRAM_ID,
    });
    const decoded = decodeTransferCheckedInstruction(
      message.instructions[1]!,
      TOKEN_2022_PROGRAM_ID,
    );
    expect(
      decoded.keys.destination.pubkey.equals(
        getAssociatedTokenAddressSync(mint, outsider, true, TOKEN_2022_PROGRAM_ID),
      ),
    ).toBe(true);
  });

  it("rejects a non-positive amount", () => {
    expect(() =>
      buildOutsideTransfer({
        vault: vault0,
        mint,
        decimals: 6,
        outsideOwner: outsider,
        amount: 0n,
      }),
    ).toThrow(/positive/);
  });
});

describe("suspiciousConfigActions", () => {
  it("adds the outsider with every permission and lowers the threshold by one", () => {
    const [add, change] = suspiciousConfigActions({ newMember: outsider, currentThreshold: 2 });
    const { newMember } = add as Extract<typeof add, { newMember: unknown }>;
    expect(add).toMatchObject({ __kind: "AddMember" });
    expect(newMember.key.equals(outsider)).toBe(true);
    expect(Permissions.has(newMember.permissions, Permission.Execute)).toBe(true);
    expect(change).toEqual({ __kind: "ChangeThreshold", newThreshold: 1 });
  });

  it("never lowers the threshold below 1", () => {
    expect(suspiciousConfigActions({ newMember: outsider, currentThreshold: 1 })[1]).toEqual({
      __kind: "ChangeThreshold",
      newThreshold: 1,
    });
  });
});

describe("mostOf", () => {
  it("takes 90%, rounded down", () => {
    expect(mostOf(1_000n)).toBe(900n);
    expect(mostOf(9n)).toBe(8n);
  });
});
