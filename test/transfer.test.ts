import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  decodeTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import * as multisig from "@sqds/multisig";
import { buildVaultTransfer } from "../src/squads/transfer.ts";

const vault0 = Keypair.generate().publicKey;
const vault1 = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;
const blockhash = Keypair.generate().publicKey.toBase58();

function input(overrides: Partial<Parameters<typeof buildVaultTransfer>[0]> = {}) {
  return {
    vault: vault0,
    mint,
    decimals: 6,
    destinationOwner: vault1,
    amount: 1_000_000_000n,
    allowedDestinations: [vault1],
    recentBlockhash: blockhash,
    ...overrides,
  };
}

describe("buildVaultTransfer", () => {
  it("builds one transferChecked from vault 0 ATA to vault 1 ATA", () => {
    const message = buildVaultTransfer(input());

    expect(message.payerKey.equals(vault0)).toBe(true);
    expect(message.instructions).toHaveLength(1);

    const ix = message.instructions[0]!;
    expect(ix.programId.equals(TOKEN_PROGRAM_ID)).toBe(true);
    const decoded = decodeTransferCheckedInstruction(ix);
    expect(decoded.data.amount).toBe(1_000_000_000n);
    expect(decoded.data.decimals).toBe(6);
    expect(decoded.keys.mint.pubkey.equals(mint)).toBe(true);
    expect(decoded.keys.owner.pubkey.equals(vault0)).toBe(true);
    expect(
      decoded.keys.source.pubkey.equals(getAssociatedTokenAddressSync(mint, vault0, true)),
    ).toBe(true);
    expect(
      decoded.keys.destination.pubkey.equals(getAssociatedTokenAddressSync(mint, vault1, true)),
    ).toBe(true);
  });

  it("rejects a destination that is not allowlisted", () => {
    const stranger = Keypair.generate().publicKey;
    expect(() => buildVaultTransfer(input({ destinationOwner: stranger }))).toThrow(/allowlist/);
  });

  it("rejects an empty allowlist", () => {
    expect(() => buildVaultTransfer(input({ allowedDestinations: [] }))).toThrow(/allowlist/);
  });

  it("rejects sending to the source vault itself", () => {
    expect(() =>
      buildVaultTransfer(input({ destinationOwner: vault0, allowedDestinations: [vault0] })),
    ).toThrow(/source/);
  });

  it.each([0n, -1n])("rejects non-positive amount %s", (amount) => {
    expect(() => buildVaultTransfer(input({ amount }))).toThrow(/positive/);
  });

  it("rejects amounts above u64", () => {
    expect(() => buildVaultTransfer(input({ amount: 2n ** 64n }))).toThrow(/u64/);
  });

  it("rejects invalid decimals", () => {
    expect(() => buildVaultTransfer(input({ decimals: 256 }))).toThrow(/decimals/);
    expect(() => buildVaultTransfer(input({ decimals: 1.5 }))).toThrow(/decimals/);
  });

  it("works with real off-curve vault PDAs", () => {
    const multisigPda = Keypair.generate().publicKey;
    const [pda0] = multisig.getVaultPda({ multisigPda, index: 0 });
    const [pda1] = multisig.getVaultPda({ multisigPda, index: 1 });
    expect(PublicKey.isOnCurve(pda0.toBytes())).toBe(false);
    const msg = buildVaultTransfer(
      input({ vault: pda0, destinationOwner: pda1, allowedDestinations: [pda1] }),
    );
    const decoded = decodeTransferCheckedInstruction(msg.instructions[0]!);
    expect(decoded.keys.owner.pubkey.equals(pda0)).toBe(true);
    expect(decoded.keys.owner.isSigner).toBe(true);
  });

  it("accepts boundary amounts 1 and u64 max", () => {
    expect(() => buildVaultTransfer(input({ amount: 1n }))).not.toThrow();
    expect(() => buildVaultTransfer(input({ amount: 2n ** 64n - 1n }))).not.toThrow();
  });

  it("compares keys by value, not reference", () => {
    const sameVault1 = new PublicKey(vault1.toBase58());
    expect(() => buildVaultTransfer(input({ allowedDestinations: [sameVault1] }))).not.toThrow();
  });
});
