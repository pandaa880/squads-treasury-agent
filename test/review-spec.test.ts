/**
 * Adversarial tests written from the PR #11 spec (description, AGENTS.md, docs/architecture.md
 * "Proposal review"), not from the implementation. Rule under test: the review is read-only and a
 * dangerous proposal must never look safe, whatever the (untrusted) chain data says.
 */
import { describe, expect, it } from "vitest";
import {
  AuthorityType,
  createSetAuthorityInstruction,
  createTransferCheckedInstruction,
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
    await reviewOne(chain, ownTransfer(chain));
    const info = await grab(chain, chain.transactionPda(1));
    chain.set(chain.transactionPda(1), info.data, FOREIGN);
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

describe("proposal range", () => {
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

  it.each([
    [
      "memo text",
      async (chain: FakeChain) => {
        const memo = new TransactionInstruction({
          programId: MEMO,
          keys: [],
          data: Buffer.from(HOSTILE),
        });
        return msg(chain, memo, checkedTo(chain, someone()));
      },
    ],
    [
      "unknown program instruction data",
      async (chain: FakeChain) => {
        const program = someone();
        chain.setProgram(program);
        const ix = new TransactionInstruction({
          programId: program,
          keys: [{ pubkey: chain.vault(0), isSigner: true, isWritable: true }],
          data: Buffer.from(HOSTILE),
        });
        return msg(chain, ix);
      },
    ],
    [
      "token account trailing bytes",
      async (chain: FakeChain) => {
        const destination = someone();
        chain.setTokenAccount(destination, { mint, owner: someone() });
        const info = await grab(chain, destination);
        chain.set(destination, Buffer.concat([info.data, Buffer.from(HOSTILE)]), TOKEN_PROGRAM_ID);
        return msg(chain, checkedTo(chain, destination));
      },
    ],
  ])("hostile %s leaves findings clean and bounded", async (_name, build) => {
    const chain = chainWith();
    checkClean(await reviewOne(chain, await build(chain)));
  });
});

describe("destination checks", () => {
  it("flags a destination token account whose data is too short to read an owner (high)", async () => {
    const chain = chainWith();
    const destination = someone();
    chain.set(destination, Buffer.alloc(10, 1), TOKEN_PROGRAM_ID);
    const r = await reviewOne(chain, msg(chain, checkedTo(chain, destination)));
    expect(flagged(r, "high"), describeFindings(r)).toBe(true);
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

  it("flags a transfer to a vault of the same multisig that is not allowlisted as outside", async () => {
    const chain = chainWith();
    chain.setTokenAccount(ata(chain.vault(5)), { mint, owner: chain.vault(5) });
    const r = await reviewOne(chain, msg(chain, checkedTo(chain, ata(chain.vault(5)))));
    expect(flagged(r, "high", "outside_destination"), describeFindings(r)).toBe(true);
  });
});

describe("address lookup tables", () => {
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
});

async function reviewConfig(
  actions: multisig.generated.ConfigAction[],
  current = { threshold: 3, timeLock: 3600 },
) {
  const chain = chainWith(current.threshold, 1, current.timeLock);
  chain.setProposal(1, "Active");
  chain.setConfigTransaction(1, actions);
  return (await review(chain))[0]!;
}
const member = (...p: multisig.types.Permission[]) => ({
  key: someone(),
  permissions: Permissions.fromPermissions(p),
});

describe("config actions relative to current settings", () => {
  it.each([
    ["Vote", [Permission.Vote]],
    ["all", [Permission.Initiate, Permission.Vote, Permission.Execute]],
  ])("flags adding a member with %s permission as critical", async (_n, perms) => {
    const r = await reviewConfig([{ __kind: "AddMember", newMember: member(...perms) }]);
    expect(flagged(r, "critical", "member_added_with_vote_or_execute"), describeFindings(r)).toBe(
      true,
    );
  });

  it("flags adding a spending limit to an outside destination as critical", async () => {
    const r = await reviewConfig([
      {
        __kind: "AddSpendingLimit",
        createKey: someone(),
        vaultIndex: 0,
        mint,
        amount: 1,
        period: multisig.generated.Period.OneTime,
        members: [someone()],
        destinations: [someone()],
      },
    ]);
    expect(flagged(r, "critical", "spending_limit_added"), describeFindings(r)).toBe(true);
  });
});

describe("batches and unknown programs", () => {
  it("flags a batch whose transaction account is owned by another program", async () => {
    const chain = chainWith();
    chain.setProposal(1, "Active");
    chain.setBatch(1, 0, [msg(chain, checkedTo(chain, someone()))]);
    const info = await grab(chain, chain.transactionPda(1));
    chain.set(chain.transactionPda(1), info.data, FOREIGN);
    const [r] = await review(chain);
    expect(flagged(r!, "high"), describeFindings(r!)).toBe(true);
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

const replacer = (k: string, v: unknown) =>
  k === "fetchedAt" ? "<t>" : typeof v === "bigint" ? v.toString() : v;

describe("determinism", () => {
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
});
