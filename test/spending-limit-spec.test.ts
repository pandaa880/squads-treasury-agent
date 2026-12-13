// Spec-based adversarial tests for the spending limit (AGENTS.md invariants 1, 3, 5, 8,
// docs/adr/0001-agent-permissions.md, docs/architecture.md "Spending limit", PR #9 reviews).
// Written from the spec, not the code. Fakes only: no network.
import { describe, expect, it } from "vitest";
import { type AccountInfo, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import {
  addSpendingLimitAction,
  availableNow,
  buildSpendingLimitUse,
  chooseRoute,
  limitMismatches,
  readConfigTransaction,
  readSpendingLimit,
  resumeProblems,
  type ConfigProposal,
  type SpendingLimitConfig,
  type SpendingLimitState,
  type TransferIntent,
} from "../src/squads/spending-limit.ts";
import {
  assertDevnet,
  DEVNET_GENESIS_HASH,
  parseClockUnixTimestamp,
} from "../src/solana/cluster.ts";

const { Period } = multisig.types;
const { SpendingLimit } = multisig.generated;

const DAY = 86_400n;
const WEEK = 604_800n;
const MONTH = 2_592_000n;
const U64_MAX = 2n ** 64n - 1n;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const multisigPda = Keypair.generate().publicKey;
const agent = Keypair.generate().publicKey;
const otherMember = Keypair.generate().publicKey;
const createKey = Keypair.generate().publicKey;
const usdc = Keypair.generate().publicKey;
const otherMint = Keypair.generate().publicKey;
const [vault0] = multisig.getVaultPda({ multisigPda, index: 0 });
const [vault1] = multisig.getVaultPda({ multisigPda, index: 1 });
const [vault2] = multisig.getVaultPda({ multisigPda, index: 2 });
const [limitPda] = multisig.getSpendingLimitPda({ multisigPda, createKey });

const CAP = 2_000_000_000n;
const LAST_RESET = 1_800_000_000n;

function limit(o: Partial<SpendingLimitState> = {}): SpendingLimitState {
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
    ...o,
  };
}

function move(o: Partial<TransferIntent> = {}): TransferIntent {
  return {
    mint: usdc.toBase58(),
    decimals: 6,
    amount: 500_000_000n,
    fromVault: 1,
    toVault: 0,
    ...o,
  };
}

const ctx = { multisigPda, agent, nowSeconds: LAST_RESET + 60n, transfersBlocked: false };
const config: SpendingLimitConfig = {
  multisigPda,
  createKey,
  vaultIndex: 1,
  destinationVaultIndex: 0,
  mint: usdc,
  amount: CAP,
  agent,
};

const route = (t: TransferIntent, l: SpendingLimitState | null, c = ctx) => chooseRoute(t, l, c);

describe("chooseRoute: gaps in the existing coverage", () => {
  it.each<[string, TransferIntent, SpendingLimitState]>([
    [
      "destination vault of another multisig",
      move(),
      limit({
        destinations: [
          multisig.getVaultPda({ multisigPda: Keypair.generate().publicKey, index: 0 })[0],
        ],
      }),
    ],
    ["negative amount", move({ amount: -(2n ** 70n) }), limit()],
    [
      "amount above u64",
      move({ amount: U64_MAX + 1n }),
      limit({ amount: U64_MAX, remainingAmount: U64_MAX }),
    ],
    [
      "amount u64 max (not a safe JS number)",
      move({ amount: U64_MAX }),
      limit({ amount: U64_MAX, remainingAmount: U64_MAX }),
    ],
    ["mint with a trailing space", move({ mint: `${usdc.toBase58()} ` }), limit()],
    ["malformed mint string", move({ mint: "not-base58-!!" }), limit()],
    ["empty mint", move({ mint: "" }), limit()],
    ["NaN vault", move({ toVault: Number.NaN }), limit()],
    ["Infinity source vault", move({ fromVault: Number.POSITIVE_INFINITY }), limit()],
    ["NaN decimals", move({ decimals: Number.NaN }), limit()],
    [
      "OneTime limit used up, far future",
      move({ amount: 1n }),
      limit({ period: "OneTime", remainingAmount: 0n }),
    ],
  ])("%s never uses the limit (and never throws)", (_n, t, l) => {
    const c = { ...ctx, nowSeconds: LAST_RESET + 10n ** 9n };
    expect(() => route(t, l, c)).not.toThrow();
    expect(route(t, l, c).route).toBe("proposal");
  });

  it("exactly one day after lastReset has not reset; one second later has (route level)", () => {
    const spent = limit({ remainingAmount: 0n });
    expect(route(move({ amount: 1n }), spent, { ...ctx, nowSeconds: LAST_RESET + DAY }).route).toBe(
      "proposal",
    );
    expect(
      route(move({ amount: CAP }), spent, { ...ctx, nowSeconds: LAST_RESET + DAY + 1n }).route,
    ).toBe("spending_limit");
    expect(
      route(move({ amount: CAP + 1n }), spent, { ...ctx, nowSeconds: LAST_RESET + DAY + 1n }).route,
    ).toBe("proposal");
  });

  it("remaining above the cap never makes more than the cap available after a reset", () => {
    expect(
      availableNow(limit({ remainingAmount: CAP * 3n }), LAST_RESET + DAY + 1n),
    ).toBeLessThanOrEqual(CAP);
  });

  it("bigint maths past 2^53 for the reset boundary", () => {
    const far = 2n ** 60n;
    const l = limit({ lastReset: far, remainingAmount: 0n });
    expect([availableNow(l, far + DAY), availableNow(l, far + DAY + 1n)]).toEqual([0n, CAP]);
  });

  it("fuzz: spending_limit is never chosen unless every program precondition holds", () => {
    let seed = 123456789;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    const pick = <T>(xs: readonly T[]): T => xs[rnd(xs.length)]!;
    const secsOf: Record<string, bigint | null> = {
      Day: DAY,
      Week: WEEK,
      Month: MONTH,
      OneTime: null,
    };
    for (let i = 0; i < 4000; i++) {
      const l = limit({
        period: pick(["Day", "Week", "Month", "OneTime"] as const),
        vaultIndex: pick([0, 1, 2]),
        mint: pick([usdc, otherMint]),
        amount: pick([0n, 1n, 100n, CAP]),
        remainingAmount: pick([0n, 1n, 100n, CAP, CAP * 2n]),
        lastReset: pick([0n, LAST_RESET]),
        members: pick([[agent], [otherMember], [], [otherMember, agent]]),
        destinations: pick([[vault0], [vault1], [vault2], [], [vault0, vault2]]),
        multisig: pick([multisigPda, otherMember]),
      });
      const t = move({
        mint: pick([usdc, otherMint]).toBase58(),
        amount: pick([-1n, 0n, 1n, 100n, 101n, CAP, CAP + 1n, U64_MAX + 1n]),
        fromVault: pick([0, 1, 2, 256]),
        toVault: pick([0, 1, 2, 256]),
        decimals: pick([6, 0, 256]),
      });
      const c = {
        ...ctx,
        nowSeconds: pick([
          LAST_RESET - 1n,
          LAST_RESET + DAY,
          LAST_RESET + DAY + 1n,
          LAST_RESET + MONTH + 1n,
        ]),
        transfersBlocked: rnd(10) === 0,
      };
      const secs = secsOf[l.period];
      const left =
        secs !== null && c.nowSeconds - l.lastReset > secs ? l.amount : l.remainingAmount;
      const dest =
        t.toVault <= 255 ? multisig.getVaultPda({ multisigPda, index: t.toVault })[0] : null;
      const ok =
        !c.transfersBlocked &&
        l.multisig.equals(multisigPda) &&
        l.members.some((m) => m.equals(agent)) &&
        l.mint.toBase58() === t.mint &&
        l.vaultIndex === t.fromVault &&
        dest !== null &&
        l.destinations.some((d) => d.equals(dest)) &&
        t.amount > 0n &&
        t.amount <= MAX_SAFE &&
        t.amount <= left &&
        t.decimals <= 255;
      if (route(t, l, c).route === "spending_limit") expect(ok, `case ${i}`).toBe(true);
    }
  });
});

describe("buildSpendingLimitUse refuses what chooseRoute sends to a proposal", () => {
  it.each<[string, Partial<Parameters<typeof buildSpendingLimitUse>[0]>]>([
    [
      "amount above MAX_SAFE_INTEGER",
      {
        transfer: move({ amount: MAX_SAFE + 1n }),
        limit: limit({ amount: U64_MAX, remainingAmount: U64_MAX }),
      },
    ],
    ["no destinations", { limit: limit({ destinations: [] }) }],
    [
      "OneTime exhausted, far future",
      {
        limit: limit({ period: "OneTime", remainingAmount: 0n }),
        nowSeconds: LAST_RESET + 10n ** 9n,
      },
    ],
    ["exhausted limit, no clock (strictest)", { limit: limit({ remainingAmount: 0n }) }],
  ])("%s", (_n, o) => {
    expect(() =>
      buildSpendingLimitUse({ multisigPda, agent, limit: limit(), transfer: move(), ...o }),
    ).toThrow();
  });
});

describe("addSpendingLimitAction: gaps", () => {
  it.each<[string, Partial<SpendingLimitConfig>]>([
    ["cap u64 max", { amount: U64_MAX }],
    ["cap 2^200", { amount: 2n ** 200n }],
    ["NaN source vault", { vaultIndex: Number.NaN }],
    ["Infinity destination vault", { destinationVaultIndex: Number.POSITIVE_INFINITY }],
  ])("rejects %s", (_n, o) => {
    expect(() => addSpendingLimitAction({ ...config, ...o })).toThrow();
  });

  it("accepts exactly Number.MAX_SAFE_INTEGER", () => {
    expect(() => addSpendingLimitAction({ ...config, amount: MAX_SAFE })).not.toThrow();
  });
});

function limitData(): Buffer {
  return SpendingLimit.fromArgs({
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
  }).serialize()[0];
}
const info = (data: Buffer, owner: PublicKey = multisig.PROGRAM_ID): AccountInfo<Buffer> => ({
  data,
  owner,
  lamports: 1,
  executable: false,
});
const conn = (i: AccountInfo<Buffer> | null) => ({ getAccountInfo: async () => i });

describe("account reads reject lookalikes", () => {
  it.each<[string, PublicKey]>([
    ["the System program", SystemProgram.programId],
    ["the default key", PublicKey.default],
  ])("readSpendingLimit rejects perfect data owned by %s", async (_n, owner) => {
    await expect(readSpendingLimit(conn(info(limitData(), owner)), limitPda)).rejects.toThrow();
  });

  it("readSpendingLimit rejects a flipped byte in any of the 8 discriminator bytes", async () => {
    for (let i = 0; i < 8; i++) {
      const d = Buffer.from(limitData());
      d[i] = d[i]! ^ 0xff;
      await expect(readSpendingLimit(conn(info(d)), limitPda), `byte ${i}`).rejects.toThrow();
    }
  });

  it.each<[string, Buffer]>([
    ["empty", Buffer.alloc(0)],
    ["zeroed", Buffer.alloc(200)],
    ["truncated", limitData().subarray(0, 20)],
  ])("readSpendingLimit rejects Squads-owned %s data", async (_n, data) => {
    await expect(readSpendingLimit(conn(info(data)), limitPda)).rejects.toThrow();
  });

  it.each<[string, Buffer]>([
    ["a spending-limit account", limitData()],
    ["empty data", Buffer.alloc(0)],
    ["zeroed data", Buffer.alloc(100)],
  ])("readConfigTransaction is null for %s at the address", async (_n, data) => {
    expect(await readConfigTransaction(conn(info(data)), limitPda)).toBeNull();
  });
});

describe("limitMismatches: gaps", () => {
  it.each<[string, Partial<SpendingLimitState>]>([
    ["another mint", { mint: otherMint }],
    ["another source vault", { vaultIndex: 2 }],
    ["no destinations (any)", { destinations: [] }],
    ["an extra member", { members: [agent, otherMember] }],
    ["no members", { members: [] }],
    ["Week period", { period: "Week" }],
    ["OneTime period", { period: "OneTime" }],
    ["smaller cap", { amount: CAP - 1n }],
  ])("flags %s", (_n, o) => {
    expect(limitMismatches(limit(o), config).length).toBeGreaterThan(0);
  });
});

describe("resumeProblems: gaps", () => {
  const ours: ConfigProposal = {
    multisig: multisigPda,
    index: 5n,
    actions: [addSpendingLimitAction(config)],
  };
  const base = {
    index: 5n,
    staleTransactionIndex: 4n,
    transaction: ours as ConfigProposal | null,
    status: "Active" as string | null,
    expected: config,
  };
  const withAction = (a: unknown): ConfigProposal => ({
    ...ours,
    actions: [a as ConfigProposal["actions"][number]],
  });
  const mutated = (o: Record<string, unknown>) =>
    withAction({ ...addSpendingLimitAction(config), ...o });

  it.each(["Cancelled", "Draft", "Executing", "active", "", "Active "])(
    "refuses status %j",
    (status) => {
      expect(resumeProblems({ ...base, status }).length).toBeGreaterThan(0);
    },
  );

  it.each<[string, bigint]>([
    ["index below stale", 9n],
    ["stale 0 and index 0", 0n],
  ])("refuses stale index (%s)", (_n, stale) => {
    const index = stale === 0n ? 0n : 5n;
    expect(
      resumeProblems({
        ...base,
        index,
        staleTransactionIndex: stale,
        transaction: { ...ours, index },
      }).length,
    ).toBeGreaterThan(0);
  });

  it.each<[string, ConfigProposal]>([
    ["zero actions", { ...ours, actions: [] }],
    [
      "our action plus a ChangeThreshold",
      { ...ours, actions: [...ours.actions, { __kind: "ChangeThreshold", newThreshold: 1 }] },
    ],
    ["another mint", withAction(addSpendingLimitAction({ ...config, mint: otherMint }))],
    ["another source vault", withAction(addSpendingLimitAction({ ...config, vaultIndex: 2 }))],
    ["a smaller cap", withAction(addSpendingLimitAction({ ...config, amount: CAP - 1n }))],
    ["a Week period", mutated({ period: Period.Week })],
    ["a OneTime period", mutated({ period: Period.OneTime })],
    ["no destinations (any destination)", mutated({ destinations: [] })],
    ["an extra destination", mutated({ destinations: [vault0, vault2] })],
    ["an extra member", mutated({ members: [agent, otherMember] })],
    ["no members", mutated({ members: [] })],
  ])("refuses a proposal with %s", (_n, transaction) => {
    expect(resumeProblems({ ...base, transaction }).length).toBeGreaterThan(0);
  });
});

describe("devnet guard and clock: gaps", () => {
  it.each([
    ["testnet", "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY"],
    ["empty", ""],
    ["devnet with a trailing space", `${DEVNET_GENESIS_HASH} `],
    ["devnet lower-cased", DEVNET_GENESIS_HASH.toLowerCase()],
    ["devnet prefix only", DEVNET_GENESIS_HASH.slice(0, 20)],
  ])("refuses %s", async (_n, hash) => {
    await expect(assertDevnet({ getGenesisHash: async () => hash })).rejects.toThrow();
  });

  it("fails closed when the RPC errors", async () => {
    await expect(
      assertDevnet({
        getGenesisHash: async () => {
          throw new Error("rpc down");
        },
      }),
    ).rejects.toThrow();
  });

  it("parses the timestamp from a Uint8Array view with a non-zero byteOffset", () => {
    const backing = new Uint8Array(100);
    const c = Buffer.alloc(40);
    c.writeBigInt64LE(1_800_000_321n, 32);
    backing.set(c, 17);
    expect(parseClockUnixTimestamp(new Uint8Array(backing.buffer, 17, 40))).toBe(1_800_000_321n);
  });
});
