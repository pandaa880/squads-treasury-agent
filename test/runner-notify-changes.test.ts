import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import type { RunReport } from "../src/report/types.ts";
import { type RunDeps, runAgent } from "../src/runner/run.ts";
import { NOW, testPolicy, testSnapshot, TIME_LOCK_OK } from "./helpers/policy.ts";

const multisigPda = Keypair.generate().publicKey;

// Stale data: alerts only, no actions, so a second identical run has no changes.
function setup(overrides: Partial<RunDeps> = {}) {
  const sent: RunReport[] = [];
  const written: RunReport[] = [];
  const d: RunDeps = {
    now: () => new Date(NOW.getTime() + 3_600_000),
    policy: testPolicy(),
    multisigLabel: "Demo treasury (devnet)",
    standsFor: new Map(),
    readSnapshot: async () => testSnapshot([]),
    readTimeLock: async () => TIME_LOCK_OK,
    review: async () => [],
    llm: null,
    readOpenProposals: async () => [],
    readSpendingLimit: async () => null,
    routeContext: async () => ({ multisigPda, agent: multisigPda, nowSeconds: 0n }),
    assertCanSend: async () => {},
    sender: { propose: vi.fn(), spend: vi.fn() },
    links: { tx: (s) => s, proposal: (i) => `https://x/${i}` },
    writeReport: async (r) => void written.push(r),
    sendMessage: async (report) => void sent.push(report),
    log: () => {},
    ...overrides,
  };
  return { d, sent, written };
}

async function firstReport(): Promise<RunReport> {
  const { d, written } = setup();
  await runAgent(d, { dryRun: false });
  return written[0]!;
}

describe("runAgent notifies only on change", () => {
  it("sends nothing, but still writes the report, when nothing changed", async () => {
    const previous = await firstReport();
    const { d, sent, written } = setup({ readPreviousReport: async () => previous });
    await runAgent(d, { dryRun: false });
    expect(sent).toHaveLength(0);
    expect(written).toHaveLength(1);
  });

  it("sends when notifyAlways is set", async () => {
    const previous = await firstReport();
    const { d, sent } = setup({ readPreviousReport: async () => previous });
    await runAgent(d, { dryRun: false, notifyAlways: true });
    expect(sent).toHaveLength(1);
  });

  it("sends when there is no previous report", async () => {
    const { d, sent } = setup({ readPreviousReport: async () => null });
    await runAgent(d, { dryRun: false });
    expect(sent).toHaveLength(1);
  });

  it("treats a throwing readPreviousReport as no previous report", async () => {
    const { d, sent } = setup({
      readPreviousReport: async () => {
        throw new Error("disk");
      },
    });
    await runAgent(d, { dryRun: false });
    expect(sent).toHaveLength(1);
  });

  it("sends when the treasury cannot be read, even if a previous report exists", async () => {
    const previous = await firstReport();
    const { d, sent } = setup({
      readPreviousReport: async () => previous,
      readSnapshot: async () => {
        throw new Error("rpc down");
      },
    });
    await runAgent(d, { dryRun: false });
    expect(sent).toHaveLength(1);
  });

  it("sends when the run has a problem, even if nothing else changed", async () => {
    const previous = await firstReport();
    const { d, sent } = setup({
      readPreviousReport: async () => previous,
      review: async () => {
        throw new Error("review failed");
      },
    });
    await runAgent(d, { dryRun: false });
    expect(sent).toHaveLength(1);
  });
});
