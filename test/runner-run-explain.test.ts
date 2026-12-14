import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import type { RunReport } from "../src/report/types.ts";
import { type RunDeps, runAgent } from "../src/runner/run.ts";
import { holdWhole, NOW, testPolicy, testSnapshot, TIME_LOCK_OK } from "./helpers/policy.ts";

// explain() catches LLM errors itself; this simulates a bug inside it.
vi.mock("../src/agent/run.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/agent/run.ts")>();
  return {
    ...actual,
    explain: async () => {
      throw new Error("explain bug");
    },
  };
});

describe("runAgent when explain throws", () => {
  it("falls back to the template, records a problem and still acts and notifies", async () => {
    const multisigPda = Keypair.generate().publicKey;
    const written: RunReport[] = [];
    const sent: RunReport[] = [];
    const propose = vi.fn(async () => ({ index: 5n, signature: "sig" }));
    const d: RunDeps = {
      now: () => NOW,
      policy: testPolicy(),
      multisigLabel: "Demo",
      standsFor: new Map(),
      readSnapshot: async () =>
        testSnapshot([holdWhole(0, "tUSDC", 10_000n), holdWhole(1, "tUSDC", 100_000n)]),
      readTimeLock: async () => TIME_LOCK_OK,
      review: async () => [],
      llm: { complete: async () => "{}" },
      readOpenProposals: async () => [],
      readSpendingLimit: async () => null,
      routeContext: async () => ({ multisigPda, agent: multisigPda, nowSeconds: 0n }),
      assertCanSend: async () => {},
      sender: { propose, spend: vi.fn() },
      links: { tx: (s) => s, proposal: (i) => String(i) },
      writeReport: async (r) => void written.push(r),
      sendMessage: async (r) => void sent.push(r),
      log: () => {},
    };
    const out = await runAgent(d, { dryRun: false });
    expect(out.problems).toEqual(["explain failed: explain bug"]);
    expect(written[0]!.explanation?.explainedBy).toBe("template");
    expect(propose).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(1);
  });
});
