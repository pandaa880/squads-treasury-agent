import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { evaluate } from "../src/policy/evaluate.ts";
import type { Transfer } from "../src/policy/types.ts";
import type { ActResult } from "../src/runner/act.ts";
import { buildRunReport, writeRunReport } from "../src/runner/report.ts";
import type { ProposalReview } from "../src/review/types.ts";
import { holdWhole, NOW, testPolicy, testSnapshot, TIME_LOCK_OK } from "./helpers/policy.ts";

const policy = testPolicy();
const snapshot = testSnapshot([holdWhole(0, "tUSDC", 10_000n), holdWhole(1, "tUSDC", 100_000n)]);
const plan = evaluate({ snapshot, policy, timeLock: TIME_LOCK_OK, now: NOW });
const transfer = plan.remedies.find((r): r is Transfer => r.kind === "transfer")!;
const links = { tx: (s: string) => `https://tx/${s}`, proposal: (i: bigint) => `https://p/${i}` };

function report(actions: ActResult[], reviews: ProposalReview[] = []) {
  return buildRunReport({
    generatedAt: NOW.toISOString(),
    multisigLabel: "Demo treasury (devnet)",
    snapshot,
    plan,
    policy,
    standsFor: new Map([["tUSDC", "USDC"]]),
    result: { explanation: "Top up [F1].", explainedBy: "llm" },
    actions,
    reviews,
    links,
  });
}

describe("buildRunReport", () => {
  it("formats holdings, breaches and remedies as display strings", () => {
    const r = report([]);
    expect(r.holdings).toContainEqual({
      vault: 1,
      symbol: "tUSDC",
      standsFor: "USDC",
      amount: "100,000",
      valueUsd: "$100,000.00",
      shareBps: "10000",
    });
    expect(r.breaches[0]).toMatchObject({ kind: "operating_runway" });
    expect(r.breaches[0]!.text).toContain("needs $60,000.00");
    expect(r.remedies).toContainEqual({
      kind: "transfer",
      text: "move 50,000 tUSDC ($50,000.00) from the reserve vault to the operating vault",
    });
    expect(r.explanation).toEqual({ text: "Top up [F1].", explainedBy: "llm" });
  });

  it("lists the other counted proposals next to the covering one", () => {
    const r = report([
      { transfer, key: "k", counted: [1n, 5n], ignored: [], kind: "already_proposed", index: 5n },
    ]);
    expect(r.proposals.map((p) => [p.index, p.status])).toEqual([
      ["#5", "already proposed"],
      ["#1", "counted"],
    ]);
  });

  it("turns each action into a proposal row with a link", () => {
    const key = "k";
    const r = report([
      { transfer, key, counted: [], ignored: [], kind: "proposed", index: 4n, signature: "s1" },
      { transfer, key, counted: [], ignored: [], kind: "already_proposed", index: 2n },
      { transfer, key, counted: [], ignored: [], kind: "spent", signature: "s2" },
      {
        transfer,
        key,
        counted: [],
        ignored: [],
        kind: "dry_run",
        route: "proposal",
        reason: "no_limit",
      },
    ]);
    expect(r.proposals.map((p) => [p.index, p.status, p.url])).toEqual([
      ["#4", "proposed this run", "https://p/4"],
      ["#2", "already proposed", "https://p/2"],
      ["—", "moved via spending limit", "https://tx/s2"],
      ["—", "dry run: would propose", ""],
    ]);
    expect(r.proposals[3]!.summary).toContain("no_limit");
  });

  it("copies only the allowlisted review facts", () => {
    const source = { endpoint: "policy.json", fetchedAt: NOW.toISOString() };
    const kept = (label: string, value: string) => ({ label, value, source });
    const r = report(
      [],
      [
        {
          index: 4n,
          transactionKind: "vault",
          status: "Active",
          approvals: 0,
          threshold: 2,
          stage: "needs_approvals",
          findings: [
            {
              proposalIndex: 4n,
              severity: "high",
              kind: "large_transfer",
              message: "large",
              facts: [
                kept("transfer value (USD)", "$54,185.36"),
                kept("total value (USD)", "$60,000.00"),
                kept("share of treasury (bps)", "3112.9"),
                kept("limit (bps)", "1000"),
                kept("current threshold", "2"),
                kept("new threshold", "1"),
                kept("permissions", "Initiate"),
                kept("destination owner", "omitted"),
                kept("token account", "omitted"),
                kept("treasury value (USD)", "$1.00"),
                kept("amount (tUSDC)", "1"),
              ],
            },
            {
              proposalIndex: 4n,
              severity: "info",
              kind: "unpriced_transfer",
              message: "no price",
              facts: [kept("destination owner", "omitted")],
            },
          ],
        },
      ],
    );
    expect(r.reviewFindings[0]!.facts).toEqual([
      { label: "transfer value (USD)", value: "$54,185.36" },
      { label: "total value (USD)", value: "$60,000.00" },
      { label: "share of treasury (bps)", value: "3112.9" },
      { label: "limit (bps)", value: "1000" },
      { label: "current threshold", value: "2" },
      { label: "new threshold", value: "1" },
      { label: "permissions", value: "Initiate" },
    ]);
    expect(r.reviewFindings[1]!.facts).toBeUndefined();
    expect(JSON.stringify(r.reviewFindings)).not.toContain("omitted");
    expect(JSON.stringify(r.reviewFindings)).not.toContain("destination owner");
  });

  it("writes report.json and report.html", async () => {
    const dir = mkdtempSync(join(tmpdir(), "runner-report-"));
    const r = report([]);
    await writeRunReport(r, dir);
    expect(JSON.parse(readFileSync(join(dir, "report.json"), "utf8"))).toEqual(r);
    expect(readFileSync(join(dir, "report.html"), "utf8")).toContain("CoinGecko");
    // index.html is the landing page (copied by report:css); the run must never overwrite it.
    expect(existsSync(join(dir, "index.html"))).toBe(false);
  });
});
