import { describe, expect, it } from "vitest";
import { changes } from "../src/notify/changes.ts";
import type { RunReport } from "../src/report/types.ts";
import type { Breach as PolicyBreach } from "../src/policy/types.ts";
import { STATUS } from "../src/report/types.ts";
import { breachKey } from "../src/runner/report.ts";

type Breach = { kind: string; key?: string; text: string; sources: never[] };
const breach = (key: string): Breach => ({ kind: key.split(":")[0]!, key, text: key, sources: [] });

function report(
  over: {
    breaches?: unknown[];
    proposals?: RunReport["proposals"];
    reviewFindings?: unknown[];
  } = {},
): RunReport {
  return {
    generatedAt: "2026-12-14T00:00:00.000Z",
    cluster: "devnet",
    multisigLabel: "Demo",
    holdings: [],
    breaches: [],
    remedies: [],
    transfersBlocked: false,
    explanation: null,
    proposals: [],
    reviewFindings: [],
    ...over,
  } as RunReport;
}

const row = (status: string) => ({ index: "#1", status, url: "", summary: "s" });
const finding = (proposalIndex: string, severity: string, rule = "r1") => ({
  proposalIndex,
  severity,
  rule,
  message: `${rule} on ${proposalIndex}`,
});

describe("changes", () => {
  it("notifies when there is no previous report", () => {
    expect(changes(null, report()).notify).toBe(true);
  });

  it("is quiet when nothing changed: same keys, already proposed, no problems", () => {
    const b = [breach("concentration:tJUP"), breach("risky_token:tBONK:low_gt_score")];
    const previous = report({ breaches: b });
    const current = report({ breaches: b, proposals: [row("already proposed")] });
    expect(changes(previous, current, { problems: [] })).toEqual({
      notify: false,
      added: [],
      resolved: [],
    });
  });

  it("notifies and lists a breach key that was added", () => {
    const previous = report({ breaches: [breach("concentration:tJUP")] });
    const current = report({
      breaches: [breach("concentration:tJUP"), breach("thin_liquidity:tJUP")],
    });
    expect(changes(previous, current)).toEqual({
      notify: true,
      added: ["thin_liquidity:tJUP"],
      resolved: [],
    });
  });

  it("notifies and lists a breach key that was resolved", () => {
    const previous = report({ breaches: [breach("weak_time_lock")] });
    expect(changes(previous, report())).toEqual({
      notify: true,
      added: [],
      resolved: ["weak_time_lock"],
    });
  });

  it("falls back to the kind for a previous breach without a key", () => {
    const previous = report({
      breaches: [{ kind: "weak_time_lock", text: "t", sources: [] }],
    });
    const current = report({ breaches: [breach("weak_time_lock")] });
    expect(changes(previous, current).notify).toBe(false);
  });

  it("notifies when the previous run's message was never delivered, and only then", () => {
    expect(changes({ ...report(), notifyFailed: true }, report()).notify).toBe(true);
    expect(changes({ ...report(), notifyFailed: false }, report()).notify).toBe(false);
    expect(changes(report(), report()).notify).toBe(false);
  });

  it.each([STATUS.proposed, STATUS.spent, STATUS.failed])(
    "notifies on an action with status %j",
    (status) => {
      const previous = report();
      expect(changes(previous, report({ proposals: [row(status)] })).notify).toBe(true);
    },
  );

  it("notifies on a new critical or high review finding", () => {
    const previous = report({ reviewFindings: [finding("#1", "high")] });
    const current = report({
      reviewFindings: [finding("#1", "high"), finding("#2", "critical")],
    });
    expect(changes(previous, current).notify).toBe(true);
  });

  it("does not notify when the critical finding was already in the previous report", () => {
    const f = [finding("#2", "critical")];
    expect(changes(report({ reviewFindings: f }), report({ reviewFindings: f })).notify).toBe(
      false,
    );
  });

  it("does not notify on a new medium or info finding", () => {
    const current = report({
      reviewFindings: [finding("#3", "medium"), finding("#3", "info", "r2")],
    });
    expect(changes(report(), current).notify).toBe(false);
  });

  it("notifies when the run has problems", () => {
    expect(changes(report(), report(), { problems: ["notify failed: x"] }).notify).toBe(true);
  });
});

const conc = (mint: string, shareBps: bigint): PolicyBreach => ({
  kind: "concentration",
  symbol: "SAME",
  mint,
  shareBps,
  maxBps: 5000n,
  sources: [],
});

describe("breachKey", () => {
  it("tells two mints with the same symbol apart", () => {
    expect(breachKey(conc("m1", 6000n))).not.toBe(breachKey(conc("m2", 6000n)));
  });

  it("changes when a breach gets twice or five times the limit", () => {
    const keys = [6000n, 10_000n, 25_000n].map((s) => breachKey(conc("m1", s)));
    expect(new Set(keys).size).toBe(3);
    expect(breachKey(conc("m1", 6000n))).toBe(breachKey(conc("m1", 9999n)));
  });
});
