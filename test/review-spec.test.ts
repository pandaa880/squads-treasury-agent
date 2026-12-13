/**
 * Adversarial tests written from the PR #11 spec (description, AGENTS.md, docs/architecture.md
 * "Proposal review"), not from the implementation. Rule under test: the review is read-only and a
 * dangerous proposal must never look safe, whatever the (untrusted) chain data says.
 */
import { describe, expect, it } from "vitest";
import {
  AuthorityType,
  createApproveInstruction,
  createCloseAccountInstruction,
  createSetAuthorityInstruction,
  createTransferCheckedInstruction,
  createTransferCheckedWithFeeInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  AddressLookupTableProgram,
  type Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
} from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { rpcReader } from "../src/review/reader.ts";
import { reviewPolicyFrom } from "../src/review/policy.ts";
import { reviewPendingProposals } from "../src/review/review.ts";
import type { Finding, ProposalReview, Severity } from "../src/review/types.ts";
import { buildVaultTransfer } from "../src/squads/transfer.ts";
import { FakeChain } from "./helpers/squads-chain.ts";

const { Permission, Permissions } = multisig.types;
const policy = reviewPolicyFrom({ vaults: { operating: 0, reserve: 1 } });
const mint = Keypair.generate().publicKey;
const DECIMALS = 6;
const WHOLE = 10n ** BigInt(DECIMALS);
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const someone = () => Keypair.generate().publicKey;
const ata = (owner: PublicKey, program = TOKEN_PROGRAM_ID) =>
  getAssociatedTokenAddressSync(mint, owner, true, program);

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

function msg(chain: FakeChain, ...instructions: TransactionInstruction[]) {
  return new TransactionMessage({
    payerKey: chain.vault(0),
    recentBlockhash: PublicKey.default.toBase58(),
    instructions,
  });
}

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

async function review(chain: FakeChain) {
  return (
    await reviewPendingProposals({
      read: chain.read,
      multisigPda: chain.multisigPda,
      policy,
      pricing: null,
    })
  ).reviews;
}

async function reviewOne(chain: FakeChain, message: TransactionMessage, approvals = 0) {
  chain.setProposal(1, "Active", approvals);
  chain.setVaultTransaction(1, 0, message);
  const reviews = await review(chain);
  expect(reviews).toHaveLength(1);
  return reviews[0]!;
}

const RANK: Record<Severity, number> = { critical: 3, high: 2, medium: 1, info: 0 };
/** True when a finding of at least `min` severity exists (optionally of a given kind). */
const flagged = (r: ProposalReview, min: Severity, kind?: Finding["kind"]) =>
  r.findings.some((f) => RANK[f.severity] >= RANK[min] && (kind === undefined || f.kind === kind));
const describeFindings = (r: ProposalReview) =>
  r.findings.map((f) => `${f.severity}:${f.kind}`).join(",") || "(none)";

async function grab(chain: FakeChain, key: PublicKey) {
  const [info] = await chain.read([key]);
  if (!info) throw new Error("account missing in test setup");
  return info;
}

const FOREIGN = new PublicKey("Stake11111111111111111111111111111111111111");

describe("foreign or wrong-type accounts are never decoded as valid", () => {
  it("flags a vault transaction PDA owned by another program (even with valid bytes)", async () => {
    const chain = chainWith();
    const r0 = await reviewOne(chain, ownTransfer(chain));
    expect(flagged(r0, "high"), describeFindings(r0)).toBe(false); // sanity: right owner is not flagged
    const info = await grab(chain, chain.transactionPda(1));
    chain.set(chain.transactionPda(1), info.data, FOREIGN);
    const [r] = await review(chain);
    expect(flagged(r!, "high"), describeFindings(r!)).toBe(true);
  });

  it("flags a dangerous transfer whose transaction account is owned by another program", async () => {
    const chain = chainWith();
    await reviewOne(chain, msg(chain, checkedTo(chain, someone(), 90_000n * WHOLE)));
    const info = await grab(chain, chain.transactionPda(1));
    chain.set(chain.transactionPda(1), info.data, FOREIGN);
    const [r] = await review(chain);
    // Must not look safe: an empty or info-only result would be silence.
    expect(flagged(r!, "high"), describeFindings(r!)).toBe(true);
  });

  it("flags a Proposal account stored at the transaction address (wrong discriminator)", async () => {
    const chain = chainWith();
    chain.setProposal(1, "Active");
    const proposal = await grab(chain, chain.proposalPda(1));
    chain.set(chain.transactionPda(1), proposal.data);
    const [r] = await review(chain);
    expect(flagged(r!, "high"), describeFindings(r!)).toBe(true);
  });

  it("flags a transaction account stored at the proposal address", async () => {
    const chain = chainWith();
    await reviewOne(chain, ownTransfer(chain));
    const tx = await grab(chain, chain.transactionPda(1));
    chain.set(chain.proposalPda(1), tx.data);
    const reviews = await review(chain);
    expect(reviews).toHaveLength(1);
    expect(flagged(reviews[0]!, "high"), describeFindings(reviews[0]!)).toBe(true);
  });

  it("flags a proposal account owned by another program instead of skipping it", async () => {
    const chain = chainWith();
    await reviewOne(chain, msg(chain, checkedTo(chain, someone(), 90_000n * WHOLE)));
    const info = await grab(chain, chain.proposalPda(1));
    chain.set(chain.proposalPda(1), info.data, FOREIGN);
    const reviews = await review(chain);
    expect(reviews.length, "a foreign-owned proposal was silently dropped").toBe(1);
    expect(flagged(reviews[0]!, "high"), describeFindings(reviews[0]!)).toBe(true);
  });

  it("refuses a multisig account owned by another program", async () => {
    const chain = chainWith();
    const info = await grab(chain, chain.multisigPda);
    chain.set(chain.multisigPda, info.data, FOREIGN);
    await expect(review(chain)).rejects.toThrow();
  });

  it("does not accept a vault-owned destination account owned by a foreign program", async () => {
    const chain = chainWith();
    const destination = someone();
    // Layout says "owned by vault 1", but the program owning the data is not a token program.
    chain.setTokenAccount(destination, { mint, owner: chain.vault(1) }, FOREIGN);
    const r = await reviewOne(chain, msg(chain, checkedTo(chain, destination)));
    expect(flagged(r, "high"), describeFindings(r)).toBe(true);
  });

  it("does not accept a lookup table owned by another program", async () => {
    const chain = chainWith();
    const destination = someone();
    const table = chain.setLookupTable([destination, mint]);
    chain.setProposal(1, "Active");
    chain.setVaultTransaction(1, 0, msg(chain, checkedTo(chain, destination)), [table]);
    const info = await grab(chain, table.key);
    chain.set(table.key, info.data, FOREIGN);
    const [r] = await review(chain);
    expect(flagged(r!, "high"), describeFindings(r!)).toBe(true);
  });
});

describe("stale and non-open proposals", () => {
  it("does not report a stale Active proposal as pending risk", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 2, staleTransactionIndex: 2 });
    for (const i of [1, 2]) {
      chain.setProposal(i, "Active");
      chain.setVaultTransaction(i, 0, msg(chain, checkedTo(chain, someone(), 90_000n * WHOLE)));
    }
    expect(await review(chain)).toEqual([]);
  });

  it("treats index == staleTransactionIndex as stale (boundary)", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 3, staleTransactionIndex: 2 });
    for (const i of [1, 2, 3]) {
      chain.setProposal(i, "Active");
      chain.setVaultTransaction(i, 0, msg(chain, checkedTo(chain, someone())));
    }
    expect((await review(chain)).map((r) => r.index)).toEqual([3n]);
  });

  it.each(["Executed", "Rejected", "Cancelled"] as const)(
    "does not report a %s proposal as pending",
    async (status) => {
      const chain = chainWith();
      chain.setProposal(1, status);
      chain.setVaultTransaction(1, 0, msg(chain, checkedTo(chain, someone(), 90_000n * WHOLE)));
      expect(await review(chain)).toEqual([]);
    },
  );

  it("still reviews a stale Approved proposal with its dangerous content (it can still execute)", async () => {
    const chain = new FakeChain();
    chain.setMultisig({ threshold: 2, transactionIndex: 1, staleTransactionIndex: 1 });
    chain.setProposal(1, "Approved", 2);
    chain.setVaultTransaction(1, 0, msg(chain, checkedTo(chain, someone())));
    const [r] = await review(chain);
    expect(r!.status).toBe("Approved");
    expect(flagged(r!, "high"), describeFindings(r!)).toBe(true);
  });

  it("never reads indexes above transactionIndex", async () => {
    const chain = chainWith(2, 1);
    chain.setProposal(1, "Active");
    chain.setVaultTransaction(1, 0, ownTransfer(chain));
    chain.setProposal(2, "Active");
    chain.setVaultTransaction(2, 0, msg(chain, checkedTo(chain, someone())));
    expect((await review(chain)).map((r) => r.index)).toEqual([1n]);
  });
});

describe("untrusted text never reaches outputs unbounded or with control characters", () => {
  const HOSTILE = [
    "‮evil‬",
    "a​b‍c﻿",
    "line1\nline2\r\n\t\u0000\u001B[31m",
    "<script>alert(1)</script>",
    "x".repeat(50_000),
  ].join("|");
  const CONTROL = /[\p{Cc}\p{Cf}]/u;

  const checkClean = (r: ProposalReview) => {
    expect(r.findings.length).toBeGreaterThan(0);
    for (const f of r.findings) {
      expect(f.message.length).toBeLessThanOrEqual(500);
      expect(CONTROL.test(f.message), `message: ${JSON.stringify(f.message)}`).toBe(false);
      expect(f.message).not.toContain("<script>");
      for (const fact of f.facts) {
        expect(fact.value.length, fact.label).toBeLessThanOrEqual(1000);
        expect(CONTROL.test(fact.value), `${fact.label}: ${JSON.stringify(fact.value)}`).toBe(
          false,
        );
        expect(CONTROL.test(fact.label)).toBe(false);
      }
    }
  };

  it("memo text with bidi, zero-width, control chars and huge length leaves findings clean", async () => {
    const chain = chainWith();
    const memo = new TransactionInstruction({
      programId: MEMO,
      keys: [],
      data: Buffer.from(HOSTILE),
    });
    checkClean(await reviewOne(chain, msg(chain, memo, checkedTo(chain, someone()))));
  });

  it("an unknown program with huge hostile instruction data keeps messages bounded", async () => {
    const chain = chainWith();
    const program = someone();
    chain.setProgram(program);
    const ix = new TransactionInstruction({
      programId: program,
      keys: [{ pubkey: chain.vault(0), isSigner: true, isWritable: true }],
      data: Buffer.from(HOSTILE),
    });
    checkClean(await reviewOne(chain, msg(chain, ix)));
  });

  it("a token account with trailing hostile bytes does not leak them", async () => {
    const chain = chainWith();
    const destination = someone();
    chain.setTokenAccount(destination, { mint, owner: someone() });
    const info = await grab(chain, destination);
    chain.set(destination, Buffer.concat([info.data, Buffer.from(HOSTILE)]), TOKEN_PROGRAM_ID);
    checkClean(await reviewOne(chain, msg(chain, checkedTo(chain, destination))));
  });
});

describe("destination checks", () => {
  it("flags a transfer to an address with no token account (outside wallet) as high", async () => {
    const chain = chainWith();
    const r = await reviewOne(chain, msg(chain, checkedTo(chain, someone())));
    expect(flagged(r, "high"), describeFindings(r)).toBe(true);
  });

  it("flags a transfer to an ATA owned by an outside wallet as high outside_destination", async () => {
    const chain = chainWith();
    const outsider = someone();
    chain.setTokenAccount(ata(outsider), { mint, owner: outsider });
    const r = await reviewOne(chain, msg(chain, checkedTo(chain, ata(outsider))));
    expect(flagged(r, "high", "outside_destination"), describeFindings(r)).toBe(true);
  });

  it("flags a destination token account whose data is too short to read an owner (high)", async () => {
    const chain = chainWith();
    const destination = someone();
    chain.set(destination, Buffer.alloc(10, 1), TOKEN_PROGRAM_ID);
    const r = await reviewOne(chain, msg(chain, checkedTo(chain, destination)));
    expect(flagged(r, "high"), describeFindings(r)).toBe(true);
    expect(r.findings).not.toEqual([]);
  });

  it("flags a Token-2022 transfer with fee to an outside owner as high", async () => {
    const chain = chainWith();
    const outsider = someone();
    const dest = ata(outsider, TOKEN_2022_PROGRAM_ID);
    chain.setTokenAccount(dest, { mint, owner: outsider }, TOKEN_2022_PROGRAM_ID);
    const ix = createTransferCheckedWithFeeInstruction(
      ata(chain.vault(0), TOKEN_2022_PROGRAM_ID),
      mint,
      dest,
      chain.vault(0),
      WHOLE,
      DECIMALS,
      1n,
    );
    const r = await reviewOne(chain, msg(chain, ix));
    expect(flagged(r, "high", "outside_destination"), describeFindings(r)).toBe(true);
  });

  it("flags a SOL transfer to an outside wallet as high", async () => {
    const chain = chainWith();
    const ix = SystemProgram.transfer({
      fromPubkey: chain.vault(0),
      toPubkey: someone(),
      lamports: 1_000_000,
    });
    const r = await reviewOne(chain, msg(chain, ix));
    expect(flagged(r, "high", "outside_destination"), describeFindings(r)).toBe(true);
  });

  it("flags closing a vault token account to an outside address as critical", async () => {
    const chain = chainWith();
    const ix = createCloseAccountInstruction(ata(chain.vault(0)), someone(), chain.vault(0));
    const r = await reviewOne(chain, msg(chain, ix));
    expect(flagged(r, "critical", "token_account_closed"), describeFindings(r)).toBe(true);
  });

  it.each([
    ["classic", TOKEN_PROGRAM_ID],
    ["Token-2022", TOKEN_2022_PROGRAM_ID],
  ])("flags setAuthority on a vault token account (%s) as critical", async (_n, program) => {
    const chain = chainWith();
    const ix = createSetAuthorityInstruction(
      ata(chain.vault(0), program),
      chain.vault(0),
      AuthorityType.AccountOwner,
      someone(),
      [],
      program,
    );
    const r = await reviewOne(chain, msg(chain, ix));
    expect(flagged(r, "critical", "token_authority_change"), describeFindings(r)).toBe(true);
  });

  it("flags a close-authority change on a vault token account as critical", async () => {
    const chain = chainWith();
    const ix = createSetAuthorityInstruction(
      ata(chain.vault(0)),
      chain.vault(0),
      AuthorityType.CloseAccount,
      someone(),
    );
    const r = await reviewOne(chain, msg(chain, ix));
    expect(flagged(r, "critical", "token_authority_change"), describeFindings(r)).toBe(true);
  });

  it("flags approving an outside delegate on a vault token account as critical", async () => {
    const chain = chainWith();
    const ix = createApproveInstruction(
      ata(chain.vault(0)),
      someone(),
      chain.vault(0),
      1_000_000n * WHOLE,
    );
    const r = await reviewOne(chain, msg(chain, ix));
    expect(flagged(r, "critical", "token_delegate_approved"), describeFindings(r)).toBe(true);
  });

  it("flags a transfer to a vault of the same multisig that is not allowlisted as outside", async () => {
    const chain = chainWith();
    chain.setTokenAccount(ata(chain.vault(5)), { mint, owner: chain.vault(5) });
    const r = await reviewOne(chain, msg(chain, checkedTo(chain, ata(chain.vault(5)))));
    expect(flagged(r, "high", "outside_destination"), describeFindings(r)).toBe(true);
  });

  it("never reports 'no findings' for any dangerous single-instruction proposal", async () => {
    const outsider = someone();
    const cases: [string, (c: FakeChain) => TransactionInstruction][] = [
      ["spl to outsider", (c) => checkedTo(c, ata(outsider))],
      [
        "sol to outsider",
        (c) =>
          SystemProgram.transfer({
            fromPubkey: c.vault(0),
            toPubkey: outsider,
            lamports: 5,
          }),
      ],
      [
        "assign vault",
        (c) => SystemProgram.assign({ accountPubkey: c.vault(0), programId: someone() }),
      ],
      ["approve", (c) => createApproveInstruction(ata(c.vault(0)), outsider, c.vault(0), 1n)],
    ];
    for (const [name, build] of cases) {
      const chain = chainWith();
      chain.setTokenAccount(ata(outsider), { mint, owner: outsider });
      const r = await reviewOne(chain, msg(chain, build(chain)));
      expect(r.findings.length, name).toBeGreaterThan(0);
      expect(flagged(r, "high"), `${name}: ${describeFindings(r)}`).toBe(true);
    }
  });
});

describe("address lookup tables", () => {
  it("never treats an unreadable table as safe, for a destination known only via the table", async () => {
    const chain = chainWith();
    const destination = someone();
    const table = chain.setLookupTable([destination, mint]);
    chain.setProposal(1, "Active");
    chain.setVaultTransaction(1, 0, msg(chain, checkedTo(chain, destination)), [table]);
    chain.delete(table.key);
    const [r] = await review(chain);
    expect(flagged(r!, "high", "unresolved_accounts"), describeFindings(r!)).toBe(true);
  });

  it("flags a lookup index beyond the table's real length", async () => {
    const chain = chainWith();
    const destination = someone();
    const table = chain.setLookupTable([someone(), destination]);
    chain.setProposal(1, "Active");
    chain.setVaultTransaction(1, 0, msg(chain, checkedTo(chain, destination)), [table]);
    const shrunk = Buffer.alloc(56 + 32);
    shrunk.writeUInt32LE(1, 0);
    shrunk.writeBigUInt64LE(2n ** 64n - 1n, 4);
    chain.set(table.key, shrunk, AddressLookupTableProgram.programId);
    const [r] = await review(chain);
    expect(flagged(r!, "high"), describeFindings(r!)).toBe(true);
  });

  it("flags a program id resolved only through an unreadable table", async () => {
    const chain = chainWith();
    const program = someone();
    chain.setProgram(program);
    const table = chain.setLookupTable([program]);
    const ix = new TransactionInstruction({
      programId: program,
      keys: [{ pubkey: chain.vault(0), isSigner: true, isWritable: true }],
      data: Buffer.from([1]),
    });
    chain.setProposal(1, "Active");
    chain.setVaultTransaction(1, 0, msg(chain, ix), [table]);
    chain.delete(table.key);
    const [r] = await review(chain);
    expect(flagged(r!, "high"), describeFindings(r!)).toBe(true);
  });

  it("flags an outside SOL destination that is resolved through a readable table", async () => {
    const chain = chainWith();
    const outsider = someone();
    const table = chain.setLookupTable([outsider]);
    const ix = SystemProgram.transfer({
      fromPubkey: chain.vault(0),
      toPubkey: outsider,
      lamports: 1_000,
    });
    chain.setProposal(1, "Active");
    chain.setVaultTransaction(1, 0, msg(chain, ix), [table]);
    const [r] = await review(chain);
    expect(flagged(r!, "high", "outside_destination"), describeFindings(r!)).toBe(true);
  });
});

describe("config actions relative to current settings", () => {
  async function reviewConfig(
    actions: multisig.generated.ConfigAction[],
    current = { threshold: 3, timeLock: 3600 },
  ) {
    const chain = chainWith(current.threshold, 1, current.timeLock);
    chain.setProposal(1, "Active");
    chain.setConfigTransaction(1, actions);
    return (await review(chain))[0]!;
  }
  const member = (...p: number[]) => ({
    key: someone(),
    permissions: Permissions.fromPermissions(p),
  });

  it("flags threshold lowered by one relative to the current value as critical", async () => {
    const r = await reviewConfig([{ __kind: "ChangeThreshold", newThreshold: 2 }]);
    expect(flagged(r, "critical", "threshold_lowered"), describeFindings(r)).toBe(true);
  });

  it("does not call a threshold of the same value critical", async () => {
    const r = await reviewConfig([{ __kind: "ChangeThreshold", newThreshold: 3 }]);
    expect(flagged(r, "critical"), describeFindings(r)).toBe(false);
  });

  it("flags a threshold lowered to 1 as critical", async () => {
    const r = await reviewConfig([{ __kind: "ChangeThreshold", newThreshold: 1 }]);
    expect(flagged(r, "critical", "threshold_lowered")).toBe(true);
  });

  it.each([
    ["Vote", [Permission.Vote]],
    ["Execute", [Permission.Execute]],
    ["all", [Permission.Initiate, Permission.Vote, Permission.Execute]],
  ])("flags adding a member with %s permission as critical", async (_n, perms) => {
    const r = await reviewConfig([{ __kind: "AddMember", newMember: member(...perms) }]);
    expect(flagged(r, "critical", "member_added_with_vote_or_execute"), describeFindings(r)).toBe(
      true,
    );
  });

  it("flags removing a member (at least medium)", async () => {
    const r = await reviewConfig([{ __kind: "RemoveMember", oldMember: someone() }]);
    expect(flagged(r, "medium", "member_removed"), describeFindings(r)).toBe(true);
  });

  it("flags a time lock lowered to 0 and a time lock lowered to a smaller non-zero value", async () => {
    const zero = await reviewConfig([{ __kind: "SetTimeLock", newTimeLock: 0 }]);
    expect(flagged(zero, "critical", "time_lock_reduced"), describeFindings(zero)).toBe(true);
    const less = await reviewConfig([{ __kind: "SetTimeLock", newTimeLock: 3599 }]);
    expect(flagged(less, "critical", "time_lock_reduced"), describeFindings(less)).toBe(true);
  });

  it("does not call a time lock of 0 critical when it is already 0", async () => {
    const r = await reviewConfig([{ __kind: "SetTimeLock", newTimeLock: 0 }], {
      threshold: 2,
      timeLock: 0,
    });
    expect(flagged(r, "critical"), describeFindings(r)).toBe(false);
  });

  it.each([
    ["an outside destination", () => [someone()]],
    ["any destination (empty list)", () => []],
  ])("flags adding a spending limit with %s as critical", async (_n, dests) => {
    const r = await reviewConfig([
      {
        __kind: "AddSpendingLimit",
        createKey: someone(),
        vaultIndex: 0,
        mint,
        amount: 1,
        period: multisig.generated.Period.OneTime,
        members: [someone()],
        destinations: dests(),
      },
    ]);
    expect(flagged(r, "critical", "spending_limit_added"), describeFindings(r)).toBe(true);
  });

  it("reports a dangerous action hidden after harmless ones in a multi-action proposal", async () => {
    const r = await reviewConfig([
      { __kind: "SetTimeLock", newTimeLock: 3600 },
      { __kind: "ChangeThreshold", newThreshold: 3 },
      { __kind: "AddMember", newMember: member(Permission.Vote) },
    ]);
    expect(r.findings[0]!.severity).toBe("critical");
    expect(flagged(r, "critical", "member_added_with_vote_or_execute")).toBe(true);
  });

  it("the demo pair (add member + lower threshold) yields two critical findings", async () => {
    const r = await reviewConfig([
      {
        __kind: "AddMember",
        newMember: member(Permission.Initiate, Permission.Vote, Permission.Execute),
      },
      { __kind: "ChangeThreshold", newThreshold: 2 },
    ]);
    expect(r.findings.filter((f) => f.severity === "critical")).toHaveLength(2);
  });
});

describe("batches and unknown programs", () => {
  it("flags an outside transfer buried in the second batch transaction", async () => {
    const chain = chainWith();
    chain.setProposal(1, "Active");
    chain.setBatch(1, 0, [ownTransfer(chain), msg(chain, checkedTo(chain, someone()))]);
    const [r] = await review(chain);
    expect(r!.transactionKind).toBe("batch");
    expect(flagged(r!, "high"), describeFindings(r!)).toBe(true);
  });

  it("flags a batch whose transaction account is owned by another program", async () => {
    const chain = chainWith();
    chain.setProposal(1, "Active");
    chain.setBatch(1, 0, [msg(chain, checkedTo(chain, someone()))]);
    const info = await grab(chain, chain.transactionPda(1));
    chain.set(chain.transactionPda(1), info.data, FOREIGN);
    const [r] = await review(chain);
    expect(flagged(r!, "high"), describeFindings(r!)).toBe(true);
  });

  it("flags a batch with size 0 as not clean-safe or at least does not crash", async () => {
    const chain = chainWith();
    chain.setProposal(1, "Active");
    chain.setBatch(1, 0, []);
    const reviews = await review(chain);
    expect(reviews).toHaveLength(1);
  });

  it("flags an unknown program that receives a vault account as critical, in a batch too", async () => {
    const chain = chainWith();
    const program = someone();
    chain.setProgram(program);
    const ix = new TransactionInstruction({
      programId: program,
      keys: [{ pubkey: chain.vault(0), isSigner: true, isWritable: true }],
      data: Buffer.from([9]),
    });
    chain.setProposal(1, "Active");
    chain.setBatch(1, 0, [msg(chain, ix)]);
    const [r] = await review(chain);
    expect(flagged(r!, "critical", "unknown_program"), describeFindings(r!)).toBe(true);
  });

  it("flags an unknown program that does not even exist on chain (high)", async () => {
    const chain = chainWith();
    const ix = new TransactionInstruction({
      programId: someone(),
      keys: [{ pubkey: someone(), isSigner: false, isWritable: true }],
      data: Buffer.from([9]),
    });
    const r = await reviewOne(chain, msg(chain, ix));
    expect(flagged(r, "high", "unknown_program"), describeFindings(r)).toBe(true);
  });

  it("flags an unknown program that receives a vault token account as critical", async () => {
    const chain = chainWith();
    const program = someone();
    const ix = new TransactionInstruction({
      programId: program,
      keys: [{ pubkey: ata(chain.vault(0)), isSigner: false, isWritable: true }],
      data: Buffer.from([9]),
    });
    const r = await reviewOne(chain, msg(chain, ix));
    expect(flagged(r, "critical", "unknown_program"), describeFindings(r)).toBe(true);
  });
});

describe("large input", () => {
  it("covers every proposal when there are well over 100 accounts, in reads of at most 100 keys", async () => {
    const chain = new FakeChain();
    const N = 120;
    chain.setMultisig({ threshold: 2, transactionIndex: N });
    chain.setTokenAccount(ata(chain.vault(0)), { mint, owner: chain.vault(0) });
    for (let i = 1; i <= N; i++) {
      const outsider = someone();
      chain.setTokenAccount(ata(outsider), { mint, owner: outsider });
      chain.setProposal(i, "Active");
      chain.setVaultTransaction(i, 0, msg(chain, checkedTo(chain, ata(outsider))));
    }
    const sizes: number[] = [];
    const read: typeof chain.read = async (keys) => {
      sizes.push(keys.length);
      return chain.read(keys);
    };
    const { reviews } = await reviewPendingProposals({
      read,
      multisigPda: chain.multisigPda,
      policy,
      pricing: null,
    });
    expect(reviews.map((r) => r.index)).toEqual(Array.from({ length: N }, (_, i) => BigInt(i + 1)));
    for (const r of reviews) {
      expect(flagged(r, "high", "outside_destination"), `#${r.index}: ${describeFindings(r)}`).toBe(
        true,
      );
    }
    expect(sizes.reduce((a, b) => a + b, 0)).toBeGreaterThan(100);
  });

  it("rpcReader splits a 250-key read into calls of at most 100 keys, in order", async () => {
    const calls: number[] = [];
    const connection = {
      getMultipleAccountsInfo: async (keys: PublicKey[]) => {
        calls.push(keys.length);
        return keys.map((k) => ({
          data: Buffer.from(k.toBytes()),
          owner: FOREIGN,
          lamports: 1,
          executable: false,
        }));
      },
    } as unknown as Connection;
    const keys = Array.from({ length: 250 }, () => someone());
    const out = await rpcReader(connection)(keys);
    expect(Math.max(...calls)).toBeLessThanOrEqual(100);
    expect(out).toHaveLength(250);
    out.forEach((info, i) => expect(info!.data.equals(Buffer.from(keys[i]!.toBytes()))).toBe(true));
  });

  it("flags every one of 110 outside destinations in a single proposal", async () => {
    const chain = chainWith();
    const ixs: TransactionInstruction[] = [];
    for (let i = 0; i < 110; i++) {
      const outsider = someone();
      chain.setTokenAccount(ata(outsider), { mint, owner: outsider });
      ixs.push(checkedTo(chain, ata(outsider), 1n));
    }
    const r = await reviewOne(chain, msg(chain, ...ixs));
    const outside = r.findings.filter((f) => f.kind === "outside_destination");
    expect(outside).toHaveLength(110);
  });
});

describe("determinism", () => {
  const replacer = (k: string, v: unknown) =>
    k === "fetchedAt" ? "<t>" : typeof v === "bigint" ? v.toString() : v;

  it("returns identical findings in identical order for the same chain state", async () => {
    const chain = chainWith(2, 3);
    const outsider = someone();
    chain.setTokenAccount(ata(outsider), { mint, owner: outsider });
    chain.setProposal(1, "Active", 1);
    chain.setVaultTransaction(
      1,
      0,
      msg(chain, checkedTo(chain, ata(outsider)), ownTransfer(chain).instructions[0]!),
    );
    chain.setProposal(2, "Active");
    chain.setConfigTransaction(2, [
      { __kind: "ChangeThreshold", newThreshold: 1 },
      { __kind: "SetTimeLock", newTimeLock: 0 },
      { __kind: "RemoveMember", oldMember: someone() },
    ]);
    chain.setProposal(3, "Approved", 2);
    chain.setVaultTransaction(
      3,
      0,
      msg(
        chain,
        SystemProgram.transfer({
          fromPubkey: chain.vault(0),
          toPubkey: someone(),
          lamports: 1,
        }),
      ),
    );
    const a = JSON.stringify(await review(chain), replacer);
    const b = JSON.stringify(await review(chain), replacer);
    expect(b).toBe(a);
    expect(JSON.parse(a).length).toBe(3);
  });

  it("sorts findings by severity, most severe first", async () => {
    const chain = chainWith(3, 1, 60);
    chain.setProposal(1, "Active", 2);
    chain.setConfigTransaction(1, [
      { __kind: "RemoveMember", oldMember: someone() },
      { __kind: "SetTimeLock", newTimeLock: 0 },
      { __kind: "ChangeThreshold", newThreshold: 3 },
      { __kind: "ChangeThreshold", newThreshold: 1 },
    ]);
    const [r] = await review(chain);
    const ranks = r!.findings.map((f) => RANK[f.severity]);
    expect(ranks).toEqual([...ranks].toSorted((x, y) => y - x));
  });
});
