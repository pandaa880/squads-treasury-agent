import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import {
  MAX_TIME_LOCK_SECONDS,
  buildSetTimeLockProposal,
  setTimeLockAction,
  timeLockResumeProblems,
} from "../src/squads/time-lock.ts";
import type { ConfigProposal } from "../src/squads/spending-limit.ts";

const { configTransactionCreateStruct, proposalCreateStruct } = multisig.generated;

const multisigPda = Keypair.generate().publicKey;
const member = Keypair.generate().publicKey;
const SECONDS = 60;

describe("setTimeLockAction", () => {
  it("builds a SetTimeLock action", () => {
    expect(setTimeLockAction(SECONDS)).toEqual({ __kind: "SetTimeLock", newTimeLock: SECONDS });
  });

  it("accepts the maximum", () => {
    expect(MAX_TIME_LOCK_SECONDS).toBe(7_776_000);
    expect(setTimeLockAction(MAX_TIME_LOCK_SECONDS).newTimeLock).toBe(MAX_TIME_LOCK_SECONDS);
  });

  it.each<[string, number]>([
    ["zero", 0],
    ["negative", -1],
    ["a fraction", 1.5],
    ["NaN", Number.NaN],
    ["above the maximum", MAX_TIME_LOCK_SECONDS + 1],
  ])("rejects %s", (_name, seconds) => {
    expect(() => setTimeLockAction(seconds)).toThrow();
  });
});

describe("buildSetTimeLockProposal", () => {
  const instructions = buildSetTimeLockProposal({
    multisigPda,
    transactionIndex: 9n,
    creator: member,
    seconds: SECONDS,
    memo: "set time lock",
  });

  it("returns a config transaction and a proposal, both for the Squads program", () => {
    expect(instructions).toHaveLength(2);
    for (const ix of instructions) expect(ix.programId.equals(multisig.PROGRAM_ID)).toBe(true);
  });

  it("creates exactly one SetTimeLock action at the given index", () => {
    const [createIx, proposalIx] = instructions as [
      (typeof instructions)[0],
      (typeof instructions)[0],
    ];
    const expected = multisig.instructions.configTransactionCreate({
      multisigPda,
      transactionIndex: 9n,
      creator: member,
      actions: [{ __kind: "SetTimeLock", newTimeLock: SECONDS }],
      memo: "set time lock",
    });
    expect(createIx.data.equals(expected.data)).toBe(true);
    expect(createIx.keys).toEqual(expected.keys);

    const [decoded] = configTransactionCreateStruct.deserialize(createIx.data);
    expect(decoded.args.actions).toHaveLength(1);

    const [p] = proposalCreateStruct.deserialize(proposalIx.data);
    expect(BigInt(p.args.transactionIndex.toString())).toBe(9n);
  });
});

describe("timeLockResumeProblems (only resume our own open SetTimeLock proposal)", () => {
  const ours: ConfigProposal = {
    multisig: multisigPda,
    index: 5n,
    actions: [{ __kind: "SetTimeLock", newTimeLock: SECONDS }],
  };
  const base: Parameters<typeof timeLockResumeProblems>[0] = {
    index: 5n,
    staleTransactionIndex: 4n,
    transaction: ours,
    status: "Active",
    multisigPda,
    seconds: SECONDS,
  };

  it.each(["Active", "Approved"])("accepts our %s proposal", (status) => {
    expect(timeLockResumeProblems({ ...base, status })).toEqual([]);
  });

  it.each<[string, Partial<typeof base>]>([
    ["stale", { staleTransactionIndex: 5n }],
    ["a missing config transaction", { transaction: null }],
    ["another multisig", { transaction: { ...ours, multisig: member } }],
    ["another index", { transaction: { ...ours, index: 6n } }],
    ["no action", { transaction: { ...ours, actions: [] } }],
    ["an extra action", { transaction: { ...ours, actions: [...ours.actions, ...ours.actions] } }],
    [
      "another action kind",
      { transaction: { ...ours, actions: [{ __kind: "ChangeThreshold", newThreshold: 1 }] } },
    ],
    [
      "another number of seconds",
      { transaction: { ...ours, actions: [{ __kind: "SetTimeLock", newTimeLock: SECONDS + 1 }] } },
    ],
    ["an Executed status", { status: "Executed" }],
    ["a Rejected status", { status: "Rejected" }],
    ["a Cancelled status", { status: "Cancelled" }],
    ["no proposal", { status: null }],
  ])("refuses %s", (_name, override) => {
    expect(timeLockResumeProblems({ ...base, ...override }).length).toBeGreaterThan(0);
  });
});
