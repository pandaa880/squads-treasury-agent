import { describe, expect, it } from "vitest";
import {
  createApproveInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { Keypair, PublicKey, TransactionInstruction, TransactionMessage } from "@solana/web3.js";
import {
  COVER_TOLERANCE_BPS,
  coverThreshold,
  coverage,
  readOpenProposals,
  transferKey,
  transferMemo,
} from "../src/runner/idempotency.ts";
import { FakeChain } from "./helpers/squads-chain.ts";

const mint = Keypair.generate().publicKey;
const AMOUNT = 1_000_000n;

function transferIx(
  chain: FakeChain,
  from: number,
  toOwner: PublicKey,
  amount = AMOUNT,
  sourceOwner = chain.vault(from),
) {
  return createTransferCheckedInstruction(
    getAssociatedTokenAddressSync(mint, sourceOwner, true),
    mint,
    getAssociatedTokenAddressSync(mint, toOwner, true),
    chain.vault(from),
    amount,
    6,
  );
}

function message(chain: FakeChain, from: number, ...instructions: TransactionInstruction[]) {
  return new TransactionMessage({
    payerKey: chain.vault(from),
    recentBlockhash: PublicKey.default.toBase58(),
    instructions,
  });
}

const key = (from: number, to: number) =>
  transferKey({ mint: mint.toBase58(), fromVault: from, toVault: to });
const plan = (from: number, to: number, amount = AMOUNT) => ({
  mint: mint.toBase58(),
  fromVault: from,
  toVault: to,
  amount,
});

describe("transfer keys", () => {
  it("names mint and direction; the memo adds the breach", () => {
    const t = { mint: "M", fromVault: 1, toVault: 0, breach: "operating_runway" as const };
    expect(transferKey(t)).toBe("M:1->0");
    expect(transferMemo(t)).toBe("treasury-agent operating_runway M:1->0");
  });
});

describe("coverage tolerance (default 5%)", () => {
  const t = { mint: "M", fromVault: 0, toVault: 1, amount: 1_000_000n };
  const open = (amount: bigint) => [
    { index: 1n, clean: true, amounts: new Map([[transferKey(t), amount]]) },
  ];

  it("rounds the threshold up", () => {
    expect(coverThreshold(1_000_000n, COVER_TOLERANCE_BPS)).toBe(950_000n);
    expect(coverThreshold(101n, 500n)).toBe(96n); // 95.95 → 96
  });

  it("96% covers; below that only the shortfall is left to propose", () => {
    const counted = { counted: [1n], ignored: [] };
    expect(coverage(t, open(960_000n))).toEqual({
      covered: 1n,
      coveredAmount: 960_000n,
      ...counted,
      shortfall: 0n,
    });
    expect(coverage(t, open(940_000n))).toEqual({
      covered: null,
      coveredAmount: 0n,
      ...counted,
      shortfall: 60_000n,
    });
    expect(coverage(t, open(1n))).toEqual({
      covered: null,
      coveredAmount: 0n,
      ...counted,
      shortfall: 999_999n,
    });
  });

  it("adds up several open proposals, so a price move between runs never doubles the move", () => {
    const both = [...open(600_000n), { ...open(380_000n)[0]!, index: 2n }];
    expect(coverage(t, both)).toMatchObject({
      covered: 1n,
      coveredAmount: 600_000n,
      counted: [1n, 2n],
      shortfall: 0n,
    });
  });
});

describe("readOpenProposals + coverage", () => {
  it("a clean vault-to-vault transfer of the full amount covers the plan", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 1 });
    chain.setProposal(1, "Active");
    const create = createAssociatedTokenAccountIdempotentInstruction(
      chain.vault(1),
      getAssociatedTokenAddressSync(mint, chain.vault(0), true),
      chain.vault(0),
      mint,
    );
    chain.setVaultTransaction(
      1,
      1,
      message(chain, 1, create, transferIx(chain, 1, chain.vault(0))),
    );
    const open = await readOpenProposals(chain.read, chain.multisigPda, [0, 1]);
    expect(open).toEqual([{ index: 1n, clean: true, amounts: new Map([[key(1, 0), AMOUNT]]) }]);
    expect(coverage(plan(1, 0), open)).toMatchObject({ covered: 1n, shortfall: 0n });
  });

  it("a smaller (decoy) proposal only lowers what is left to propose", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 1 });
    chain.setProposal(1, "Active");
    chain.setVaultTransaction(1, 0, message(chain, 0, transferIx(chain, 0, chain.vault(1), 1n)));
    const open = await readOpenProposals(chain.read, chain.multisigPda, [0, 1]);
    expect(coverage(plan(0, 1), open)).toMatchObject({ covered: null, shortfall: AMOUNT - 1n });
  });

  it("sums several transfers of the same key in one clean proposal", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 1 });
    chain.setProposal(1, "Active");
    const half = AMOUNT / 2n;
    chain.setVaultTransaction(
      1,
      0,
      message(
        chain,
        0,
        transferIx(chain, 0, chain.vault(1), half),
        transferIx(chain, 0, chain.vault(1), half),
      ),
    );
    const open = await readOpenProposals(chain.read, chain.multisigPda, [0, 1]);
    expect(coverage(plan(0, 1), open).covered).toBe(1n);
  });

  it("a proposal that moves two tokens is unclean", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 1 });
    chain.setProposal(1, "Active");
    const other = Keypair.generate().publicKey;
    const otherIx = createTransferCheckedInstruction(
      getAssociatedTokenAddressSync(other, chain.vault(0), true),
      other,
      getAssociatedTokenAddressSync(other, chain.vault(1), true),
      chain.vault(0),
      5n,
      6,
    );
    chain.setVaultTransaction(
      1,
      0,
      message(chain, 0, transferIx(chain, 0, chain.vault(1)), otherIx),
    );
    const open = await readOpenProposals(chain.read, chain.multisigPda, [0, 1]);
    expect(open[0]!.clean).toBe(false);
  });

  it("a transfer bundled with anything else is unclean and ignored", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 1 });
    chain.setProposal(1, "Active");
    const approve = createApproveInstruction(
      getAssociatedTokenAddressSync(mint, chain.vault(0), true),
      Keypair.generate().publicKey,
      chain.vault(0),
      10n ** 12n,
    );
    chain.setVaultTransaction(
      1,
      0,
      message(chain, 0, transferIx(chain, 0, chain.vault(1)), approve),
    );
    const open = await readOpenProposals(chain.read, chain.multisigPda, [0, 1]);
    expect(open[0]!.clean).toBe(false);
    expect(coverage(plan(0, 1), open)).toEqual({
      covered: null,
      coveredAmount: 0n,
      counted: [],
      ignored: [1n],
      shortfall: AMOUNT,
    });
  });

  it("only counts transfers out of the proposal's own vault token account", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 1 });
    chain.setProposal(1, "Active");
    const foreign = transferIx(chain, 0, chain.vault(1), AMOUNT, Keypair.generate().publicKey);
    chain.setVaultTransaction(1, 0, message(chain, 0, foreign));
    expect(await readOpenProposals(chain.read, chain.multisigPda, [0, 1])).toEqual([]);
  });

  it("counts Approved proposals as open, ignores executed or rejected ones", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 3 });
    chain.setProposal(1, "Executed");
    chain.setVaultTransaction(1, 0, message(chain, 0, transferIx(chain, 0, chain.vault(1))));
    chain.setProposal(2, "Rejected");
    chain.setVaultTransaction(2, 0, message(chain, 0, transferIx(chain, 0, chain.vault(1))));
    chain.setProposal(3, "Approved", 2);
    chain.setVaultTransaction(3, 0, message(chain, 0, transferIx(chain, 0, chain.vault(1))));
    const open = await readOpenProposals(chain.read, chain.multisigPda, [0, 1]);
    expect(open.map((p) => p.index)).toEqual([3n]);
  });

  it("ignores transfers to anything but a listed vault", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 1 });
    chain.setProposal(1, "Active");
    chain.setVaultTransaction(
      1,
      0,
      message(chain, 0, transferIx(chain, 0, Keypair.generate().publicKey)),
    );
    expect(await readOpenProposals(chain.read, chain.multisigPda, [0, 1])).toEqual([]);
  });
});
