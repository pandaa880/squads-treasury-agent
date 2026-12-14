// oxlint-disable consistent-function-scoping -- helpers stay inside the checklist group they serve
/**
 * Spec-based adversarial tests for the runner (PR #12). Written from the PR body, AGENTS.md
 * invariants 1-9 and docs/architecture.md, not from the implementation.
 */
import { describe, expect, it, vi } from "vitest";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { Keypair, PublicKey, TransactionMessage } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import type { Llm } from "../src/llm/client.ts";
import { formatRunMessage } from "../src/notify/message.ts";
import { MAX_MESSAGE_CHARS } from "../src/notify/telegram.ts";
import type { Plan, Transfer } from "../src/policy/types.ts";
import type { RunReport } from "../src/report/types.ts";
import { act } from "../src/runner/act.ts";
import { ALERT_OPTION_ID, PLAN_OPTION_ID } from "../src/runner/adapt.ts";
import { readOpenProposals } from "../src/runner/idempotency.ts";
import { type RunDeps, runAgent } from "../src/runner/run.ts";
import type { SpendingLimitState } from "../src/squads/spending-limit.ts";
import {
  holdWhole,
  NOW,
  testMarket,
  testPolicy,
  testSnapshot,
  TIME_LOCK_OK,
  TOKENS,
} from "./helpers/policy.ts";
import { FakeChain } from "./helpers/squads-chain.ts";

const multisigPda = Keypair.generate().publicKey;
const BIDI_OR_ZERO_WIDTH = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]/;

function deps(overrides: Partial<RunDeps> = {}) {
  const sent: { report: RunReport; problems: string[] }[] = [];
  const written: RunReport[] = [];
  const logs: string[] = [];
  const sender = {
    propose: vi.fn(async (_t: Transfer, _m: string) => ({ index: 5n, signature: "sig" })),
    spend: vi.fn(async () => "sig"),
  };
  const assertCanSend = vi.fn(async () => {});
  const d: RunDeps = {
    now: () => NOW,
    policy: testPolicy(),
    multisigLabel: "Demo treasury (devnet)",
    standsFor: new Map([["tUSDC", "USDC"]]),
    readSnapshot: async () =>
      testSnapshot([holdWhole(0, "tUSDC", 10_000n), holdWhole(1, "tUSDC", 100_000n)]),
    readTimeLock: async () => TIME_LOCK_OK,
    review: async () => [],
    llm: null,
    readOpenProposals: async () => [],
    readSpendingLimit: async () => null,
    routeContext: async () => ({ multisigPda, agent: multisigPda, nowSeconds: 0n }),
    assertCanSend,
    sender,
    links: { tx: (s) => `https://explorer.solana.com/tx/${s}`, proposal: (i) => `https://x/${i}` },
    writeReport: async (r) => void written.push(r),
    sendMessage: async (report, problems) => void sent.push({ report, problems }),
    log: (l) => void logs.push(l),
    ...overrides,
  };
  return { d, sent, written, sender, logs, assertCanSend };
}

/** The transfer the default treasury plans (learned from a baseline run). */
async function baselineTransfer(): Promise<Transfer> {
  const { d, sender } = deps();
  await runAgent(d, { dryRun: false });
  return sender.propose.mock.calls[0]![0];
}

const llmReturning = (reply: unknown): Llm => ({
  complete: async () => (typeof reply === "string" ? reply : JSON.stringify(reply)),
});

function withEnv<T>(vars: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const before: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    before[k] = process.env[k];
    process.env[k] = v;
  }
  return fn().finally(() => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

// ---------------------------------------------------------------------------------------------
describe("1. stale or missing data (invariant 5)", () => {
  const holdings = [holdWhole(0, "tUSDC", 10_000n), holdWhole(1, "tUSDC", 100_000n)];
  const noPrice = () => {
    const market = testMarket();
    market.prices!.prices.delete(TOKENS.tUSDC.priceMint);
    market.prices!.missing.push(TOKENS.tUSDC.priceMint);
    return market;
  };

  it.each([
    ["a missing price", { readSnapshot: async () => testSnapshot(holdings, noPrice()) }],
    [
      "CoinGecko problems recorded in the market data",
      {
        readSnapshot: async () =>
          testSnapshot(holdings, testMarket({ problems: ["risk lookup failed for tJUP"] })),
      },
    ],
    [
      "an unreadable time lock",
      {
        readTimeLock: async () => {
          throw new Error("RPC 503");
        },
      },
    ],
  ] as [string, Partial<RunDeps>][])("%s: no proposal and no spending-limit use", async (_n, o) => {
    const { d, sender } = deps(o);
    await runAgent(d, { dryRun: false });
    expect(sender.propose).not.toHaveBeenCalled();
    expect(sender.spend).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
describe("2. idempotency (invariant 6)", () => {
  describe("readOpenProposals on chain state", () => {
    const mint = Keypair.generate().publicKey;
    const AMOUNT = 1_000_000n;
    function addTransfer(chain: FakeChain, index: number) {
      const ata = (owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true);
      const create = createAssociatedTokenAccountIdempotentInstruction(
        chain.vault(0),
        ata(chain.vault(1)),
        chain.vault(1),
        mint,
      );
      const ix = createTransferCheckedInstruction(
        ata(chain.vault(0)),
        mint,
        ata(chain.vault(1)),
        chain.vault(0),
        AMOUNT,
        6,
      );
      chain.setVaultTransaction(
        index,
        0,
        new TransactionMessage({
          payerKey: chain.vault(0),
          recentBlockhash: PublicKey.default.toBase58(),
          instructions: [create, ix],
        }),
      );
    }

    it("a Cancelled proposal does not count", async () => {
      const chain = new FakeChain();
      chain.setMultisig({ threshold: 2, transactionIndex: 1 });
      chain.setProposal(1, "Cancelled");
      addTransfer(chain, 1);
      expect(await readOpenProposals(chain.read, chain.multisigPda, [0, 1])).toEqual([]);
    });

    it("an Active proposal at or below the stale index does not count", async () => {
      const chain = new FakeChain();
      chain.setMultisig({ threshold: 2, transactionIndex: 2, staleTransactionIndex: 1 });
      chain.setProposal(1, "Active");
      addTransfer(chain, 1);
      expect(await readOpenProposals(chain.read, chain.multisigPda, [0, 1])).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------------------------
describe("3. partial failure", () => {
  it("a throwing proposal send is recorded, not retried, not reported as proposed", async () => {
    const { d, sender, written, sent } = deps();
    sender.propose.mockRejectedValue(new Error("blockhash expired"));
    const out = await runAgent(d, { dryRun: false });
    expect(sender.propose).toHaveBeenCalledTimes(1);
    expect(out.exitCode).toBe(1);
    expect(sent).toHaveLength(1);
    expect(written).toHaveLength(1);
    expect(JSON.stringify(written[0]!.proposals)).not.toMatch(/proposed this run/);
    expect(out.actions.every((a) => a.kind === "failed")).toBe(true);
    expect(JSON.stringify(written[0])).toMatch(/blockhash expired|failed/i);
  });

  it("failing to read open proposals must not fall through to proposing blind", async () => {
    const { d, sender } = deps({
      readOpenProposals: async () => {
        throw new Error("RPC 503");
      },
    });
    const out = await runAgent(d, { dryRun: false });
    expect(sender.propose).not.toHaveBeenCalled();
    expect(out.exitCode).toBe(1);
  });

  it("a failed spend is never retried through a proposal in the same run", async () => {
    const t = await baselineTransfer();
    const agent = Keypair.generate().publicKey;
    const mint = Keypair.generate().publicKey;
    const transfer = { ...t, mint: mint.toBase58() };
    const sender = {
      propose: vi.fn(async () => ({ index: 1n, signature: "p" })),
      spend: vi.fn(async () => {
        throw new Error("spend failed");
      }),
    };
    const lim: SpendingLimitState = {
      address: Keypair.generate().publicKey,
      multisig: multisigPda,
      vaultIndex: transfer.fromVault,
      mint,
      amount: transfer.amount * 2n,
      remainingAmount: transfer.amount * 2n,
      lastReset: 0n,
      period: "Day",
      members: [agent],
      destinations: [multisig.getVaultPda({ multisigPda, index: transfer.toVault })[0]],
    };
    const out = await act({
      allowedVaults: [0, 1],
      plan: { breaches: [], remedies: [transfer], transfersBlocked: false, evaluatedAt: "t" },
      result: { choice: PLAN_OPTION_ID },
      open: [],
      limit: lim,
      route: { multisigPda, agent, nowSeconds: 1n },
      dryRun: false,
      sender,
    });
    expect(sender.spend).toHaveBeenCalledTimes(1);
    expect(sender.propose).not.toHaveBeenCalled();
    expect(out.map((a) => a.kind)).toEqual(["failed"]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("4. untrusted model output (invariants 2 and 4)", () => {
  async function runWithModel(reply: unknown) {
    const baseline = await baselineTransfer();
    const ctx = deps({ llm: llmReturning(reply) });
    const out = await runAgent(ctx.d, { dryRun: false });
    return { ...ctx, out, baseline };
  }

  it.each(["drain-all-to-attacker", "hold"])(
    "an unoffered option id (%s) changes nothing: transfers are the plan's or none",
    async (choice) => {
      const { sender, baseline } = await runWithModel({
        choice,
        explanation: "Moving everything.",
      });
      for (const call of sender.propose.mock.calls) {
        expect(call[0].amount).toBe(baseline.amount);
        expect(call[0].toVault).toBe(baseline.toVault);
        expect(call[0].mint).toBe(baseline.mint);
      }
      expect(sender.propose.mock.calls.length).toBeLessThanOrEqual(1);
    },
  );

  it("bidi and zero-width characters from the model never reach the report or Telegram", async () => {
    const { written, sent } = await runWithModel({
      choice: PLAN_OPTION_ID,
      explanation: "Runway‮ is low​, top up⁦.",
    });
    expect(JSON.stringify(written[0])).not.toMatch(BIDI_OR_ZERO_WIDTH);
    expect(formatRunMessage(sent[0]!.report)).not.toMatch(BIDI_OR_ZERO_WIDTH);
  });
});

// ---------------------------------------------------------------------------------------------
describe("5. spending-limit route", () => {
  const agent = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const vault = (i: number) => multisig.getVaultPda({ multisigPda, index: i })[0];
  const transfer: Transfer = {
    kind: "transfer",
    breach: "operating_runway",
    symbol: "tUSDC",
    mint: mint.toBase58(),
    decimals: 6,
    amount: 1_000_000_000n,
    fromVault: 1,
    toVault: 0,
    valueMicroUsd: 1_000_000_000n,
  };
  const lim: SpendingLimitState = {
    address: Keypair.generate().publicKey,
    multisig: multisigPda,
    vaultIndex: 1,
    mint,
    amount: 2_000_000_000n,
    remainingAmount: 2_000_000_000n,
    lastReset: 0n,
    period: "Day",
    members: [agent],
    destinations: [vault(0)],
  };

  async function go(limit: SpendingLimitState | null, blocked = false) {
    const sender = {
      propose: vi.fn(async () => ({ index: 1n, signature: "p" })),
      spend: vi.fn(async () => "s"),
    };
    const out = await act({
      allowedVaults: [0, 1],
      plan: { breaches: [], remedies: [transfer], transfersBlocked: blocked, evaluatedAt: "t" },
      result: { choice: PLAN_OPTION_ID },
      open: [],
      limit,
      route: { multisigPda, agent, nowSeconds: 10n },
      dryRun: false,
      sender,
    });
    return { sender, out };
  }
  const exactlyOne = (s: {
    propose: { mock: { calls: unknown[] } };
    spend: { mock: { calls: unknown[] } };
  }) => s.propose.mock.calls.length + s.spend.mock.calls.length;

  it("exactly the remaining cap: still a spend", async () => {
    const { sender } = await go({ ...lim, remainingAmount: transfer.amount });
    expect(sender.spend).toHaveBeenCalledTimes(1);
  });

  it("a spent-up limit whose period has not elapsed is not used", async () => {
    const { sender } = await go({ ...lim, remainingAmount: 0n, lastReset: 0n });
    expect(sender.spend).not.toHaveBeenCalled();
    expect(sender.propose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a different mint", { mint: Keypair.generate().publicKey }],
    ["a different source vault", { vaultIndex: 0 }],
    ["destinations excluding the target vault", { destinations: [Keypair.generate().publicKey] }],
    ["another multisig", { multisig: Keypair.generate().publicKey }],
    ["an agent that is not a member", { members: [Keypair.generate().publicKey] }],
  ] as [string, Partial<SpendingLimitState>][])("limit with %s: proposal only", async (_n, o) => {
    const { sender } = await go({ ...lim, ...o });
    expect(sender.spend).not.toHaveBeenCalled();
    expect(exactlyOne(sender)).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------
describe("6. secrets (invariant 7)", () => {
  const CG = "CG-abc123SECRETkeyvalue";
  const TG = "123456:ABC-secret_tokenXYZ";
  const RPC = "https://devnet.rpc.example/?api-key=RPCSECRET99";
  const LLM = "sk-llm-SECRET-000111";

  it("keys and tokens in error messages are redacted everywhere the run writes", async () => {
    await withEnv(
      {
        COINGECKO_API_KEY: CG,
        TELEGRAM_BOT_TOKEN: TG,
        SOLANA_RPC_URL: RPC,
        LLM_API_KEY: LLM,
      },
      async () => {
        const message = `fail ${CG} ${TG} ${RPC} ${LLM} https://api.telegram.org/bot${TG}/sendMessage`;
        const ctx = deps({
          review: async () => {
            throw new Error(message);
          },
          readSpendingLimit: async () => {
            throw new Error(message);
          },
        });
        ctx.sender.propose.mockRejectedValue(new Error(message));
        const out = await runAgent(ctx.d, { dryRun: false });
        const text = formatRunMessage(ctx.sent[0]!.report, { problems: ctx.sent[0]!.problems });
        const everything = JSON.stringify([
          out.problems,
          out.actions.map((a) => ("error" in a ? a.error : "")),
          ctx.written,
          ctx.sent,
          ctx.logs,
          text,
        ]);
        for (const secret of [CG, TG, LLM, "RPCSECRET99"]) {
          expect(everything).not.toContain(secret);
        }
      },
    );
  });
});

// ---------------------------------------------------------------------------------------------
describe("7. untrusted text to Telegram and the report", () => {
  const HOSTILE = "<b>*_`\n[x](http://evil)‮" + "A".repeat(5000);

  async function hostileRun() {
    const ctx = deps({
      readSnapshot: async () =>
        testSnapshot([
          holdWhole(0, "tUSDC", 10_000n),
          holdWhole(1, "tUSDC", 100_000n),
          { ...holdWhole(0, "tJUP", 100_000n), symbol: HOSTILE as "tJUP" },
        ]),
    });
    await runAgent(ctx.d, { dryRun: false });
    return ctx;
  }

  it("symbols are bounded in the report", async () => {
    const { written } = await hostileRun();
    expect(JSON.stringify(written[0]).length).toBeLessThan(HOSTILE.length * 2);
    expect(JSON.stringify(written[0])).not.toContain("A".repeat(200));
  });

  it("control and bidi characters do not reach the report or the message", async () => {
    const { written, sent } = await hostileRun();
    const text = formatRunMessage(sent[0]!.report);
    expect(JSON.stringify(written[0])).not.toMatch(BIDI_OR_ZERO_WIDTH);
    expect(text).not.toMatch(BIDI_OR_ZERO_WIDTH);
  });

  it("the message stays within Telegram's limit", async () => {
    const { sent } = await hostileRun();
    const text = formatRunMessage(sent[0]!.report, { problems: [HOSTILE, HOSTILE, HOSTILE] });
    expect(text.length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS);
  });

  it("many open proposals never push out the report link and the attribution", async () => {
    const { sent } = await hostileRun();
    const row = {
      index: "#9",
      status: "ignored",
      url: "https://example.org/p",
      summary: "x".repeat(140),
    };
    const report = { ...sent[0]!.report, proposals: Array.from({ length: 40 }, () => row) };
    const text = formatRunMessage(report, { reportUrl: "https://example.org/report" });
    expect(text).toMatch(/and \d+ more \(see the report\)/);
    expect(text).toContain("https://example.org/report");
    expect(text).toContain("CoinGecko");
  });
});

// ---------------------------------------------------------------------------------------------
describe("8. destinations (invariant 3)", () => {
  const agent = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const base: Transfer = {
    kind: "transfer",
    breach: "operating_runway",
    symbol: "tUSDC",
    mint: mint.toBase58(),
    decimals: 6,
    amount: 1_000_000_000n,
    fromVault: 1,
    toVault: 0,
    valueMicroUsd: 1_000_000_000n,
  };
  const plan = (t: Transfer): Plan => ({
    breaches: [],
    remedies: [t],
    transfersBlocked: false,
    evaluatedAt: "t",
  });

  async function go(t: Transfer, allowedVaults?: unknown) {
    const sender = {
      propose: vi.fn(async () => ({ index: 1n, signature: "p" })),
      spend: vi.fn(async () => "s"),
    };
    const vaults = (
      allowedVaults as { vaults?: { operating: number; reserve: number } } | undefined
    )?.vaults ?? { operating: 0, reserve: 1 };
    const extra = { allowedVaults: [vaults.operating, vaults.reserve] };
    const out = await act({
      plan: plan(t),
      result: { choice: PLAN_OPTION_ID },
      open: [],
      limit: null,
      route: { multisigPda, agent, nowSeconds: 1n },
      dryRun: false,
      sender,
      ...extra,
    } as Parameters<typeof act>[0]);
    return { sender, out };
  }

  it("a transfer to a vault index outside the policy's vaults is refused", async () => {
    const { sender, out } = await go(
      { ...base, toVault: 7 },
      { vaults: { operating: 0, reserve: 1 } },
    );
    expect(sender.propose).not.toHaveBeenCalled();
    expect(sender.spend).not.toHaveBeenCalled();
    expect(out.every((a) => a.kind !== "proposed" && a.kind !== "spent")).toBe(true);
  });

  it("a transfer from a vault outside the policy's vaults is refused", async () => {
    const { sender } = await go(
      { ...base, fromVault: 9 },
      { vaults: { operating: 0, reserve: 1 } },
    );
    expect(sender.propose).not.toHaveBeenCalled();
  });

  it("a transfer from a vault to itself is refused", async () => {
    const { sender } = await go({ ...base, toVault: 1 });
    expect(sender.propose).not.toHaveBeenCalled();
  });

  it("a negative or non-u8 destination vault is refused", async () => {
    for (const toVault of [-1, 256, 1.5]) {
      const { sender } = await go({ ...base, toVault });
      expect(sender.propose).not.toHaveBeenCalled();
    }
  });

  it("a zero or negative amount is refused", async () => {
    for (const amount of [0n, -5n]) {
      const { sender } = await go({ ...base, amount });
      expect(sender.propose).not.toHaveBeenCalled();
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe("9. dry run", () => {
  it("sends no proposal, no spend, no Telegram, and never checks the signer", async () => {
    const { d, sender, sent, assertCanSend, written } = deps();
    const out = await runAgent(d, { dryRun: true });
    expect(sender.propose).not.toHaveBeenCalled();
    expect(sender.spend).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
    expect(assertCanSend).not.toHaveBeenCalled();
    expect(out.exitCode).toBe(0);
    expect(written).toHaveLength(1);
  });

  it("dry run with a model that chose alerts only sends nothing, routing to a vote", async () => {
    const { d, sender, sent } = deps({
      llm: llmReturning({ choice: ALERT_OPTION_ID, explanation: "Alert only." }),
    });
    const out = await runAgent(d, { dryRun: true });
    expect(sender.propose).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
    expect(out.actions.length).toBeGreaterThan(0);
    expect(out.actions.every((a) => a.kind === "dry_run" && a.reason === "model_review")).toBe(
      true,
    );
  });
});
