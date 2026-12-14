import { describe, expect, it } from "vitest";
import type { AgentInput } from "../src/agent/types.ts";
import { splitSentences } from "../src/report/issues.ts";
import { buildIssues, type IssuePolicy } from "../src/runner/issues.ts";
import type { Breach, Plan } from "../src/policy/types.ts";

const src = { endpoint: "https://x/e", fetchedAt: "2026-12-14T00:00:00.000Z" };
const b = (x: Record<string, unknown>) => ({ sources: [], ...x }) as unknown as Breach;
const runway = b({
  kind: "operating_runway",
  haveMicroUsd: 50_000_000_000n,
  needMicroUsd: 60_000_000_000n,
  shortfallAfterPlanMicroUsd: 0n,
});
const lock = b({ kind: "weak_time_lock", seconds: 0, minSeconds: 60 });
const pool = (shareBps: bigint | null) =>
  b({
    kind: "thin_liquidity",
    symbol: "tJUP",
    mint: "M",
    holdingMicroUsd: 1n,
    liquidityMicroUsd: 0n,
    shareBps,
    maxBps: 500n,
  });
const plan = (breaches: Breach[]) =>
  ({ breaches, remedies: [], transfersBlocked: false }) as unknown as Plan;
const policy = { vaults: [] } as unknown as IssuePolicy;
const fact = (id: string) => ({ id, label: id, value: "1", source: src });
const input = (breachFacts: string[][]): AgentInput => ({
  facts: [...new Set(breachFacts.flat())].map(fact),
  breaches: breachFacts.map((ids, i) => ({ id: `B${i + 1}`, kind: "k", factIds: ids })),
  options: [],
});

describe("buildIssues", () => {
  it("ranks fix before watch and keeps plan order within a tone", () => {
    const { issues } = buildIssues({
      plan: plan([pool(600n), lock, runway]),
      policy,
      actions: [],
      input: null,
      explanation: null,
    });
    expect(issues.map((i) => i.tone)).toEqual(["fix", "fix", "watch"]);
    expect(issues.map((i) => i.headline)).toEqual(["Time lock", "Runway", "tJUP pool share"]);
  });

  it("gives a shared fact to the best-ranked issue", () => {
    const { facts, issues } = buildIssues({
      plan: plan([pool(600n), lock]),
      policy,
      actions: [],
      input: input([["F1"], ["F1", "F2"]]),
      explanation: "Shared total [F1].",
    });
    expect(facts.find((f) => f.id === "F1")?.breachKey).toBe(issues[0]!.key);
    expect(issues[0]!.sentences.map((s) => s.text)).toEqual(["Shared total [F1]."]);
  });

  it("shows dollars when the policy has no monthly spend, and caps the meter at 2x", () => {
    const big = b({ ...runway, haveMicroUsd: 500_000_000_000n });
    const [i] = buildIssues({
      plan: plan([big]),
      policy,
      actions: [],
      input: null,
      explanation: null,
    }).issues;
    expect(i!.value).toBe("$500,000.00");
    expect(i!.meterBps).toBe("20000");
  });

  it("has no meter for an empty pool or a zero limit", () => {
    const { issues } = buildIssues({
      plan: plan([pool(null), b({ kind: "weak_time_lock", seconds: 5, minSeconds: 0 })]),
      policy,
      actions: [],
      input: null,
      explanation: null,
    });
    expect(issues.map((i) => i.meterBps)).toEqual([null, null]);
    expect(issues.find((i) => i.headline === "tJUP pool share")?.value).toBe("empty pool");
  });
});

describe("splitSentences edge cases", () => {
  it("attaches a marker written after the full stop to the sentence before", () => {
    expect(splitSentences("Runway is short. [F1] Exposure is high [F2].")).toEqual([
      { text: "Runway is short. [F1]", cites: ["F1"] },
      { text: "Exposure is high [F2].", cites: ["F2"] },
    ]);
  });

  it("does not split after e.g. or E.g.", () => {
    expect(splitSentences("Stables, e.g. USDC, are 40% [F1].")).toHaveLength(1);
    expect(splitSentences("E.g. USDC is 40% [F1].")).toHaveLength(1);
  });

  it("keeps a full stop written after the marker with its sentence", () => {
    expect(splitSentences("Runway is short. [F1]. Next [F2].").map((s) => s.text)).toEqual([
      "Runway is short. [F1].",
      "Next [F2].",
    ]);
  });
});
