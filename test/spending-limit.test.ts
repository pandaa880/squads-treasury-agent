import { describe, expect, it } from "vitest";
import { type AccountInfo, Keypair, type PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import * as multisig from "@sqds/multisig";
import {
  addSpendingLimitAction,
  availableNow,
  buildAddSpendingLimitProposal,
  buildSpendingLimitUse,
  chooseRoute,
  approversNeeded,
  executeConfigInstruction,
  limitMismatches,
  readSpendingLimit,
  toSpendingLimitState,
  type SpendingLimitConfig,
  type SpendingLimitState,
  type TransferIntent,
} from "../src/squads/spending-limit.ts";

const { Period } = multisig.types;
const {
  SpendingLimit,
  configTransactionCreateStruct,
  spendingLimitUseStruct,
  proposalCreateStruct,
} = multisig.generated;

const DAY = 86_400n;
const multisigPda = Keypair.generate().publicKey;
const agent = Keypair.generate().publicKey;
const member = Keypair.generate().publicKey;
const createKey = Keypair.generate().publicKey;
const usdc = Keypair.generate().publicKey;
const jup = Keypair.generate().publicKey;
const [vault0] = multisig.getVaultPda({ multisigPda, index: 0 });
const [vault1] = multisig.getVaultPda({ multisigPda, index: 1 });
const [limitPda] = multisig.getSpendingLimitPda({ multisigPda, createKey });

const CAP = 2_000_000_000n; // 2,000 tUSDC at 6 decimals
const LAST_RESET = 1_800_000_000n;

function limit(overrides: Partial<SpendingLimitState> = {}): SpendingLimitState {
  return {
    address: limitPda,
    multisig: multisigPda,
    vaultIndex: 1,
    mint: usdc,
    amount: CAP,
    remainingAmount: CAP,
    lastReset: LAST_RESET,
    period: "Day",
    members: [agent],
    destinations: [vault0],
    ...overrides,
  };
}

function topUp(overrides: Partial<TransferIntent> = {}): TransferIntent {
  return {
    mint: usdc.toBase58(),
    decimals: 6,
    amount: 500_000_000n,
    fromVault: 1,
    toVault: 0,
    ...overrides,
  };
}

const ctx = { multisigPda, agent, nowSeconds: LAST_RESET + 60n, transfersBlocked: false };

describe("addSpendingLimitAction", () => {
  it("caps one mint per day from one vault, agent as only member, counterpart vault as only destination", () => {
    const action = addSpendingLimitAction({
      multisigPda,
      createKey,
      vaultIndex: 1,
      destinationVaultIndex: 0,
      mint: usdc,
      amount: CAP,
      agent,
    });
    // oxlint-disable-next-line no-underscore-dangle -- SDK discriminant field
    if (action.__kind !== "AddSpendingLimit") throw new Error("expected AddSpendingLimit");
    expect(action.createKey.equals(createKey)).toBe(true);
    expect(action.vaultIndex).toBe(1);
    expect(action.mint.equals(usdc)).toBe(true);
    expect(BigInt(action.amount.toString())).toBe(CAP);
    expect(action.period).toBe(Period.Day);
    expect(action.members.map((k) => k.toBase58())).toEqual([agent.toBase58()]);
    expect(action.destinations.map((k) => k.toBase58())).toEqual([vault0.toBase58()]);
  });

  it.each([0n, -1n, BigInt(Number.MAX_SAFE_INTEGER) + 1n])("rejects cap %s", (amount) => {
    expect(() =>
      addSpendingLimitAction({
        multisigPda,
        createKey,
        vaultIndex: 1,
        destinationVaultIndex: 0,
        mint: usdc,
        amount,
        agent,
      }),
    ).toThrow(/cap/);
  });

  it.each([256, -1, 1.5])("rejects vault index %s", (vaultIndex) => {
    expect(() =>
      addSpendingLimitAction({
        multisigPda,
        createKey,
        vaultIndex,
        destinationVaultIndex: 0,
        mint: usdc,
        amount: CAP,
        agent,
      }),
    ).toThrow(/0\.\.255/);
  });

  it("rejects a destination equal to the source vault", () => {
    expect(() =>
      addSpendingLimitAction({
        multisigPda,
        createKey,
        vaultIndex: 1,
        destinationVaultIndex: 1,
        mint: usdc,
        amount: CAP,
        agent,
      }),
    ).toThrow(/differ/);
  });
});

describe("buildAddSpendingLimitProposal", () => {
  const { instructions, spendingLimitPda } = buildAddSpendingLimitProposal({
    multisigPda,
    transactionIndex: 7n,
    creator: member,
    limit: {
      multisigPda,
      createKey,
      vaultIndex: 1,
      destinationVaultIndex: 0,
      mint: usdc,
      amount: CAP,
      agent,
    },
    memo: "add limit",
  });

  it("creates the config transaction then its proposal at the same index", () => {
    expect(instructions).toHaveLength(2);
    const [createIx, proposalIx] = instructions as [
      (typeof instructions)[0],
      (typeof instructions)[0],
    ];
    const [txPda] = multisig.getTransactionPda({ multisigPda, index: 7n });
    const [proposalPda] = multisig.getProposalPda({ multisigPda, transactionIndex: 7n });
    expect(createIx.keys.some((k) => k.pubkey.equals(txPda))).toBe(true);
    expect(proposalIx.keys.some((k) => k.pubkey.equals(proposalPda))).toBe(true);

    const [decoded] = configTransactionCreateStruct.deserialize(createIx.data);
    expect(decoded.args.actions).toHaveLength(1);
    const action = decoded.args.actions[0]!;
    // oxlint-disable-next-line no-underscore-dangle -- SDK discriminant field
    if (action.__kind !== "AddSpendingLimit") throw new Error("expected AddSpendingLimit");
    expect(BigInt(action.amount.toString())).toBe(CAP);
    expect(action.period).toBe(Period.Day);
    expect(decoded.args.memo).toBe("add limit");

    const [p] = proposalCreateStruct.deserialize(proposalIx.data);
    expect(BigInt(p.args.transactionIndex.toString())).toBe(7n);
  });

  it("returns the PDA the limit will live at", () => {
    expect(spendingLimitPda.equals(limitPda)).toBe(true);
  });

  it("needs only the creator's signature", () => {
    const signers = instructions.flatMap((ix) => ix.keys.filter((k) => k.isSigner));
    expect(signers.every((k) => k.pubkey.equals(member))).toBe(true);
  });
});

describe("executeConfigInstruction", () => {
  it("passes the new spending limit and a member rent payer", () => {
    const ix = executeConfigInstruction({
      multisigPda,
      transactionIndex: 7n,
      member,
      spendingLimitPda: limitPda,
    });
    const limitKey = ix.keys.find((k) => k.pubkey.equals(limitPda));
    expect(limitKey?.isWritable).toBe(true);
    const signers = ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58());
    expect(signers).toEqual([member.toBase58(), member.toBase58()]);
    expect(signers).not.toContain(agent.toBase58());
  });
});

describe("toSpendingLimitState", () => {
  it("maps the on-chain account to bigint state", () => {
    const account = SpendingLimit.fromArgs({
      multisig: multisigPda,
      createKey,
      vaultIndex: 1,
      mint: usdc,
      amount: Number(CAP),
      period: Period.Day,
      remainingAmount: 1_500_000_000,
      lastReset: Number(LAST_RESET),
      bump: 255,
      members: [agent],
      destinations: [vault0],
    });
    const [decoded] = SpendingLimit.deserialize(account.serialize()[0]);
    const state = toSpendingLimitState(limitPda, decoded);
    expect(state.amount).toBe(CAP);
    expect(state.remainingAmount).toBe(1_500_000_000n);
    expect(state.lastReset).toBe(LAST_RESET);
    expect(state.period).toBe("Day");
    expect(state.vaultIndex).toBe(1);
    expect(state.address.equals(limitPda)).toBe(true);
  });
});

function serializedLimit(): Buffer {
  const account = SpendingLimit.fromArgs({
    multisig: multisigPda,
    createKey,
    vaultIndex: 1,
    mint: usdc,
    amount: Number(CAP),
    period: Period.Day,
    remainingAmount: 7,
    lastReset: Number(LAST_RESET),
    bump: 255,
    members: [agent],
    destinations: [vault0],
  });
  return account.serialize()[0];
}

function fakeConnection(info: AccountInfo<Buffer> | null) {
  return { getAccountInfo: async () => info };
}

function limitAccountInfo(owner: PublicKey): AccountInfo<Buffer> {
  return {
    data: serializedLimit(),
    owner,
    lamports: 1,
    executable: false,
  };
}

describe("readSpendingLimit", () => {
  it("reads a Squads-owned account", async () => {
    const state = await readSpendingLimit(
      fakeConnection(limitAccountInfo(multisig.PROGRAM_ID)),
      limitPda,
    );
    expect(state?.remainingAmount).toBe(7n);
  });

  it("returns null when the account does not exist", async () => {
    expect(await readSpendingLimit(fakeConnection(null), limitPda)).toBeNull();
  });

  it("rejects an account owned by another program", async () => {
    const fake = limitAccountInfo(Keypair.generate().publicKey);
    await expect(readSpendingLimit(fakeConnection(fake), limitPda)).rejects.toThrow(/Squads/);
  });
});

describe("limitMismatches", () => {
  const expected: SpendingLimitConfig = {
    multisigPda,
    createKey,
    vaultIndex: 1,
    destinationVaultIndex: 0,
    mint: usdc,
    amount: CAP,
    agent,
  };

  it("is empty for the limit the members meant", () => {
    expect(limitMismatches(limit(), expected)).toEqual([]);
  });

  it("lists every difference, including a different cap", () => {
    const other = limit({ amount: CAP + 1n, mint: jup, members: [agent, member], period: "Week" });
    expect(limitMismatches(other, expected)).toEqual([
      "mint",
      "members",
      "period",
      `cap (on-chain ${CAP + 1n}, wanted ${CAP})`,
    ]);
  });

  it("flags extra destinations and another multisig", () => {
    const other = limit({ destinations: [vault0, vault1], multisig: Keypair.generate().publicKey });
    expect(limitMismatches(other, expected)).toEqual(["multisig", "destinations"]);
  });
});

describe("approversNeeded", () => {
  const [a, b, c] = [member, agent, createKey];

  it("asks the first members who have not approved yet, up to the threshold", () => {
    expect(approversNeeded(2, [a, b, c], [])).toEqual([a, b]);
    expect(approversNeeded(2, [a, b, c], [a])).toEqual([b]);
    expect(approversNeeded(2, [a, b, c], [a, c])).toEqual([]);
  });

  it("throws when there are not enough member keys", () => {
    expect(() => approversNeeded(3, [a, b], [])).toThrow(/threshold 3/);
  });
});

describe("availableNow (mirrors the program's reset)", () => {
  const spent = limit({ remainingAmount: 100n });

  it("is the remaining amount within the period", () => {
    expect(availableNow(spent, LAST_RESET + DAY - 1n)).toBe(100n);
  });

  it("does not reset at exactly one period (the program needs strictly more)", () => {
    expect(availableNow(spent, LAST_RESET + DAY)).toBe(100n);
  });

  it("resets to the full cap after one period", () => {
    expect(availableNow(spent, LAST_RESET + DAY + 1n)).toBe(CAP);
  });

  it("resets after several periods too", () => {
    expect(availableNow(spent, LAST_RESET + 10n * DAY)).toBe(CAP);
  });

  it("never resets a one-time limit", () => {
    expect(
      availableNow(limit({ remainingAmount: 1n, period: "OneTime" }), LAST_RESET + 99n * DAY),
    ).toBe(1n);
  });

  it("uses 30 days for a monthly limit", () => {
    const monthly = limit({ remainingAmount: 1n, period: "Month" });
    expect(availableNow(monthly, LAST_RESET + 30n * DAY)).toBe(1n);
    expect(availableNow(monthly, LAST_RESET + 30n * DAY + 1n)).toBe(CAP);
  });

  it("does not reset when the clock is behind lastReset", () => {
    expect(availableNow(spent, LAST_RESET - 10n * DAY)).toBe(100n);
  });

  it("uses 7 days for a weekly limit", () => {
    const weekly = limit({ remainingAmount: 1n, period: "Week" });
    expect(availableNow(weekly, LAST_RESET + 7n * DAY)).toBe(1n);
    expect(availableNow(weekly, LAST_RESET + 7n * DAY + 1n)).toBe(CAP);
  });
});

describe("chooseRoute", () => {
  it.each<
    [string, Partial<TransferIntent>, Partial<SpendingLimitState>, Partial<typeof ctx>, string]
  >([
    ["small top-up within the cap", {}, {}, {}, "spending_limit"],
    ["exact cap", { amount: CAP }, {}, {}, "spending_limit"],
    ["one over the cap", { amount: CAP + 1n }, {}, {}, "over_cap"],
    ["over what is left today", {}, { remainingAmount: 499_999_999n }, {}, "over_cap"],
    [
      "spent today, but the period reset",
      {},
      { remainingAmount: 0n },
      { nowSeconds: LAST_RESET + DAY + 1n },
      "spending_limit",
    ],
    [
      "spent, exactly one period later",
      {},
      { remainingAmount: 0n },
      { nowSeconds: LAST_RESET + DAY },
      "over_cap",
    ],
    ["source equals destination", { fromVault: 1, toVault: 1 }, {}, {}, "wrong_vault"],
    ["vault index outside u8", { toVault: 256 }, {}, {}, "wrong_vault"],
    ["negative vault index", { toVault: -1 }, {}, {}, "wrong_vault"],
    ["decimals outside u8", { decimals: 256 }, {}, {}, "invalid_decimals"],
    ["fractional decimals", { decimals: 1.5 }, {}, {}, "invalid_decimals"],
    ["wrong mint (volatile token)", { mint: jup.toBase58() }, {}, {}, "wrong_mint"],
    [
      "wrong direction (volatility move 0 → 1)",
      { fromVault: 0, toVault: 1 },
      {},
      {},
      "wrong_vault",
    ],
    ["destination not allowed by the limit", { toVault: 2 }, {}, {}, "destination_not_allowed"],
    ["limit with no destination list", {}, { destinations: [] }, {}, "destination_not_allowed"],
    ["agent is not a limit member", {}, { members: [member] }, {}, "agent_not_member"],
    [
      "limit of another multisig",
      {},
      { multisig: Keypair.generate().publicKey },
      {},
      "wrong_multisig",
    ],
    ["data blocked (stale or missing)", {}, {}, { transfersBlocked: true }, "transfers_blocked"],
    ["zero amount", { amount: 0n }, {}, {}, "invalid_amount"],
  ])("%s", (_name, t, l, c, expected) => {
    const decision = chooseRoute(topUp(t), limit(l), { ...ctx, ...c });
    if (expected === "spending_limit") {
      expect(decision).toEqual({ route: "spending_limit" });
    } else {
      expect(decision).toEqual({ route: "proposal", reason: expected });
    }
  });

  it("falls back to a proposal when no limit is set", () => {
    expect(chooseRoute(topUp(), null, ctx)).toEqual({ route: "proposal", reason: "no_limit" });
  });

  it("refuses amounts the SDK cannot pass exactly (above Number.MAX_SAFE_INTEGER)", () => {
    const huge = BigInt(Number.MAX_SAFE_INTEGER) + 1n;
    const big = limit({ amount: huge * 2n, remainingAmount: huge * 2n });
    expect(chooseRoute(topUp({ amount: huge }), big, ctx)).toEqual({
      route: "proposal",
      reason: "invalid_amount",
    });
  });

  it("accepts a transfer remedy shaped like the policy engine's", () => {
    const remedy = {
      kind: "transfer" as const,
      breach: "operating_runway" as const,
      symbol: "tUSDC",
      valueMicroUsd: 500_000_000n,
      ...topUp(),
    };
    expect(chooseRoute(remedy, limit(), ctx).route).toBe("spending_limit");
  });
});

describe("buildSpendingLimitUse", () => {
  const ix = buildSpendingLimitUse({
    multisigPda,
    agent,
    limit: limit(),
    transfer: topUp(),
    memo: "runway top-up",
  });

  it("encodes amount, decimals and memo", () => {
    const [decoded] = spendingLimitUseStruct.deserialize(ix.data);
    expect(BigInt(decoded.args.amount.toString())).toBe(500_000_000n);
    expect(decoded.args.decimals).toBe(6);
    expect(decoded.args.memo).toBe("runway top-up");
  });

  it("moves from the limit's vault token account to the allowlisted vault's token account", () => {
    const keys = ix.keys.map((k) => k.pubkey.toBase58());
    expect(keys[0]).toBe(multisigPda.toBase58());
    expect(keys[1]).toBe(agent.toBase58());
    expect(keys[2]).toBe(limitPda.toBase58());
    expect(keys[3]).toBe(vault1.toBase58());
    expect(keys[4]).toBe(vault0.toBase58());
    expect(keys[6]).toBe(usdc.toBase58());
    expect(keys[7]).toBe(getAssociatedTokenAddressSync(usdc, vault1, true).toBase58());
    expect(keys[8]).toBe(getAssociatedTokenAddressSync(usdc, vault0, true).toBase58());
    expect(keys[9]).toBe(TOKEN_PROGRAM_ID.toBase58());
  });

  it("is signed by the agent alone: no Vote or Execute needed", () => {
    const signers = ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58());
    expect(signers).toEqual([agent.toBase58()]);
  });

  it("defaults to no reset, and uses the given cluster time across a reset", () => {
    const spent = limit({ remainingAmount: 0n });
    expect(() =>
      buildSpendingLimitUse({ multisigPda, agent, limit: spent, transfer: topUp() }),
    ).toThrow(/over_cap/);
    expect(() =>
      buildSpendingLimitUse({
        multisigPda,
        agent,
        limit: spent,
        transfer: topUp(),
        nowSeconds: LAST_RESET + DAY + 1n,
      }),
    ).not.toThrow();
  });

  it("refuses a transfer the route check would send to a proposal", () => {
    expect(() =>
      buildSpendingLimitUse({
        multisigPda,
        agent,
        limit: limit(),
        transfer: topUp({ amount: CAP + 1n }),
      }),
    ).toThrow(/over_cap/);
    expect(() =>
      buildSpendingLimitUse({
        multisigPda,
        agent,
        limit: limit(),
        transfer: topUp({ mint: jup.toBase58() }),
      }),
    ).toThrow(/wrong_mint/);
  });
});
