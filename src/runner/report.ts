/**
 * Builds the run's `RunReport` (PR #8 types: display strings only) and writes `site/report.json`
 * and `site/index.html` (PR #8 renderer). Pure builder; only `writeRunReport` touches the disk.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentResult } from "../agent/types.ts";
import { formatMicroUsd, formatUnits } from "../money/index.ts";
import type { Plan, Policy } from "../policy/types.ts";
import { redactDeep } from "../redact.ts";
import { renderReport } from "../report/render.ts";
import type { RunReport } from "../report/types.ts";
import type { ProposalReview } from "../review/types.ts";
import type { Snapshot } from "../treasury/snapshot.ts";
import type { ActResult } from "./act.ts";
import { describeBreach, describeRemedy, describeTransfer } from "./describe.ts";

export type Links = {
  tx(signature: string): string;
  proposal(index: bigint): string;
};

export type ReportInput = {
  generatedAt: string;
  multisigLabel: string;
  snapshot: Snapshot;
  plan: Plan;
  policy: Pick<Policy, "vaults">;
  /** symbol → the mainnet token it stands for (devnet state). */
  standsFor: Map<string, string>;
  result: Pick<AgentResult, "explanation" | "explainedBy"> | null;
  actions: ActResult[];
  /** Planned transfers sent to the members' vote because the model recommended holding off. */
  sentForReviewByModel?: number;
  reviews: ProposalReview[];
  links: Links;
};

export function buildRunReport(input: ReportInput): RunReport {
  const { snapshot, plan, policy } = input;
  return {
    generatedAt: input.generatedAt,
    cluster: "devnet",
    multisigLabel: input.multisigLabel,
    holdings: snapshot.holdings.map((h) => ({
      vault: h.vaultIndex,
      symbol: h.symbol,
      standsFor: input.standsFor.get(h.symbol) ?? h.symbol,
      amount: formatUnits(h.amount, h.decimals),
      valueUsd: h.valueMicroUsd === null ? null : formatMicroUsd(h.valueMicroUsd),
    })),
    breaches: plan.breaches.map((b) => ({
      kind: b.kind,
      text: describeBreach(b, policy),
      sources: b.sources,
    })),
    remedies: plan.remedies.map((r) => ({ kind: r.kind, text: describeRemedy(r, policy) })),
    transfersBlocked: plan.transfersBlocked,
    explanation: input.result
      ? { text: input.result.explanation, explainedBy: input.result.explainedBy }
      : null,
    proposals: [
      ...modelNote(input.sentForReviewByModel ?? 0),
      ...input.actions.flatMap((a) => [
        actionRow(a, policy, input.links),
        ...a.counted
          .filter((index) => a.kind !== "already_proposed" || index !== a.index)
          .map((index) => countedRow(index, input.links)),
        ...a.ignored.map((index) => ignoredRow(index, input.links)),
      ]),
    ],
    reviewFindings: input.reviews.flatMap((r) =>
      r.findings.map((f) => ({
        proposalIndex: `#${f.proposalIndex}`,
        severity: f.severity,
        message: f.message,
      })),
    ),
  };
}

function modelNote(count: number): RunReport["proposals"] {
  if (count === 0) return [];
  return [
    {
      index: "—",
      status: "model review",
      url: "",
      summary:
        count === 1
          ? "model recommends holding off; 1 planned transfer sent as a proposal for members to decide"
          : `model recommends holding off; ${count} planned transfers sent as proposals for members to decide`,
    },
  ];
}

function ignoredRow(index: bigint, links: Links): RunReport["proposals"][number] {
  return {
    index: `#${index}`,
    status: "ignored",
    url: links.proposal(index),
    summary: `proposal #${index} ignored: it does more than this transfer`,
  };
}

function countedRow(index: bigint, links: Links): RunReport["proposals"][number] {
  return {
    index: `#${index}`,
    status: "counted",
    url: links.proposal(index),
    summary: `open proposal #${index} counted toward this transfer`,
  };
}

function actionRow(a: ActResult, policy: Pick<Policy, "vaults">, links: Links) {
  const summary = describeTransfer(a.transfer, policy);
  switch (a.kind) {
    case "proposed":
      return {
        index: `#${a.index}`,
        status: "proposed this run",
        url: links.proposal(a.index),
        summary,
      };
    case "already_proposed":
      return {
        index: `#${a.index}`,
        status: "already proposed",
        url: links.proposal(a.index),
        summary,
      };
    case "spent":
      return {
        index: "—",
        status: "moved via spending limit",
        url: links.tx(a.signature),
        summary,
      };
    case "dry_run":
      return {
        index: "—",
        status: `dry run: would ${a.route === "spending_limit" ? "use the spending limit" : "propose"}`,
        url: "",
        summary: a.reason ? `${summary} (proposal because: ${a.reason})` : summary,
      };
    case "failed":
      return { index: "—", status: "failed", url: "", summary: `${summary}: ${a.error}` };
  }
}

/** Writes `<dir>/report.json` and `<dir>/index.html`. */
export async function writeRunReport(report: RunReport, dir = "site"): Promise<void> {
  await mkdir(dir, { recursive: true });
  const safe = redactDeep(report); // the page is public: no secret may reach it
  await writeFile(join(dir, "report.json"), `${JSON.stringify(safe, null, 2)}\n`);
  await writeFile(join(dir, "index.html"), renderReport(safe));
}
