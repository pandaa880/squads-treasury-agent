import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import type { Llm } from "../src/llm/client.ts";
import { ATTRIBUTION, formatRunMessage } from "../src/notify/message.ts";
import type { RunReport } from "../src/report/types.ts";
import { ALERT_OPTION_ID } from "../src/runner/adapt.ts";
import { type RunDeps, runAgent } from "../src/runner/run.ts";
import { holdWhole, NOW, testPolicy, testSnapshot, TIME_LOCK_OK } from "./helpers/policy.ts";

const multisigPda = Keypair.generate().publicKey;

function deps(overrides: Partial<RunDeps> = {}) {
  const sent: { report: RunReport; problems: string[] }[] = [];
  const written: RunReport[] = [];
  const sender = {
    propose: vi.fn(async () => ({ index: 5n, signature: "sig" })),
    spend: vi.fn(async () => "sig"),
  };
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
    assertCanSend: async () => {},
    sender,
    links: { tx: (s) => `https://explorer.solana.com/tx/${s}`, proposal: (i) => `https://x/${i}` },
    writeReport: async (r) => void written.push(r),
    sendMessage: async (report, problems) => void sent.push({ report, problems }),
    log: () => {},
    ...overrides,
  };
  return { d, sent, written, sender };
}

/** Healthy and unchanged across runs: no breach, nothing proposed, so no notify trigger. */
const readHealthy = async () =>
  testSnapshot([holdWhole(0, "tUSDC", 60_000n), holdWhole(1, "tUSDC", 100_000n)]);

describe("runAgent", () => {
  it("proposes the plan's transfer, writes the report and notifies", async () => {
    const { d, sent, written, sender } = deps();
    const out = await runAgent(d, { dryRun: false });
    expect(out.exitCode).toBe(0);
    expect(sender.propose).toHaveBeenCalledTimes(1);
    expect(written[0]!.proposals).toMatchObject([{ index: "#5", status: "proposed this run" }]);
    expect(written[0]!.explanation?.explainedBy).toBe("template");
    expect(sent).toHaveLength(1);
  });

  it("sends nothing on a dry run", async () => {
    const { d, sender, written } = deps();
    await runAgent(d, { dryRun: true });
    expect(sender.propose).not.toHaveBeenCalled();
    expect(written[0]!.proposals[0]!.status).toMatch(/dry run/);
  });

  it("stale data: alerts only, no send, still exit 0", async () => {
    const { d, sent, sender } = deps({ now: () => new Date(NOW.getTime() + 3_600_000) });
    const out = await runAgent(d, { dryRun: false });
    expect(out.exitCode).toBe(0);
    expect(sender.propose).not.toHaveBeenCalled();
    expect(sent[0]!.report.transfersBlocked).toBe(true);
  });

  it("the model choosing alerts only cannot drop a remedy: the transfer goes to the members", async () => {
    const llm: Llm = {
      complete: async () =>
        JSON.stringify({ choice: ALERT_OPTION_ID, explanation: "Alerting members only." }),
    };
    const { d, sender, written } = deps({ llm });
    await runAgent(d, { dryRun: false });
    expect(sender.propose).toHaveBeenCalledTimes(1);
    expect(sender.spend).not.toHaveBeenCalled();
    expect(written[0]!.explanation?.explainedBy).toBe("llm");
  });

  it("a failed read still notifies, then exits 1", async () => {
    const { d, sent } = deps({
      readSnapshot: async () => {
        throw new Error("RPC 503");
      },
    });
    const out = await runAgent(d, { dryRun: false });
    expect(out.exitCode).toBe(1);
    expect(sent[0]!.problems).toEqual(["read treasury failed: RPC 503"]);
  });

  it("a failed review fails the run; a failed notification is only a warning", async () => {
    const { d } = deps({
      review: async () => {
        throw new Error("boom");
      },
      sendMessage: async () => {
        throw new Error("Telegram down");
      },
    });
    const out = await runAgent(d, { dryRun: false });
    expect(out.exitCode).toBe(1);
    expect(out.problems).toEqual(["proposal review failed: boom"]);
    expect(out.warnings).toEqual(["notify failed: Telegram down"]);
  });

  it("a failed send is recorded in the report, and only that makes the next quiet run send", async () => {
    const readSnapshot = readHealthy;
    const first = deps({
      readSnapshot,
      sendMessage: async () => {
        throw new Error("fetch failed");
      },
    });
    const out = await runAgent(first.d, { dryRun: false, notifyAlways: true });
    expect(out.exitCode).toBe(0);
    expect(out.report?.notifyFailed).toBe(true);
    const last = first.written.at(-1)!;
    expect(last.notifyFailed).toBe(true);

    const retry = deps({ readSnapshot, readPreviousReport: async () => last });
    await runAgent(retry.d, { dryRun: false });
    expect(retry.sent).toHaveLength(1);

    const control = deps({
      readSnapshot,
      readPreviousReport: async () => ({ ...last, notifyFailed: false }),
    });
    await runAgent(control.d, { dryRun: false });
    expect(control.sent).toHaveLength(0);
  });

  it("earlier problems still reach the message when the send fails", async () => {
    let known: string[] = [];
    const { d } = deps({
      review: async () => {
        throw new Error("boom");
      },
      sendMessage: async (_r, problems) => {
        known = problems;
        throw new Error("Telegram down");
      },
    });
    await runAgent(d, { dryRun: false });
    expect(known).toEqual(["proposal review failed: boom"]);
  });

  it("an early failure stays a failure even when the notification also fails", async () => {
    const { d } = deps({
      readSnapshot: async () => {
        throw new Error("RPC 503");
      },
      sendMessage: async () => {
        throw new Error("Telegram down");
      },
    });
    const out = await runAgent(d, { dryRun: false });
    expect(out.exitCode).toBe(1);
    expect(out.problems).toEqual(["read treasury failed: RPC 503"]);
    expect(out.warnings).toEqual(["notify failed: Telegram down"]);
  });

  it("a run whose only failure is the notification succeeds: the page is still written", async () => {
    const { d } = deps({
      sendMessage: async () => {
        throw new Error("fetch failed");
      },
    });
    const out = await runAgent(d, { dryRun: false, notifyAlways: true });
    expect(out.exitCode).toBe(0);
    expect(out.problems).toEqual([]);
    expect(out.warnings).toEqual(["notify failed: fetch failed"]);
    expect(out.reportWritten).toBe(true);
  });

  it("refuses to send when the cluster check fails", async () => {
    const { d, sender } = deps({
      assertCanSend: async () => {
        throw new Error("RPC is not devnet");
      },
    });
    const out = await runAgent(d, { dryRun: false });
    expect(sender.propose).not.toHaveBeenCalled();
    expect(out.exitCode).toBe(1);
  });
});

describe("formatRunMessage", () => {
  it("lists the stop warning, ranked issues, actions, problems, why and attribution", async () => {
    const { d, written } = deps({
      review: async () => [
        {
          index: 3n,
          transactionKind: "vault",
          status: "Active",
          approvals: 1,
          threshold: 2,
          stage: "one_approval_from_execution",
          findings: [
            {
              proposalIndex: 3n,
              severity: "critical",
              kind: "threshold_lowered",
              message: "threshold lowered",
              facts: [],
            },
          ],
        },
      ],
    });
    await runAgent(d, { dryRun: false });
    const text = formatRunMessage(written[0]!, { problems: ["x failed"] });
    expect(text.split("\n")[0]).toMatch(/needs attention$/);
    expect(text).toMatch(/Do not approve #3\n  – threshold lowered/);
    expect(text.indexOf("Do not approve")).toBeLessThan(text.indexOf("Runway:"));
    expect(text).toMatch(
      /Runway: 0\.5 months \(policy wants 3 · \$10,000\.00 of \$60,000\.00\)\. Approve #5\./,
    );
    expect(text).toContain("proposed this run #5");
    expect(text).toContain("• x failed");
    expect(text).toMatch(/^Why \(code template\): /m);
    expect(text).not.toContain("[F");
    expect(text.split("\n").at(-1)).toMatch(
      new RegExp(`^${ATTRIBUTION} · Solana devnet · \\d\\d:\\d\\d UTC$`),
    );
  });
});

describe("formatRunMessage limits", () => {
  it("keeps the report link and attribution when every action row is long", async () => {
    const { d, written } = deps();
    await runAgent(d, { dryRun: false });
    const long = "x".repeat(1000);
    const proposals = Array.from({ length: 12 }, (_, i) => ({
      index: `#${i}`,
      status: "failed",
      url: `https://x/${long}`,
      summary: long,
    }));
    const text = formatRunMessage(
      { ...written[0]!, proposals },
      { problems: Array(8).fill(long), reportUrl: "https://report.example/" },
    );
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(text).toContain("Full report: https://report.example/");
    expect(text.split("\n").at(-1)).toContain(ATTRIBUTION);
  });
});

describe("runAgent failure handling", () => {
  it("a failed spending-limit read still proposes", async () => {
    const { d, sender } = deps({
      readSpendingLimit: async () => {
        throw new Error("account closed");
      },
    });
    const out = await runAgent(d, { dryRun: false });
    expect(sender.propose).toHaveBeenCalledTimes(1);
    expect(out.problems).toEqual(["read spending limit failed: account closed"]);
  });

  it("shows the model's alerts-only choice when the plan had transfers", async () => {
    const llm: Llm = {
      complete: async () => JSON.stringify({ choice: ALERT_OPTION_ID, explanation: "Alert only." }),
    };
    const { d, written } = deps({ llm });
    await runAgent(d, { dryRun: false });
    expect(written[0]!.proposals[0]!.summary).toBe(
      "model recommends holding off; planned transfers go only to the members' vote, never the spending limit",
    );
    expect(formatRunMessage(written[0]!)).toContain("model recommends holding off");
    expect(written[0]!.proposals.some((p) => p.status === "proposed this run")).toBe(true);
  });

  it("never claims a proposal was sent when preparing the transfers failed", async () => {
    const llm: Llm = {
      complete: async () => JSON.stringify({ choice: ALERT_OPTION_ID, explanation: "Alert only." }),
    };
    const { d, sender, written } = deps({
      llm,
      readOpenProposals: async () => {
        throw new Error("RPC down");
      },
    });
    await runAgent(d, { dryRun: false });
    expect(sender.propose).not.toHaveBeenCalled();
    const text = formatRunMessage(written[0]!);
    expect(text).not.toMatch(/\bsent\b/);
    expect(written[0]!.proposals.some((p) => p.status === "proposed this run")).toBe(false);
    expect(written[0]!.proposals.some((p) => p.status === "model review")).toBe(true);
  });

  it("reports whether site/ was written", async () => {
    const ok = await runAgent(deps().d, { dryRun: true });
    expect(ok.reportWritten).toBe(true);
    const { d } = deps({
      writeReport: async () => {
        throw new Error("disk full");
      },
    });
    const failed = await runAgent(d, { dryRun: true });
    expect(failed.reportWritten).toBe(false);
    expect(failed.exitCode).toBe(1);
  });

  it("redacts secrets from recorded problems", async () => {
    const before = process.env.LLM_API_KEY;
    process.env.LLM_API_KEY = "super-secret-llm-key";
    try {
      const { d } = deps({
        readSnapshot: async () => {
          throw new Error("401 for key super-secret-llm-key");
        },
      });
      const out = await runAgent(d, { dryRun: false });
      expect(out.problems.join(" ")).not.toContain("super-secret-llm-key");
    } finally {
      if (before === undefined) delete process.env.LLM_API_KEY;
      else process.env.LLM_API_KEY = before;
    }
  });
});

describe("formatRunMessage length", () => {
  it("drops the why first so actions, problems, report link and attribution survive", async () => {
    const { d, written } = deps();
    await runAgent(d, { dryRun: false });
    const long = {
      ...written[0]!,
      explanation: { text: "x".repeat(5000), explainedBy: "llm" as const },
      summary: [],
    };
    const text = formatRunMessage(long, { problems: ["p1"], reportUrl: "https://r/" });
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(text).toContain("What the agent did:");
    expect(text).toContain("• p1");
    expect(text).toContain("Full report: https://r/");
    expect(text.split("\n").at(-1)).toContain(ATTRIBUTION);
    expect(text).toMatch(/^Why \(model\): x{100,}/m);
  });
});
