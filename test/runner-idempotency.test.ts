import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { buildVaultTransfer } from "../src/squads/transfer.ts";
import { readOpenTransferKeys, transferKey, transferMemo } from "../src/runner/idempotency.ts";
import { FakeChain } from "./helpers/squads-chain.ts";

const mint = Keypair.generate().publicKey;

function transferMessage(
  chain: FakeChain,
  from: number,
  to: number,
  destinationOwner = chain.vault(to),
) {
  return buildVaultTransfer({
    vault: chain.vault(from),
    mint,
    decimals: 6,
    destinationOwner,
    amount: 1_000_000n,
    allowedDestinations: [destinationOwner],
  });
}

describe("transfer keys", () => {
  it("names mint and direction; the memo adds the breach", () => {
    const t = { mint: "M", fromVault: 1, toVault: 0, breach: "operating_runway" as const };
    expect(transferKey(t)).toBe("M:1->0");
    expect(transferMemo(t)).toBe("treasury-agent operating_runway M:1->0");
  });
});

describe("readOpenTransferKeys", () => {
  it("finds the key of a pending vault transfer between listed vaults", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 3 });
    chain.setProposal(3, "Active");
    chain.setVaultTransaction(3, 1, transferMessage(chain, 1, 0));
    const open = await readOpenTransferKeys(chain.read, chain.multisigPda, [0, 1]);
    expect([...open]).toEqual([
      [transferKey({ mint: mint.toBase58(), fromVault: 1, toVault: 0 }), 3n],
    ]);
  });

  it("counts Approved proposals as open, ignores executed or rejected ones", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 3 });
    chain.setProposal(1, "Executed");
    chain.setVaultTransaction(1, 0, transferMessage(chain, 0, 1));
    chain.setProposal(2, "Rejected");
    chain.setVaultTransaction(2, 1, transferMessage(chain, 1, 0));
    chain.setProposal(3, "Approved", 2);
    chain.setVaultTransaction(3, 0, transferMessage(chain, 0, 1));
    const open = await readOpenTransferKeys(chain.read, chain.multisigPda, [0, 1]);
    expect([...open.entries()]).toEqual([[`${mint.toBase58()}:0->1`, 3n]]);
  });

  it("ignores transfers to anything but a listed vault", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 1 });
    chain.setProposal(1, "Active");
    chain.setVaultTransaction(1, 0, transferMessage(chain, 0, 1, Keypair.generate().publicKey));
    expect((await readOpenTransferKeys(chain.read, chain.multisigPda, [0, 1])).size).toBe(0);
  });
});
