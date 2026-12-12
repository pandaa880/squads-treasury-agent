import { describe, expect, it } from "vitest";
import {
  createApproveInstruction,
  createCloseAccountInstruction,
  createSetAuthorityInstruction,
  createTransferCheckedInstruction,
  createTransferInstruction,
  AuthorityType,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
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
import { reviewPendingProposals } from "../src/review/review.ts";
import type { ProposalReview } from "../src/review/types.ts";
import { buildVaultTransfer } from "../src/squads/transfer.ts";
import { FakeChain } from "./helpers/squads-chain.ts";

const { Permission, Permissions } = multisig.types;
const policy = reviewPolicyFrom({ vaults: { operating: 0, reserve: 1 } });
const mint = Keypair.generate().publicKey;
const DECIMALS = 6;
const WHOLE = 10n ** BigInt(DECIMALS);
const PRICE_SOURCE = { endpoint: "/onchain/simple/networks/solana/token_price", fetchedAt: "t0" };

/** Treasury worth $100,000; the test mint costs $1 and SOL $100. */
function pricing(overrides: Partial<Pricing> = {}): Pricing {
  return {
    totalMicroUsd: 100_000n * 1_000_000n,
    complete: true,
    byMint: new Map([
      [mint.toBase58(), { symbol: "tUSDC", decimals: DECIMALS, priceUsd: "1" }],
      ["native", { symbol: "SOL", decimals: 9, priceUsd: "100" }],
    ]),
    priceSource: PRICE_SOURCE,
    totalSource: { endpoint: "snapshot:treasury_total", fetchedAt: "t0" },
    ...overrides,
  };
}

function chainWith(threshold = 2, transactionIndex = 1, timeLock = 0): FakeChain {
  const chain = new FakeChain();
  chain.setMultisig({ threshold, transactionIndex, timeLock });
  return chain;
}

function vaultMessage(chain: FakeChain, ...instructions: TransactionInstruction[]) {
  return new TransactionMessage({
    payerKey: chain.vault(0),
    recentBlockhash: PublicKey.default.toBase58(),
    instructions,
  });
}

/** One Active proposal #1 holding `message`, reviewed. */
async function reviewOne(
  chain: FakeChain,
  message: TransactionMessage,
  options: { approvals?: number; withPricing?: Pricing | null } = {},
): Promise<ProposalReview> {
  chain.setProposal(1, "Active", options.approvals ?? 0);
  chain.setVaultTransaction(1, 0, message);
  const { reviews } = await reviewPendingProposals({
    read: chain.read,
    multisigPda: chain.multisigPda,
    policy,
    pricing: options.withPricing === undefined ? pricing() : options.withPricing,
  });
  expect(reviews).toHaveLength(1);
  return reviews[0]!;
}

const kinds = (review: ProposalReview) => review.findings.map((f) => `${f.severity}:${f.kind}`);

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

describe("pending proposals", () => {
  it("reads only Active or Approved proposals after the stale index", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 5, staleTransactionIndex: 1 });
    const statuses = ["Active", "Active", "Executed", "Rejected", "Approved"] as const;
    statuses.forEach((status, i) => {
      chain.setProposal(i + 1, status);
      chain.setVaultTransaction(i + 1, 0, ownTransfer(chain));
    });
    const { reviews } = await reviewPendingProposals({
      read: chain.read,
      multisigPda: chain.multisigPda,
      policy,
    });
    expect(reviews.map((r) => [r.index, r.status])).toEqual([
      [2n, "Active"],
      [5n, "Approved"],
    ]);
  });

  it("skips an index whose proposal account is missing", async () => {
    const chain = chainWith(2, 1);
    chain.setVaultTransaction(1, 0, ownTransfer(chain));
    const { reviews } = await reviewPendingProposals({
      read: chain.read,
      multisigPda: chain.multisigPda,
      policy,
    });
    expect(reviews).toEqual([]);
  });

  it("flags a proposal whose transaction is neither vault nor config", async () => {
    const chain = chainWith(2, 1);
    chain.setProposal(1, "Active");
    const { reviews } = await reviewPendingProposals({
      read: chain.read,
      multisigPda: chain.multisigPda,
      policy,
    });
    expect(kinds(reviews[0]!)).toEqual(["medium:unsupported_transaction"]);
  });

  it("refuses an account that is not a Squads multisig", async () => {
    const chain = new FakeChain();
    await expect(
      reviewPendingProposals({ read: chain.read, multisigPda: chain.multisigPda, policy }),
    ).rejects.toThrow(/multisig/);
  });
});

describe("approval stage", () => {
  it("marks threshold − 1 approvals as one approval from execution", async () => {
    const chain = chainWith(2);
    const review = await reviewOne(chain, ownTransfer(chain), { approvals: 1 });
    expect(review.stage).toBe("one_approval_from_execution");
    const finding = review.findings.find((f) => f.kind === "one_approval_from_execution")!;
    expect(finding.facts.map((f) => [f.label, f.value, f.source.endpoint])).toEqual([
      ["approvals", "1", "rpc:proposal"],
      ["threshold", "2", "rpc:multisig"],
    ]);
  });

  it("does not mark proposals further from execution", async () => {
    const chain = chainWith(3);
    const review = await reviewOne(chain, ownTransfer(chain), { approvals: 1 });
    expect(review.stage).toBe("needs_approvals");
    expect(review.findings).toEqual([]);
  });

  it("marks an approved proposal as awaiting execution", async () => {
    const chain = chainWith(2);
    chain.setProposal(1, "Approved", 2);
    chain.setVaultTransaction(1, 0, ownTransfer(chain));
    const { reviews } = await reviewPendingProposals({
      read: chain.read,
      multisigPda: chain.multisigPda,
      policy,
      pricing: pricing(),
    });
    expect(reviews[0]!.stage).toBe("approved");
    expect(kinds(reviews[0]!)).toEqual(["info:approved_awaiting_execution"]);
  });
});

describe("vault transfers: destination", () => {
  it("passes a transfer to an allowlisted vault without any token-account read", async () => {
    const chain = chainWith();
    const review = await reviewOne(chain, ownTransfer(chain));
    expect(review.findings).toEqual([]);
  });

  it("flags an outside owner from a token account the message creates (high)", async () => {
    const chain = chainWith();
    const outsider = Keypair.generate().publicKey;
    const message = buildOutsideTransfer({
      vault: chain.vault(0),
      mint,
      decimals: DECIMALS,
      outsideOwner: outsider,
      amount: 10n * WHOLE,
    });
    const review = await reviewOne(chain, message);
    expect(kinds(review)).toEqual(["high:outside_destination"]);
    const facts = review.findings[0]!.facts;
    expect(facts[0]).toMatchObject({ label: "destination owner", value: outsider.toBase58() });
    expect(facts[1]).toMatchObject({ label: "amount (tUSDC)", value: "10" });
    expect(facts[1]!.source.endpoint).toBe("rpc:vault_transaction");
  });

  it("flags an outside owner read from an existing token account (high)", async () => {
    const chain = chainWith();
    const outsider = Keypair.generate().publicKey;
    const destination = Keypair.generate().publicKey;
    chain.setTokenAccount(destination, { mint, owner: outsider });
    const source = getAssociatedTokenAddressSync(mint, chain.vault(0), true);
    const ix = createTransferCheckedInstruction(
      source,
      mint,
      destination,
      chain.vault(0),
      5n * WHOLE,
      DECIMALS,
    );
    const review = await reviewOne(chain, vaultMessage(chain, ix));
    expect(kinds(review)).toEqual(["high:outside_destination"]);
    expect(review.findings[0]!.facts[0]!.source.endpoint).toBe("rpc:token_account");
  });

  it("accepts a non-associated token account owned by an allowlisted vault", async () => {
    const chain = chainWith();
    const destination = Keypair.generate().publicKey;
    chain.setTokenAccount(destination, { mint, owner: chain.vault(1) });
    const source = getAssociatedTokenAddressSync(mint, chain.vault(0), true);
    const ix = createTransferCheckedInstruction(
      source,
      mint,
      destination,
      chain.vault(0),
      WHOLE,
      DECIMALS,
    );
    const review = await reviewOne(chain, vaultMessage(chain, ix));
    expect(review.findings).toEqual([]);
  });

  it("flags a destination whose token account does not exist (high, unverified)", async () => {
    const chain = chainWith();
    const source = getAssociatedTokenAddressSync(mint, chain.vault(0), true);
    const ix = createTransferCheckedInstruction(
      source,
      mint,
      Keypair.generate().publicKey,
      chain.vault(0),
      WHOLE,
      DECIMALS,
    );
    const review = await reviewOne(chain, vaultMessage(chain, ix));
    expect(kinds(review)).toEqual(["high:unverified_destination"]);
  });

  it("reads the mint of an unchecked `transfer` from the destination account", async () => {
    const chain = chainWith();
    const outsider = Keypair.generate().publicKey;
    const destination = Keypair.generate().publicKey;
    chain.setTokenAccount(destination, { mint, owner: outsider });
    const source = getAssociatedTokenAddressSync(mint, chain.vault(0), true);
    const ix = createTransferInstruction(source, destination, chain.vault(0), 50_000n * WHOLE);
    const review = await reviewOne(chain, vaultMessage(chain, ix));
    expect(kinds(review)).toEqual(["high:outside_destination", "high:large_transfer"]);
    expect(review.findings[0]!.message).toContain("50,000 tUSDC");
  });

  it("decodes Token-2022 transfers: own vault passes, outsider is flagged", async () => {
    const chain = chainWith();
    const own = buildOutsideTransfer({
      vault: chain.vault(0),
      mint,
      decimals: DECIMALS,
      outsideOwner: chain.vault(1),
      amount: WHOLE,
      tokenProgramId: TOKEN_2022_PROGRAM_ID,
    });
    // Without the create instruction the owner must come from the Token-2022 associated address.
    own.instructions.shift();
    expect((await reviewOne(chain, own)).findings).toEqual([]);

    const outsider = Keypair.generate().publicKey;
    const destination = Keypair.generate().publicKey;
    chain.setTokenAccount(destination, { mint, owner: outsider }, TOKEN_2022_PROGRAM_ID);
    const source = getAssociatedTokenAddressSync(mint, chain.vault(0), true, TOKEN_2022_PROGRAM_ID);
    const ix = createTransferCheckedInstruction(
      source,
      mint,
      destination,
      chain.vault(0),
      WHOLE,
      DECIMALS,
      [],
      TOKEN_2022_PROGRAM_ID,
    );
    expect(kinds(await reviewOne(chain, vaultMessage(chain, ix)))).toEqual([
      "high:outside_destination",
    ]);
  });

  it("checks SOL transfers: to a vault passes, to an outsider is flagged", async () => {
    const chain = chainWith();
    const toVault = SystemProgram.transfer({
      fromPubkey: chain.vault(0),
      toPubkey: chain.vault(1),
      lamports: 1_000_000_000n,
    });
    expect((await reviewOne(chain, vaultMessage(chain, toVault))).findings).toEqual([]);
    const toOutsider = SystemProgram.transfer({
      fromPubkey: chain.vault(0),
      toPubkey: Keypair.generate().publicKey,
      lamports: 1_000_000_000n,
    });
    const review = await reviewOne(chain, vaultMessage(chain, toOutsider));
    expect(kinds(review)).toEqual(["high:outside_destination"]);
    expect(review.findings[0]!.message).toContain("1 SOL");
  });
});

describe("vault transfers: size", () => {
  it("flags a transfer above maxSingleTransferBps of the treasury (high)", async () => {
    const chain = chainWith();
    const review = await reviewOne(chain, ownTransfer(chain, 10_100n * WHOLE));
    expect(kinds(review)).toEqual(["high:large_transfer"]);
    const facts = Object.fromEntries(review.findings[0]!.facts.map((f) => [f.label, f.value]));
    expect(facts).toEqual({
      "amount (tUSDC)": "10,100",
      "price (tUSDC, USD)": "1",
      "transfer value (USD)": "$10,100.00",
      "treasury value (USD)": "$100,000.00",
      "share of treasury (bps)": "1010",
    });
    expect(review.findings[0]!.facts[1]!.source).toEqual(PRICE_SOURCE);
  });

  it("compares exactly: the limit itself passes, one base unit more is flagged", async () => {
    const chain = chainWith();
    expect((await reviewOne(chain, ownTransfer(chain, 10_000n * WHOLE))).findings).toEqual([]);
    expect(kinds(await reviewOne(chain, ownTransfer(chain, 10_000n * WHOLE + 1n)))).toEqual([
      "high:large_transfer",
    ]);
  });

  it("reports a transfer as unpriced without a snapshot (info)", async () => {
    const chain = chainWith();
    const review = await reviewOne(chain, ownTransfer(chain), { withPricing: null });
    expect(kinds(review)).toEqual(["info:unpriced_transfer"]);
    expect(review.findings[0]!.message).toContain("no treasury snapshot");
  });

  it("reports unpriced when a holding has no price, never as $0", async () => {
    const chain = chainWith();
    const review = await reviewOne(chain, ownTransfer(chain), {
      withPricing: pricing({ complete: false }),
    });
    expect(kinds(review)).toEqual(["info:unpriced_transfer"]);
  });

  it("reports unpriced when the token has no price", async () => {
    const chain = chainWith();
    const review = await reviewOne(chain, ownTransfer(chain), {
      withPricing: pricing({ byMint: new Map() }),
    });
    expect(review.findings[0]!.message).toContain("no price for this token");
  });
});

describe("vault token account control (critical)", () => {
  it.each([
    [
      "setAuthority",
      "token_authority_change",
      (v: PublicKey, a: PublicKey) =>
        createSetAuthorityInstruction(
          a,
          v,
          AuthorityType.AccountOwner,
          Keypair.generate().publicKey,
        ),
    ],
    [
      "approve",
      "token_delegate_approved",
      (v: PublicKey, a: PublicKey) =>
        createApproveInstruction(a, Keypair.generate().publicKey, v, 1n),
    ],
    [
      "closeAccount",
      "token_account_closed",
      (v: PublicKey, a: PublicKey) =>
        createCloseAccountInstruction(a, Keypair.generate().publicKey, v),
    ],
  ])("%s signed by the vault", async (_name, kind, build) => {
    const chain = chainWith();
    const account = getAssociatedTokenAddressSync(mint, chain.vault(0), true);
    const review = await reviewOne(chain, vaultMessage(chain, build(chain.vault(0), account)));
    expect(kinds(review)).toEqual([`critical:${kind}`]);
  });
});

describe("programs", () => {
  it("flags an unknown program (medium) and ignores compute budget", async () => {
    const chain = chainWith();
    const unknown = new TransactionInstruction({
      programId: Keypair.generate().publicKey,
      keys: [{ pubkey: chain.vault(0), isSigner: true, isWritable: true }],
      data: Buffer.from([1, 2, 3]),
    });
    const budget = ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 });
    const review = await reviewOne(chain, vaultMessage(chain, budget, unknown));
    expect(kinds(review)).toEqual(["medium:unknown_program"]);
  });

  it("flags a token instruction the review does not decode (medium)", async () => {
    const chain = chainWith();
    const account = getAssociatedTokenAddressSync(mint, chain.vault(0), true);
    const burn = new TransactionInstruction({
      programId: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
      keys: [
        { pubkey: account, isSigner: false, isWritable: true },
        { pubkey: mint, isSigner: false, isWritable: true },
        { pubkey: chain.vault(0), isSigner: true, isWritable: false },
      ],
      data: Buffer.from([8, 1, 0, 0, 0, 0, 0, 0, 0]),
    });
    expect(kinds(await reviewOne(chain, vaultMessage(chain, burn)))).toEqual([
      "medium:unreviewed_instruction",
    ]);
  });
});

describe("address lookup tables", () => {
  it("resolves accounts through a readable table", async () => {
    const chain = chainWith();
    const outsider = Keypair.generate().publicKey;
    const destination = Keypair.generate().publicKey;
    chain.setTokenAccount(destination, { mint, owner: outsider });
    const table = chain.setLookupTable([destination, mint]);
    const source = getAssociatedTokenAddressSync(mint, chain.vault(0), true);
    const ix = createTransferCheckedInstruction(
      source,
      mint,
      destination,
      chain.vault(0),
      WHOLE,
      DECIMALS,
    );
    chain.setProposal(1, "Active");
    chain.setVaultTransaction(1, 0, vaultMessage(chain, ix), [table]);
    const { reviews } = await reviewPendingProposals({
      read: chain.read,
      multisigPda: chain.multisigPda,
      policy,
      pricing: pricing(),
    });
    expect(kinds(reviews[0]!)).toEqual(["high:outside_destination"]);
  });

  it("flags a table that cannot be read as unresolved (high)", async () => {
    const chain = chainWith();
    const destination = Keypair.generate().publicKey;
    const table = chain.setLookupTable([destination, mint]);
    const source = getAssociatedTokenAddressSync(mint, chain.vault(0), true);
    const ix = createTransferCheckedInstruction(
      source,
      mint,
      destination,
      chain.vault(0),
      WHOLE,
      DECIMALS,
    );
    chain.setProposal(1, "Active");
    chain.setVaultTransaction(1, 0, vaultMessage(chain, ix), [table]);
    chain.delete(table.key);
    const { reviews } = await reviewPendingProposals({
      read: chain.read,
      multisigPda: chain.multisigPda,
      policy,
      pricing: pricing(),
    });
    expect(kinds(reviews[0]!)).toEqual([
      "high:unresolved_accounts",
      "high:unverified_destination",
      "info:unpriced_transfer",
    ]);
    expect(reviews[0]!.findings[0]!.facts[0]).toMatchObject({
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
  const { reviews } = await reviewPendingProposals({
    read: chain.read,
    multisigPda: chain.multisigPda,
    policy,
  });
  return reviews[0]!;
}
const someone = () => Keypair.generate().publicKey;

describe("config proposals", () => {
  it("lowering the threshold is critical, raising it is info", async () => {
    const lowered = await reviewConfig([{ __kind: "ChangeThreshold", newThreshold: 1 }]);
    expect(kinds(lowered)).toEqual(["critical:threshold_lowered"]);
    expect(lowered.findings[0]!.facts.map((f) => [f.value, f.source.endpoint])).toEqual([
      ["2", "rpc:multisig"],
      ["1", "rpc:config_transaction"],
    ]);
    expect(kinds(await reviewConfig([{ __kind: "ChangeThreshold", newThreshold: 3 }]))).toEqual([
      "info:threshold_raised",
    ]);
  });

  it("adding a member with Vote or Execute is critical, Initiate only is info", async () => {
    const withExecute = {
      key: someone(),
      permissions: Permissions.fromPermissions([Permission.Initiate, Permission.Execute]),
    };
    const review = await reviewConfig([{ __kind: "AddMember", newMember: withExecute }]);
    expect(kinds(review)).toEqual(["critical:member_added_with_vote_or_execute"]);
    expect(review.findings[0]!.message).toContain("Initiate, Execute");
    const initiateOnly = {
      key: someone(),
      permissions: Permissions.fromPermissions([Permission.Initiate]),
    };
    expect(kinds(await reviewConfig([{ __kind: "AddMember", newMember: initiateOnly }]))).toEqual([
      "info:member_added",
    ]);
  });

  it("removing a member is medium", async () => {
    expect(kinds(await reviewConfig([{ __kind: "RemoveMember", oldMember: someone() }]))).toEqual([
      "medium:member_removed",
    ]);
  });

  it("reducing the time lock is critical, raising it is info", async () => {
    expect(kinds(await reviewConfig([{ __kind: "SetTimeLock", newTimeLock: 0 }]))).toEqual([
      "critical:time_lock_reduced",
    ]);
    expect(kinds(await reviewConfig([{ __kind: "SetTimeLock", newTimeLock: 120 }]))).toEqual([
      "info:time_lock_changed",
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
    const review = await reviewConfig([
      { __kind: "SetTimeLock", newTimeLock: 120 },
      { __kind: "ChangeThreshold", newThreshold: 1 },
    ]);
    expect(kinds(review)).toEqual(["critical:threshold_lowered", "info:time_lock_changed"]);
  });
});
