import { describe, expect, it, vi } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import type { Plan, Transfer } from "../src/policy/types.ts";
import { act, type Sender } from "../src/runner/act.ts";
import { ALERT_OPTION_ID, PLAN_OPTION_ID } from "../src/runner/adapt.ts";
import { type OpenProposal, transferKey } from "../src/runner/idempotency.ts";
import type { SpendingLimitState } from "../src/squads/spending-limit.ts";

const multisigPda = Keypair.generate().publicKey;
const agent = Keypair.generate().publicKey;
const usdc = Keypair.generate().publicKey;
const vault = (index: number): PublicKey => multisig.getVaultPda({ multisigPda, index })[0];

const runway: Transfer = {
  kind: "transfer",
  breach: "operating_runway",
  symbol: "tUSDC",
  mint: usdc.toBase58(),
  decimals: 6,
  amount: 1_000_000_000n, // 1,000 tUSDC
  fromVault: 1,
  toVault: 0,
  valueMicroUsd: 1_000_000_000n,
};
const volatility: Transfer = {
  ...runway,
  breach: "operating_volatility",
  symbol: "tJUP",
  mint: Keypair.generate().publicKey.toBase58(),
  fromVault: 0,
  toVault: 1,
};

function cover(index: bigint, t: Transfer, amount: bigint, clean = true): OpenProposal {
  return { index, clean, amounts: new Map([[transferKey(t), amount]]) };
}

function plan(transfers: Transfer[], transfersBlocked = false): Plan {
  return { breaches: [], remedies: transfers, transfersBlocked, evaluatedAt: "t" };
}

const limit: SpendingLimitState = {
  address: Keypair.generate().publicKey,
  multisig: multisigPda,
  vaultIndex: 1,
  mint: usdc,
  amount: 2_000_000_000n,
  remainingAmount: 2_000_000_000n,
  lastReset: 0n,
  period: "Day",
  members: [agent],
  destinations: [vault(0)],
};

function fakeSender(): Sender & {
  propose: ReturnType<typeof vi.fn>;
  spend: ReturnType<typeof vi.fn>;
} {
  return {
    propose: vi.fn(async () => ({ index: 9n, signature: "sig-propose" })),
    spend: vi.fn(async () => "sig-spend"),
  };
}

function run(overrides: Partial<Parameters<typeof act>[0]> = {}) {
  const sender = fakeSender();
  const result = act({
    allowedVaults: [0, 1],
    plan: plan([runway, volatility]),
    result: { choice: PLAN_OPTION_ID },
    open: [],
    limit,
    route: { multisigPda, agent, nowSeconds: 10n },
    dryRun: false,
    sender,
    ...overrides,
  });
  return { sender: (overrides.sender as ReturnType<typeof fakeSender>) ?? sender, result };
}

describe("act", () => {
  it("routes the runway top-up to the spending limit and the volatility move to a proposal", async () => {
    const { sender, result } = run();
    const out = await result;
    expect(out.map((a) => a.kind)).toEqual(["spent", "proposed"]);
    expect(sender.spend).toHaveBeenCalledWith(
      runway,
      limit,
      "treasury-agent operating_runway " + transferKey(runway),
    );
    expect(sender.propose).toHaveBeenCalledTimes(1);
    expect(sender.propose.mock.calls[0]![0]).toBe(volatility);
  });

  it("proposes when no limit exists on chain", async () => {
    const { sender, result } = run({ limit: null });
    expect((await result).map((a) => a.kind)).toEqual(["proposed", "proposed"]);
    expect(sender.spend).not.toHaveBeenCalled();
  });

  it("proposes when the amount is over what the limit has left", async () => {
    const { sender, result } = run({ limit: { ...limit, remainingAmount: 1n } });
    expect((await result).map((a) => a.kind)).toEqual(["proposed", "proposed"]);
    expect(sender.spend).not.toHaveBeenCalled();
  });

  // Option C: the model can add a human check, never remove a remedy.
  it("still proposes every planned transfer when the model recommends alerts only", async () => {
    const { sender, result } = run({ result: { choice: ALERT_OPTION_ID } });
    expect((await result).map((a) => a.kind)).toEqual(["proposed", "proposed"]);
    expect(sender.propose).toHaveBeenCalledTimes(2);
    // Never the spending limit: a transfer the model doubts waits for the members' vote.
    expect(sender.spend).not.toHaveBeenCalled();
  });

  it("names the model's review as the reason on a dry run", async () => {
    const { result } = run({ result: { choice: ALERT_OPTION_ID }, dryRun: true });
    expect(await result).toMatchObject([
      { kind: "dry_run", route: "proposal", reason: "model_review" },
      { kind: "dry_run", route: "proposal", reason: "model_review" },
    ]);
  });

  it("sends nothing when the plan is blocked, whatever the choice", async () => {
    const { sender, result } = run({ plan: plan([runway], true) });
    expect(await result).toEqual([]);
    expect(sender.propose).not.toHaveBeenCalled();
    expect(sender.spend).not.toHaveBeenCalled();
  });

  it("skips a transfer an open proposal already covers", async () => {
    const open = [cover(4n, volatility, volatility.amount)];
    const { sender, result } = run({ open, limit: null, plan: plan([volatility]) });
    expect(await result).toMatchObject([{ kind: "already_proposed", index: 4n }]);
    expect(sender.propose).not.toHaveBeenCalled();
  });

  it("reports the covering proposal's own amount, not today's re-computed plan", async () => {
    // Price moved: the plan now wants 1,000 tUSDC, the open proposal moves 973 (within tolerance).
    const open = [cover(27n, runway, 973_000_000n)];
    const { result } = run({ open, limit: null, plan: plan([runway]) });
    const [r] = await result;
    expect(r).toMatchObject({ kind: "already_proposed", index: 27n });
    expect(r!.transfer.amount).toBe(973_000_000n);
    expect(r!.transfer.valueMicroUsd).toBe(973_000_000n);
  });

  it("proposes only the shortfall past a partial proposal, and ignores an unclean one", async () => {
    const open = [cover(2n, volatility, 1n), cover(3n, volatility, volatility.amount, false)];
    const { sender, result } = run({ open, limit: null, plan: plan([volatility]) });
    expect(await result).toMatchObject([{ kind: "proposed", counted: [2n], ignored: [3n] }]);
    expect(sender.propose).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sender.propose).mock.calls[0]![0].amount).toBe(volatility.amount - 1n);
  });

  it("lowers what the limit has left after each spend in the same run", async () => {
    const second = { ...runway, amount: 1_500_000_000n }; // 1,000 + 1,500 > 2,000 cap
    const sender = fakeSender();
    const out = await run({ plan: plan([runway, second]), sender }).result;
    expect(out.map((a) => a.kind)).toEqual(["spent", "proposed"]);
    expect(sender.spend).toHaveBeenCalledTimes(1);
  });

  it("lowers the limit by the shortfall spent, not the planned amount", async () => {
    const open = [cover(2n, runway, 500_000_000n)]; // 500 of 1,000 already proposed
    const second = { ...runway, breach: "operating_volatility" as const, amount: 1_500_000_000n };
    const sender = fakeSender();
    const out = await run({ open, plan: plan([runway, second]), sender }).result;
    // 500 + 1,500 fits the 2,000 cap; counting the planned 1,000 would push the second to a proposal.
    expect(out.map((a) => a.kind)).toEqual(["spent", "spent"]);
  });

  it("builds routes but sends nothing on a dry run", async () => {
    const { sender, result } = run({ dryRun: true });
    expect(await result).toMatchObject([
      { kind: "dry_run", route: "spending_limit" },
      { kind: "dry_run", route: "proposal", reason: "wrong_mint" },
    ]);
    expect(sender.propose).not.toHaveBeenCalled();
    expect(sender.spend).not.toHaveBeenCalled();
  });

  it("records a failed send and carries on", async () => {
    const sender = fakeSender();
    sender.spend.mockRejectedValueOnce(new Error("RPC down"));
    const out = await run({ sender }).result;
    expect(out.map((a) => a.kind)).toEqual(["failed", "proposed"]);
    expect(out[0]).toMatchObject({ error: "RPC down", route: "spending_limit" });
  });
});
