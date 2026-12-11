import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { assertMessageFromVault } from "../src/squads/propose.ts";
import { buildVaultTransfer } from "../src/squads/transfer.ts";

const multisigPda = Keypair.generate().publicKey;
const [vault0] = multisig.getVaultPda({ multisigPda, index: 0 });
const [vault1] = multisig.getVaultPda({ multisigPda, index: 1 });

const message = buildVaultTransfer({
  vault: vault0,
  mint: Keypair.generate().publicKey,
  decimals: 6,
  destinationOwner: vault1,
  amount: 1n,
  allowedDestinations: [vault1],
  recentBlockhash: PublicKey.default.toBase58(),
});

describe("assertMessageFromVault", () => {
  it("accepts a message from the proposal's vault", () => {
    expect(() => assertMessageFromVault(multisigPda, 0, message)).not.toThrow();
  });

  it("rejects a vault index that does not match the message", () => {
    expect(() => assertMessageFromVault(multisigPda, 1, message)).toThrow(/vault 1/);
  });

  it("rejects a message from another multisig's vault", () => {
    expect(() => assertMessageFromVault(Keypair.generate().publicKey, 0, message)).toThrow();
  });
});
