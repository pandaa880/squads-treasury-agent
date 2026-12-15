import { describe, expect, it } from "vitest";
import { MAX_BATCH_SIZE, MAX_TRANSACTION_INDEX, proposalIndexes } from "../src/review/load.ts";
import {
  AuthorityType,
  createApproveInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
  createBurnInstruction,
  createCloseAccountInstruction,
  createMintToInstruction,
  createSetAuthorityInstruction,
  createSyncNativeInstruction,
  createTransferCheckedInstruction,
  createTransferCheckedWithFeeInstruction,
  createTransferInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
} from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { buildOutsideTransfer } from "../src/demo/suspicious.ts";
import type { Pricing } from "../src/review/pricing.ts";
import { reviewPolicyFrom } from "../src/review/policy.ts";
import { configFindings } from "../src/review/rules-config.ts";
import { reviewPendingProposals } from "../src/review/review.ts";
import type { ProposalReview } from "../src/review/types.ts";
import { buildVaultTransfer } from "../src/squads/transfer.ts";
import { FakeChain } from "./helpers/squads-chain.ts";

const { Permission, Permissions } = multisig.types;
const policy = reviewPolicyFrom({ vaults: { operating: 0, reserve: 1 } });
const mint = Keypair.generate().publicKey;
const DECIMALS = 6;
const WHOLE = 10n ** BigInt(DECIMALS);
const SOL = 1_000_000_000n;
const PRICE_SOURCE = { endpoint: "/onchain/simple/networks/solana/token_price", fetchedAt: "t0" };
const FALLBACK_SOURCE = { endpoint: "/onchain/networks/solana/tokens/mint1", fetchedAt: "t-1" };
const someone = () => Keypair.generate().publicKey;

/** Treasury worth $100,000; the test mint costs $1 and SOL $100. */
function pricing(overrides: Partial<Pricing> = {}): Pricing {
  return {
    totalMicroUsd: 100_000n * 1_000_000n,
    complete: true,
    byMint: new Map([
      [
        mint.toBase58(),
        { symbol: "tUSDC", decimals: DECIMALS, priceUsd: "1", priceSource: PRICE_SOURCE },
      ],
      ["native", { symbol: "SOL", decimals: 9, priceUsd: "100", priceSource: PRICE_SOURCE }],
    ]),
    totalSource: { endpoint: "snapshot:treasury_total", fetchedAt: "t0" },
    ...overrides,
  };
}

/** Multisig + both vaults' token accounts for the test mint, as setup creates them. */
function chainWith(threshold = 2, transactionIndex = 1, timeLock = 0): FakeChain {
  const chain = new FakeChain();
  chain.setMultisig({ threshold, transactionIndex, timeLock });
  for (const index of [0, 1]) {
    chain.setTokenAccount(ata(chain.vault(index)), { mint, owner: chain.vault(index) });
    chain.setTokenAccount(
      ata(chain.vault(index), TOKEN_2022_PROGRAM_ID),
      { mint, owner: chain.vault(index) },
      TOKEN_2022_PROGRAM_ID,
    );
  }
  return chain;
}

const ata = (owner: PublicKey, program = TOKEN_PROGRAM_ID) =>
  getAssociatedTokenAddressSync(mint, owner, true, program);

function vaultMessage(chain: FakeChain, ...instructions: TransactionInstruction[]) {
  return new TransactionMessage({
    payerKey: chain.vault(0),
    recentBlockhash: PublicKey.default.toBase58(),
    instructions,
  });
}

async function review(chain: FakeChain, withPricing: Pricing | null = pricing()) {
  return (
    await reviewPendingProposals({
      read: chain.read,
      multisigPda: chain.multisigPda,
      policy,
      pricing: withPricing,
    })
  ).reviews;
}

/** One Active proposal #1 holding `message`, reviewed. */
async function reviewOne(
  chain: FakeChain,
  message: TransactionMessage,
  options: { approvals?: number; withPricing?: Pricing | null } = {},
): Promise<ProposalReview> {
  chain.setProposal(1, "Active", options.approvals ?? 0);
  chain.setVaultTransaction(1, 0, message);
  const reviews = await review(
    chain,
    options.withPricing === undefined ? pricing() : options.withPricing,
  );
  expect(reviews).toHaveLength(1);
  return reviews[0]!;
}

const kinds = (r: ProposalReview) => r.findings.map((f) => `${f.severity}:${f.kind}`);
const factsOf = (r: ProposalReview, i = 0) =>
  Object.fromEntries(r.findings[i]!.facts.map((f) => [f.label, f.value]));

function ownTransfer(chain: FakeChain, amount = 1_000n * WHOLE) {
  return buildVaultTransfer({
    vault: chain.vault(0),
    mint,
    decimals: DECIMALS,
    destinationOwner: chain.vault(1),
    amount,
    allowedDestinations: [chain.vault(1)],
  });
}

function checkedTo(
  chain: FakeChain,
  destination: PublicKey,
  amount = WHOLE,
  program = TOKEN_PROGRAM_ID,
) {
  return createTransferCheckedInstruction(
    ata(chain.vault(0), program),
    mint,
    destination,
    chain.vault(0),
    amount,
    DECIMALS,
    [],
    program,
  );
}

function confidentialTransfer(pubkey: PublicKey) {
  return new TransactionInstruction({
    programId: TOKEN_2022_PROGRAM_ID,
    keys: [{ pubkey, isSigner: false, isWritable: true }],
    data: Buffer.from([27, 7]),
  });
}

describe("which proposals are read", () => {
  it("reads every index: drops stale Active ones, keeps stale Approved and Executing", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 7, staleTransactionIndex: 3 });
    // Index 3 = staleTransactionIndex: an Active proposal there is stale (the boundary).
    const statuses = [
      "Approved",
      "Executing",
      "Active",
      "Active",
      "Executed",
      "Rejected",
      "Cancelled",
    ] as const;
    statuses.forEach((status, i) => {
      chain.setProposal(i + 1, status);
      chain.setVaultTransaction(i + 1, 0, ownTransfer(chain));
    });
    expect((await review(chain)).map((r) => [r.index, r.status])).toEqual([
      [1n, "Approved"],
      [2n, "Executing"],
      [4n, "Active"],
    ]);
  });

  it("skips an index whose proposal account is missing", async () => {
    const chain = chainWith();
    chain.setVaultTransaction(1, 0, ownTransfer(chain));
    expect(await review(chain)).toEqual([]);
  });

  it("flags a missing transaction account (high, with facts)", async () => {
    const chain = chainWith();
    chain.setProposal(1, "Active");
    const [r] = await review(chain);
    expect(kinds(r!)).toEqual(["high:unsupported_transaction"]);
    expect(factsOf(r!)["transaction account"]).toBe(chain.transactionPda(1).toBase58());
  });

  it("flags an unknown Squads account kind (high)", async () => {
    const chain = chainWith();
    chain.setProposal(1, "Active");
    chain.set(chain.transactionPda(1), Buffer.alloc(64, 7));
    expect(kinds((await review(chain))[0]!)).toEqual(["high:unsupported_transaction"]);
  });

  it("reports a corrupt proposal as unreadable and still reviews the others", async () => {
    const chain = chainWith(2, 2);
    chain.set(
      chain.proposalPda(1),
      Buffer.from([...multisig.generated.proposalDiscriminator, 1, 2]),
    );
    chain.setProposal(2, "Active");
    chain.setVaultTransaction(2, 0, ownTransfer(chain));
    const reviews = await review(chain);
    expect(reviews.map((r) => [r.index, r.status])).toEqual([
      [1n, "Unreadable"],
      [2n, "Active"],
    ]);
    // The proposal is flagged and its transaction is still reviewed (here: also unreadable).
    expect(kinds(reviews[0]!)).toEqual(["high:unreadable_account", "high:unsupported_transaction"]);
  });

  it("refuses an account that is not a Squads multisig", async () => {
    const chain = new FakeChain();
    await expect(review(chain)).rejects.toThrow(/multisig/);
  });
});

describe("approval stage", () => {
  it("marks threshold − 1 approvals as one approval from execution", async () => {
    const chain = chainWith(2);
    const r = await reviewOne(chain, ownTransfer(chain), { approvals: 1 });
    expect(r.stage).toBe("one_approval_from_execution");
    const finding = r.findings.find((f) => f.kind === "one_approval_from_execution")!;
    expect(finding.facts.map((f) => [f.label, f.value, f.source.endpoint])).toEqual([
      ["approvals", "1", "rpc:proposal"],
      ["threshold", "2", "rpc:multisig"],
    ]);
  });

  it("also marks an Active proposal that already has threshold approvals", async () => {
    const chain = chainWith(2);
    expect((await reviewOne(chain, ownTransfer(chain), { approvals: 2 })).stage).toBe(
      "one_approval_from_execution",
    );
  });

  it("does not mark proposals further from execution", async () => {
    const chain = chainWith(3);
    const r = await reviewOne(chain, ownTransfer(chain), { approvals: 1 });
    expect(r.stage).toBe("needs_approvals");
    expect(r.findings).toEqual([]);
  });

  it.each(["Approved", "Executing"] as const)("marks %s as awaiting execution", async (status) => {
    const chain = chainWith(2);
    chain.setProposal(1, status, 2);
    chain.setVaultTransaction(1, 0, ownTransfer(chain));
    const [r] = await review(chain);
    expect(r!.stage).toBe("approved");
    expect(kinds(r!)).toEqual(["info:approved_awaiting_execution"]);
  });
});

describe("batch transactions", () => {
  it("decodes every batch transaction and flags missing ones (high)", async () => {
    const chain = chainWith();
    const outsider = someone();
    chain.setTokenAccount(ata(outsider), { mint, owner: outsider });
    chain.setProposal(1, "Executing", 2);
    chain.setBatch(1, 0, [
      ownTransfer(chain),
      vaultMessage(chain, checkedTo(chain, ata(outsider))),
      null,
    ]);
    const [r] = await review(chain);
    expect(r!.transactionKind).toBe("batch");
    expect(kinds(r!)).toEqual([
      "high:unreadable_account",
      "high:outside_destination",
      "info:approved_awaiting_execution",
    ]);
    expect(r!.findings[0]!.message).toContain("batch transaction 3");
    expect(r!.findings[1]!.message).toMatch(/^batch transaction 2: /);
    expect(r!.findings[1]!.facts[0]!.source.endpoint).toBe("rpc:token_account");
  });
});

describe("transfer destination", () => {
  it("passes a transfer to an allowlisted vault's token account verified on chain", async () => {
    const chain = chainWith();
    expect((await reviewOne(chain, ownTransfer(chain))).findings).toEqual([]);
  });

  it("does not trust ATA derivation: a vault ATA reassigned to an attacker is outside", async () => {
    const chain = chainWith();
    const attacker = someone();
    chain.setTokenAccount(ata(chain.vault(1)), { mint, owner: attacker });
    const r = await reviewOne(chain, ownTransfer(chain));
    expect(kinds(r)).toEqual(["high:outside_destination"]);
    expect(factsOf(r)["destination owner"]).toBe(attacker.toBase58());
  });

  it("flags a vault ATA address that does not exist on chain (unverified)", async () => {
    const chain = chainWith();
    chain.delete(ata(chain.vault(1)));
    const r = await reviewOne(chain, ownTransfer(chain));
    expect(kinds(r)).toEqual(["high:unverified_destination"]);
    expect(factsOf(r)["destination account"]).toBe(ata(chain.vault(1)).toBase58());
  });

  it("trusts a validated create in the same message, and flags the vault paying for an outsider", async () => {
    const chain = chainWith();
    const outsider = someone();
    const message = buildOutsideTransfer({
      vault: chain.vault(0),
      mint,
      decimals: DECIMALS,
      outsideOwner: outsider,
      amount: 10n * WHOLE,
    });
    const r = await reviewOne(chain, message);
    expect(kinds(r)).toEqual(["high:outside_destination", "medium:vault_funds_outside_account"]);
    expect(factsOf(r)).toMatchObject({
      "destination owner": outsider.toBase58(),
      "amount (tUSDC)": "10",
    });
    expect(r.findings[0]!.facts.find((f) => f.label === "amount (tUSDC)")!.source.endpoint).toBe(
      "rpc:vault_transaction",
    );
  });

  it("does not trust a create whose address does not match the derivation", async () => {
    const chain = chainWith();
    const fake = someone();
    const create = createAssociatedTokenAccountIdempotentInstruction(
      chain.vault(0),
      fake,
      chain.vault(1),
      mint,
    );
    expect(
      kinds(await reviewOne(chain, vaultMessage(chain, create, checkedTo(chain, fake)))),
    ).toEqual(["high:unverified_destination"]);
  });

  it("does not trust a create that names a non-token program", async () => {
    const chain = chainWith();
    const fakeProgram = someone();
    const address = getAssociatedTokenAddressSync(mint, chain.vault(1), true, fakeProgram);
    const create = createAssociatedTokenAccountIdempotentInstruction(
      chain.vault(0),
      address,
      chain.vault(1),
      mint,
      fakeProgram,
    );
    const r = await reviewOne(chain, vaultMessage(chain, create, checkedTo(chain, address)));
    expect(kinds(r)).toContain("high:unverified_destination");
  });

  it("flags an outsider's existing token account (high)", async () => {
    const chain = chainWith();
    const outsider = someone();
    const destination = someone();
    chain.setTokenAccount(destination, { mint, owner: outsider });
    const r = await reviewOne(
      chain,
      vaultMessage(chain, checkedTo(chain, destination, 5n * WHOLE)),
    );
    expect(kinds(r)).toEqual(["high:outside_destination"]);
    expect(r.findings[0]!.facts[0]!.source.endpoint).toBe("rpc:token_account");
  });

  it.each([
    ["delegate", { delegate: someone() }],
    ["close authority", { closeAuthority: someone() }],
  ])("flags a vault destination whose %s is outside the vaults", async (label, extra) => {
    const chain = chainWith();
    chain.setTokenAccount(ata(chain.vault(1)), { mint, owner: chain.vault(1), ...extra });
    const r = await reviewOne(chain, ownTransfer(chain));
    expect(kinds(r)).toEqual(["high:destination_has_outside_control"]);
    expect(Object.keys(factsOf(r))).toContain(`destination ${label}`);
  });

  it("reads the mint of an unchecked `transfer` from the destination account", async () => {
    const chain = chainWith();
    const outsider = someone();
    chain.setTokenAccount(ata(outsider), { mint, owner: outsider });
    const ix = createTransferInstruction(
      ata(chain.vault(0)),
      ata(outsider),
      chain.vault(0),
      50_000n * WHOLE,
    );
    const r = await reviewOne(chain, vaultMessage(chain, ix));
    expect(kinds(r)).toEqual(["high:outside_destination", "high:large_transfer"]);
    expect(r.findings[0]!.message).toContain("50,000 tUSDC");
  });

  it("checks Token-2022 transfers against the on-chain owner", async () => {
    const chain = chainWith();
    const own = checkedTo(
      chain,
      ata(chain.vault(1), TOKEN_2022_PROGRAM_ID),
      WHOLE,
      TOKEN_2022_PROGRAM_ID,
    );
    expect((await reviewOne(chain, vaultMessage(chain, own))).findings).toEqual([]);
    const outsider = someone();
    const destination = someone();
    chain.setTokenAccount(destination, { mint, owner: outsider }, TOKEN_2022_PROGRAM_ID);
    const ix = checkedTo(chain, destination, WHOLE, TOKEN_2022_PROGRAM_ID);
    expect(kinds(await reviewOne(chain, vaultMessage(chain, ix)))).toEqual([
      "high:outside_destination",
    ]);
  });

  it("decodes Token-2022 transferCheckedWithFee as a transfer", async () => {
    const chain = chainWith();
    const outsider = someone();
    chain.setTokenAccount(
      ata(outsider, TOKEN_2022_PROGRAM_ID),
      { mint, owner: outsider },
      TOKEN_2022_PROGRAM_ID,
    );
    const ix = createTransferCheckedWithFeeInstruction(
      ata(chain.vault(0), TOKEN_2022_PROGRAM_ID),
      mint,
      ata(outsider, TOKEN_2022_PROGRAM_ID),
      chain.vault(0),
      20_000n * WHOLE,
      DECIMALS,
      0n,
    );
    expect(kinds(await reviewOne(chain, vaultMessage(chain, ix)))).toEqual([
      "high:outside_destination",
      "high:large_transfer",
    ]);
  });

  it("flags an unknown transfer-hook program passed to a Token-2022 transfer", async () => {
    const chain = chainWith();
    const hook = someone();
    chain.setProgram(hook);
    const ix = checkedTo(
      chain,
      ata(chain.vault(1), TOKEN_2022_PROGRAM_ID),
      WHOLE,
      TOKEN_2022_PROGRAM_ID,
    );
    ix.keys.push({ pubkey: hook, isSigner: false, isWritable: false });
    const r = await reviewOne(chain, vaultMessage(chain, ix));
    expect(kinds(r)).toEqual(["high:transfer_hook_program"]);
    expect(factsOf(r)["hook program"]).toBe(hook.toBase58());
  });
});

describe("SOL movements", () => {
  it("passes a SOL transfer to a vault, flags one to an outsider", async () => {
    const chain = chainWith();
    const toVault = SystemProgram.transfer({
      fromPubkey: chain.vault(0),
      toPubkey: chain.vault(1),
      lamports: SOL,
    });
    expect((await reviewOne(chain, vaultMessage(chain, toVault))).findings).toEqual([]);
    const toOutsider = SystemProgram.transfer({
      fromPubkey: chain.vault(0),
      toPubkey: someone(),
      lamports: SOL,
    });
    const r = await reviewOne(chain, vaultMessage(chain, toOutsider));
    expect(kinds(r)).toEqual(["high:outside_destination"]);
    expect(r.findings[0]!.message).toContain("1 SOL");
  });

  it("flags createAccount on a vault address with another owner program as a takeover", async () => {
    const chain = chainWith();
    const takeover = SystemProgram.createAccount({
      fromPubkey: chain.vault(0),
      newAccountPubkey: chain.vault(1),
      lamports: 1_000_000,
      space: 0,
      programId: someone(),
    });
    expect(kinds(await reviewOne(chain, vaultMessage(chain, takeover)))).toContain(
      "critical:account_reassigned",
    );
    const plain = SystemProgram.createAccount({
      fromPubkey: chain.vault(0),
      newAccountPubkey: chain.vault(1),
      lamports: 1_000_000,
      space: 0,
      programId: SystemProgram.programId,
    });
    expect(kinds(await reviewOne(chain, vaultMessage(chain, plain)))).not.toContain(
      "critical:account_reassigned",
    );
  });

  it.each([
    [
      "createAccount",
      (v: PublicKey) =>
        SystemProgram.createAccount({
          fromPubkey: v,
          newAccountPubkey: someone(),
          lamports: Number(SOL),
          space: 0,
          programId: someone(),
        }),
    ],
    [
      "createAccountWithSeed",
      (v: PublicKey) => {
        const base = someone();
        return SystemProgram.createAccountWithSeed({
          fromPubkey: v,
          newAccountPubkey: someone(),
          basePubkey: base,
          seed: "seed",
          lamports: Number(SOL),
          space: 0,
          programId: someone(),
        });
      },
    ],
    [
      "transferWithSeed",
      (v: PublicKey) =>
        SystemProgram.transfer({
          fromPubkey: someone(),
          basePubkey: v,
          toPubkey: someone(),
          lamports: SOL,
          seed: "s",
          programId: SystemProgram.programId,
        }),
    ],
    [
      "withdrawNonceAccount",
      (v: PublicKey) =>
        SystemProgram.nonceWithdraw({
          noncePubkey: someone(),
          authorizedPubkey: v,
          toPubkey: someone(),
          lamports: Number(SOL),
        }),
    ],
  ])("treats %s as a SOL movement", async (via, build) => {
    const chain = chainWith();
    const r = await reviewOne(chain, vaultMessage(chain, build(chain.vault(0))));
    expect(kinds(r)).toEqual(["high:outside_destination"]);
    expect(r.findings[0]!.message).toContain(`(${via})`);
    expect(r.findings[0]!.message).toContain("1 SOL");
  });

  it("assigning a vault to another program is critical, another account medium", async () => {
    const chain = chainWith();
    const onVault = SystemProgram.assign({ accountPubkey: chain.vault(0), programId: someone() });
    expect(kinds(await reviewOne(chain, vaultMessage(chain, onVault)))).toEqual([
      "critical:account_reassigned",
    ]);
    const other = SystemProgram.assign({ accountPubkey: someone(), programId: someone() });
    expect(kinds(await reviewOne(chain, vaultMessage(chain, other)))).toEqual([
      "medium:account_reassigned",
    ]);
  });

  it("flags an undecoded System instruction on a vault account (critical)", async () => {
    const chain = chainWith();
    const allocate = SystemProgram.allocate({ accountPubkey: chain.vault(0), space: 10 });
    expect(kinds(await reviewOne(chain, vaultMessage(chain, allocate)))).toEqual([
      "critical:unreviewed_instruction",
    ]);
  });
});

describe("transfer size", () => {
  it("flags an outside transfer above maxSingleTransferBps (high), with tenth-of-a-bps display", async () => {
    const chain = chainWith();
    const outsider = someone();
    chain.setTokenAccount(ata(outsider), { mint, owner: outsider });
    const r = await reviewOne(
      chain,
      vaultMessage(chain, checkedTo(chain, ata(outsider), 10_004_500_000n)),
    );
    expect(kinds(r)).toEqual(["high:outside_destination", "high:large_transfer"]);
    expect(factsOf(r, 1)).toEqual({
      "amount (tUSDC)": "10,004.5",
      "price (tUSDC, USD)": "1",
      "transfer value (USD)": "$10,004.50",
      "treasury value (USD)": "$100,000.00",
      "share of treasury (bps)": "1000.4",
      "limit (bps)": "1000",
    });
    expect(r.findings[1]!.facts[1]!.source).toEqual(PRICE_SOURCE);
  });

  it("cites the transferred token's own price source (e.g. a fallback price)", async () => {
    const chain = chainWith();
    const outsider = someone();
    chain.setTokenAccount(ata(outsider), { mint, owner: outsider });
    const p = pricing();
    p.byMint.set(mint.toBase58(), {
      ...p.byMint.get(mint.toBase58())!,
      priceSource: FALLBACK_SOURCE,
    });
    const r = await reviewOne(
      chain,
      vaultMessage(chain, checkedTo(chain, ata(outsider), 10_004_500_000n)),
      { withPricing: p },
    );
    const facts = r.findings[1]!.facts;
    expect(facts.find((f) => f.label === "price (tUSDC, USD)")!.source).toEqual(FALLBACK_SOURCE);
    expect(facts.find((f) => f.label === "transfer value (USD)")!.source).toEqual(FALLBACK_SOURCE);
  });

  it("rates a large transfer between own vaults as info", async () => {
    const chain = chainWith();
    expect(kinds(await reviewOne(chain, ownTransfer(chain, 30_000n * WHOLE)))).toEqual([
      "info:large_transfer",
    ]);
  });

  it("compares exactly: the limit itself passes, one base unit more is flagged", async () => {
    const chain = chainWith();
    expect((await reviewOne(chain, ownTransfer(chain, 10_000n * WHOLE))).findings).toEqual([]);
    expect(kinds(await reviewOne(chain, ownTransfer(chain, 10_000n * WHOLE + 1n)))).toEqual([
      "info:large_transfer",
    ]);
  });

  it("adds up outside transfers split to stay under the limit", async () => {
    const chain = chainWith();
    const [a, b] = [someone(), someone()];
    chain.setTokenAccount(ata(a), { mint, owner: a });
    chain.setTokenAccount(ata(b), { mint, owner: b });
    const r = await reviewOne(
      chain,
      vaultMessage(
        chain,
        checkedTo(chain, ata(a), 6_000n * WHOLE),
        checkedTo(chain, ata(b), 6_000n * WHOLE),
      ),
    );
    expect(kinds(r)).toEqual([
      "high:outside_destination",
      "high:outside_destination",
      "high:large_outflow_total",
    ]);
    expect(factsOf(r, 2)).toMatchObject({
      "outside transfers": "2",
      "total value (USD)": "$12,000.00",
      "share of treasury (bps)": "1200.0",
    });
  });

  it("cites the sources of the transfers it adds up, not the batch price call alone", async () => {
    const chain = chainWith();
    const [a, b] = [someone(), someone()];
    chain.setTokenAccount(ata(a), { mint, owner: a });
    chain.setTokenAccount(ata(b), { mint, owner: b });
    const p = pricing();
    p.byMint.set(mint.toBase58(), {
      ...p.byMint.get(mint.toBase58())!,
      priceSource: FALLBACK_SOURCE,
    });
    const r = await reviewOne(
      chain,
      vaultMessage(
        chain,
        checkedTo(chain, ata(a), 6_000n * WHOLE),
        checkedTo(chain, ata(b), 6_000n * WHOLE),
      ),
      { withPricing: p },
    );
    const total = r.findings.find((f) => f.kind === "large_outflow_total")!;
    expect(total.facts.find((f) => f.label === "total value (USD)")!.source).toEqual(
      FALLBACK_SOURCE,
    );
  });

  it("still adds up the priced outflows when another outside transfer has no price", async () => {
    const chain = chainWith();
    const [a, b, c] = [someone(), someone(), someone()];
    const unpricedMint = Keypair.generate().publicKey;
    chain.setTokenAccount(ata(a), { mint, owner: a });
    chain.setTokenAccount(ata(b), { mint, owner: b });
    const cAta = getAssociatedTokenAddressSync(unpricedMint, c);
    chain.setTokenAccount(cAta, { mint: unpricedMint, owner: c });
    const unpriced = createTransferCheckedInstruction(
      getAssociatedTokenAddressSync(unpricedMint, chain.vault(0), true),
      unpricedMint,
      cAta,
      chain.vault(0),
      WHOLE,
      DECIMALS,
    );
    const r = await reviewOne(
      chain,
      vaultMessage(
        chain,
        checkedTo(chain, ata(a), 6_000n * WHOLE),
        checkedTo(chain, ata(b), 6_000n * WHOLE),
        unpriced,
      ),
    );
    const total = r.findings.find((f) => f.kind === "large_outflow_total");
    expect(total?.message).toContain("1 more could not be priced");
    expect(Object.fromEntries(total!.facts.map((f) => [f.label, f.value]))).toMatchObject({
      "total value (USD)": "$12,000.00",
      "outside transfers left out (no price)": "1",
    });
  });

  it("reports a transfer as unpriced without a snapshot (info)", async () => {
    const chain = chainWith();
    const r = await reviewOne(chain, ownTransfer(chain), { withPricing: null });
    expect(kinds(r)).toEqual(["info:unpriced_transfer"]);
    expect(r.findings[0]!.message).toContain("no treasury snapshot");
  });

  it("reports unpriced when a holding has no price, never as $0", async () => {
    const chain = chainWith();
    expect(
      kinds(
        await reviewOne(chain, ownTransfer(chain), { withPricing: pricing({ complete: false }) }),
      ),
    ).toEqual(["info:unpriced_transfer"]);
  });

  it("reports unpriced when the token has no price", async () => {
    const chain = chainWith();
    const r = await reviewOne(chain, ownTransfer(chain), {
      withPricing: pricing({ byMint: new Map() }),
    });
    expect(r.findings[0]!.message).toContain("no price for this token");
  });
});

describe("untrusted counts from RPC are capped", () => {
  it("refuses an implausible transaction index and marks an oversized batch unreadable", async () => {
    expect(() =>
      proposalIndexes({
        threshold: 2,
        timeLock: 0,
        transactionIndex: MAX_TRANSACTION_INDEX + 1n,
        staleTransactionIndex: 0n,
        source: { endpoint: "rpc:multisig", fetchedAt: "t" },
      }),
    ).toThrow(/above/);
    const chain = chainWith();
    chain.setProposal(1, "Active");
    chain.setBatch(
      1,
      0,
      Array.from({ length: MAX_BATCH_SIZE + 1 }, () => null),
    );
    const [r] = await review(chain, pricing());
    expect(kinds(r!)).toEqual(["high:unsupported_transaction"]);
  });
});

describe("control of token accounts", () => {
  const builders = [
    [
      "setAuthority",
      "token_authority_change",
      (account: PublicKey, authority: PublicKey) =>
        createSetAuthorityInstruction(account, authority, AuthorityType.AccountOwner, someone()),
    ],
    [
      "approve",
      "token_delegate_approved",
      (account: PublicKey, authority: PublicKey) =>
        createApproveInstruction(account, someone(), authority, 7n),
    ],
    [
      "closeAccount",
      "token_account_closed",
      (account: PublicKey, authority: PublicKey) =>
        createCloseAccountInstruction(account, someone(), authority),
    ],
  ] as const;

  it.each(builders)("%s signed by the vault is critical", async (_name, kind, build) => {
    const chain = chainWith();
    const r = await reviewOne(chain, vaultMessage(chain, build(someone(), chain.vault(0))));
    expect(kinds(r)).toEqual([`critical:${kind}`]);
  });

  it.each(builders)(
    "%s on a vault-owned account is critical whoever the authority is",
    async (_name, kind, build) => {
      const chain = chainWith();
      const r = await reviewOne(chain, vaultMessage(chain, build(ata(chain.vault(1)), someone())));
      expect(kinds(r)).toEqual([`critical:${kind}`]);
      expect(factsOf(r)["account owner"]).toBe(chain.vault(1).toBase58());
    },
  );

  it.each(builders)("%s on someone else's account is info", async (_name, kind, build) => {
    const chain = chainWith();
    const account = someone();
    chain.setTokenAccount(account, { mint, owner: someone() });
    expect(kinds(await reviewOne(chain, vaultMessage(chain, build(account, someone()))))).toEqual([
      `info:${kind}`,
    ]);
  });

  it("lists the delegate and amount of an approve in facts", async () => {
    const chain = chainWith();
    const delegate = someone();
    const ix = createApproveInstruction(ata(chain.vault(0)), delegate, chain.vault(0), 7n);
    expect(factsOf(await reviewOne(chain, vaultMessage(chain, ix)))).toMatchObject({
      delegate: delegate.toBase58(),
      "delegated amount (base units)": "7",
    });
  });

  it("burning from a vault account is critical", async () => {
    const chain = chainWith();
    const ix = createBurnInstruction(ata(chain.vault(0)), mint, chain.vault(0), 5n);
    expect(kinds(await reviewOne(chain, vaultMessage(chain, ix)))).toEqual(["critical:token_burn"]);
  });

  it("minting with the vault as authority is critical, otherwise high", async () => {
    const chain = chainWith();
    const byVault = createMintToInstruction(mint, someone(), chain.vault(0), 5n);
    expect(kinds(await reviewOne(chain, vaultMessage(chain, byVault)))).toEqual([
      "critical:token_mint",
    ]);
    const byOther = createMintToInstruction(mint, someone(), someone(), 5n);
    expect(kinds(await reviewOne(chain, vaultMessage(chain, byOther)))).toEqual([
      "high:token_mint",
    ]);
  });

  it("flags a confidential transfer: critical on a vault account, high otherwise", async () => {
    const chain = chainWith();
    expect(
      kinds(await reviewOne(chain, vaultMessage(chain, confidentialTransfer(chain.vault(0))))),
    ).toEqual(["critical:confidential_transfer"]);
    const other = chainWith();
    expect(
      kinds(await reviewOne(other, vaultMessage(other, confidentialTransfer(someone())))),
    ).toEqual(["high:confidential_transfer"]);
  });

  it("flags any undecoded token instruction on a vault account (critical)", async () => {
    const chain = chainWith();
    const ix = createSyncNativeInstruction(ata(chain.vault(0)));
    expect(kinds(await reviewOne(chain, vaultMessage(chain, ix)))).toEqual([
      "critical:unreviewed_instruction",
    ]);
  });
});

const call = (programId: PublicKey, ...accounts: PublicKey[]) =>
  new TransactionInstruction({
    programId,
    keys: accounts.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
    data: Buffer.from([1]),
  });

describe("unknown programs", () => {
  it("is critical when the vault is among its accounts, and lists them", async () => {
    const chain = chainWith();
    const program = someone();
    const r = await reviewOne(chain, vaultMessage(chain, call(program, chain.vault(0))));
    expect(kinds(r)).toEqual(["critical:unknown_program"]);
    expect(factsOf(r)).toMatchObject({
      program: program.toBase58(),
      "account 0": chain.vault(0).toBase58(),
    });
  });

  it("is critical when a vault token account is among its accounts", async () => {
    const chain = chainWith();
    expect(
      kinds(await reviewOne(chain, vaultMessage(chain, call(someone(), ata(chain.vault(1)))))),
    ).toEqual(["critical:unknown_program"]);
  });

  it("is high otherwise; compute budget is ignored", async () => {
    const chain = chainWith();
    const budget = ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 });
    expect(
      kinds(await reviewOne(chain, vaultMessage(chain, budget, call(someone(), someone())))),
    ).toEqual(["high:unknown_program"]);
  });
});

describe("address lookup tables", () => {
  it("resolves accounts through a readable table", async () => {
    const chain = chainWith();
    const outsider = someone();
    const destination = someone();
    chain.setTokenAccount(destination, { mint, owner: outsider });
    const table = chain.setLookupTable([destination, mint]);
    chain.setProposal(1, "Active");
    chain.setVaultTransaction(1, 0, vaultMessage(chain, checkedTo(chain, destination)), [table]);
    expect(kinds((await review(chain))[0]!)).toEqual(["high:outside_destination"]);
  });

  it("flags a table that cannot be read as unresolved (high)", async () => {
    const chain = chainWith();
    const destination = someone();
    const table = chain.setLookupTable([destination, mint]);
    chain.setProposal(1, "Active");
    chain.setVaultTransaction(1, 0, vaultMessage(chain, checkedTo(chain, destination)), [table]);
    chain.delete(table.key);
    const [r] = await review(chain);
    expect(kinds(r!)).toEqual([
      "high:unresolved_accounts",
      "high:unverified_destination",
      "info:unpriced_transfer",
    ]);
    expect(r!.findings[0]!.facts[0]).toMatchObject({
      label: "lookup table",
      value: table.key.toBase58(),
    });
  });
});

async function reviewConfig(
  actions: multisig.generated.ConfigAction[],
  current = { threshold: 2, timeLock: 60 },
) {
  const chain = chainWith(current.threshold, 1, current.timeLock);
  chain.setProposal(1, "Active");
  chain.setConfigTransaction(1, actions);
  return (await review(chain, null))[0]!;
}

describe("config proposals", () => {
  it("threshold: lowered critical, raised medium, unchanged info", async () => {
    const lowered = await reviewConfig([{ __kind: "ChangeThreshold", newThreshold: 1 }]);
    expect(kinds(lowered)).toEqual(["critical:threshold_lowered"]);
    expect(lowered.findings[0]!.facts.map((f) => [f.value, f.source.endpoint])).toEqual([
      ["2", "rpc:multisig"],
      ["1", "rpc:config_transaction"],
    ]);
    expect(kinds(await reviewConfig([{ __kind: "ChangeThreshold", newThreshold: 3 }]))).toEqual([
      "medium:threshold_raised",
    ]);
    expect(kinds(await reviewConfig([{ __kind: "ChangeThreshold", newThreshold: 2 }]))).toEqual([
      "info:threshold_unchanged",
    ]);
  });

  it("member added with Vote or Execute is critical, Initiate only is info", async () => {
    const withExecute = {
      key: someone(),
      permissions: Permissions.fromPermissions([Permission.Initiate, Permission.Execute]),
    };
    const r = await reviewConfig([{ __kind: "AddMember", newMember: withExecute }]);
    expect(kinds(r)).toEqual(["critical:member_added_with_vote_or_execute"]);
    expect(r.findings[0]!.message).toContain("Initiate, Execute");
    const initiateOnly = {
      key: someone(),
      permissions: Permissions.fromPermissions([Permission.Initiate]),
    };
    expect(kinds(await reviewConfig([{ __kind: "AddMember", newMember: initiateOnly }]))).toEqual([
      "info:member_added",
    ]);
  });

  it("states 'none' for a member added without permissions", async () => {
    const none = { key: someone(), permissions: Permissions.fromPermissions([]) };
    expect(
      factsOf(await reviewConfig([{ __kind: "AddMember", newMember: none }])).permissions,
    ).toBe("none");
  });

  it("removing a member is medium", async () => {
    expect(kinds(await reviewConfig([{ __kind: "RemoveMember", oldMember: someone() }]))).toEqual([
      "medium:member_removed",
    ]);
  });

  it("time lock: reduced critical, increased medium, unchanged info", async () => {
    expect(kinds(await reviewConfig([{ __kind: "SetTimeLock", newTimeLock: 0 }]))).toEqual([
      "critical:time_lock_reduced",
    ]);
    expect(kinds(await reviewConfig([{ __kind: "SetTimeLock", newTimeLock: 120 }]))).toEqual([
      "medium:time_lock_increased",
    ]);
    expect(kinds(await reviewConfig([{ __kind: "SetTimeLock", newTimeLock: 60 }]))).toEqual([
      "info:time_lock_unchanged",
    ]);
  });

  it("adding a spending limit is critical, removing one is info", async () => {
    const add = await reviewConfig([
      {
        __kind: "AddSpendingLimit",
        createKey: someone(),
        vaultIndex: 0,
        mint,
        amount: 5_000_000,
        period: multisig.generated.Period.Day,
        members: [someone()],
        destinations: [],
      },
    ]);
    expect(kinds(add)).toEqual(["critical:spending_limit_added"]);
    expect(add.findings[0]!.message).toContain("5000000 base units");
    expect(add.findings[0]!.message).toContain("per Day");
    expect(
      kinds(await reviewConfig([{ __kind: "RemoveSpendingLimit", spendingLimit: someone() }])),
    ).toEqual(["info:spending_limit_removed"]);
  });

  it("changing the rent collector is critical", async () => {
    expect(
      kinds(await reviewConfig([{ __kind: "SetRentCollector", newRentCollector: someone() }])),
    ).toEqual(["critical:rent_collector_changed"]);
  });

  it("reports every action of a multi-action proposal, most severe first", async () => {
    const r = await reviewConfig([
      { __kind: "SetTimeLock", newTimeLock: 60 },
      { __kind: "ChangeThreshold", newThreshold: 1 },
    ]);
    expect(kinds(r)).toEqual(["critical:threshold_lowered", "info:time_lock_unchanged"]);
  });

  it("flags a config action this SDK version does not know (high)", () => {
    const source = { endpoint: "rpc:x", fetchedAt: "t" };
    const current = {
      threshold: 2,
      timeLock: 0,
      transactionIndex: 1n,
      staleTransactionIndex: 0n,
      source,
    };
    const unknown = {
      __kind: "SetArchivalAuthority",
    } as unknown as multisig.generated.ConfigAction;
    const [finding] = configFindings([unknown], { proposalIndex: 1n, current, txSource: source });
    expect(finding).toMatchObject({ severity: "high", kind: "unknown_config_action" });
  });
});
