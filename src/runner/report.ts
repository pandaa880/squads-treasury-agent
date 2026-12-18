/**
 * Builds the run's `RunReport` (PR #8 types: display strings only) and writes `site/report.json`
 * and `site/report.html` (PR #8 renderer). Pure builder; only `writeRunReport` touches the disk.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentInput, AgentResult } from "../agent/types.ts";
import { breachKey, buildIssues, type IssuePolicy } from "./issues.ts";

export { breachKey } from "./issues.ts";
import { formatMicroUsd, formatUnits } from "../money/index.ts";
import type { Plan, Policy } from "../policy/types.ts";
import { redactDeep } from "../redact.ts";
import { renderReport } from "../report/render.ts";
import { type RunReport, STATUS } from "../report/types.ts";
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
  /** The Squads app page where members vote; see `RunReport.squadsUrl`. */
  squadsUrl?: string;
  snapshot: Snapshot;
  plan: Plan;
  policy: IssuePolicy;
  /** The facts the model saw (for per-issue sentences and the page's figure sources). */
  agentInput?: AgentInput | null;
  /** symbol → the mainnet token it stands for (devnet state). */
  standsFor: Map<string, string>;
  result: Pick<AgentResult, "explanation" | "explainedBy"> | null;
  actions: ActResult[];
  /**
   * The model recommended holding off while transfers were planned: they go only to the members'
   * vote. States the rule, not a count: the action rows show what actually happened.
   */
  modelReview?: boolean;
  reviews: ProposalReview[];
  links: Links;
};

/**
 * Each policy vault's total, and each holding's share of its vault in whole basis points (bigint,
 * rounded down). Unpriced holdings count as nothing and get a null share.
 */
export function vaultSummary(
  holdings: { vaultIndex: number; valueMicroUsd: bigint | null }[],
  names: Record<string, number>,
): { vaults: NonNullable<RunReport["vaults"]>; shares: (string | null)[] } {
  const totals = new Map<number, bigint>();
  const priced = new Set<number>();
  const unpriced = new Set<number>();
  for (const h of holdings) {
    totals.set(h.vaultIndex, (totals.get(h.vaultIndex) ?? 0n) + (h.valueMicroUsd ?? 0n));
    (h.valueMicroUsd === null ? unpriced : priced).add(h.vaultIndex);
  }
  // A vault holding only unpriced tokens is not "$0.00": that would read as empty.
  const vaultTotal = (index: number) =>
    unpriced.has(index) && !priced.has(index)
      ? "no price"
      : formatMicroUsd(totals.get(index) ?? 0n);
  const vaults = Object.entries(names)
    .toSorted((a, b) => a[1] - b[1])
    .map(([name, index]) => ({ index, name, totalUsd: vaultTotal(index) }));
  const shares = holdings.map((h) => {
    const total = totals.get(h.vaultIndex) ?? 0n;
    if (h.valueMicroUsd === null || total === 0n) return h.valueMicroUsd === null ? null : "0";
    return ((h.valueMicroUsd * 10_000n) / total).toString();
  });
  return { vaults, shares };
}

export function buildRunReport(input: ReportInput): RunReport {
  const { snapshot, plan, policy } = input;
  const { issues, facts, summary } = buildIssues({
    plan,
    policy,
    actions: input.actions,
    input: input.agentInput ?? null,
    explanation: input.result?.explanation ?? null,
  });
  const { vaults, shares } = vaultSummary(snapshot.holdings, policy.vaults);
  return {
    issues,
    facts,
    summary,
    vaults,
    generatedAt: input.generatedAt,
    ...(input.squadsUrl ? { squadsUrl: input.squadsUrl } : {}),
    cluster: "devnet",
    multisigLabel: input.multisigLabel,
    holdings: snapshot.holdings.map((h, i) => ({
      vault: h.vaultIndex,
      symbol: h.symbol,
      standsFor: input.standsFor.get(h.symbol) ?? h.symbol,
      amount: formatUnits(h.amount, h.decimals),
      valueUsd: h.valueMicroUsd === null ? null : formatMicroUsd(h.valueMicroUsd),
      shareBps: shares[i] ?? null,
    })),
    breaches: plan.breaches.map((b) => ({
      kind: b.kind,
      key: breachKey(b),
      text: describeBreach(b, policy),
      sources: b.sources,
    })),
    remedies: plan.remedies.map((r) => ({ kind: r.kind, text: describeRemedy(r, policy) })),
    transfersBlocked: plan.transfersBlocked,
    explanation: input.result
      ? { text: input.result.explanation, explainedBy: input.result.explainedBy }
      : null,
    proposals: [
      ...modelNote(input.modelReview ?? false),
      ...input.actions.flatMap((a) => [
        actionRow(a, policy, input.links),
        ...a.counted
          .filter((index) => a.kind !== "already_proposed" || index !== a.index)
          .map((index) => countedRow(index, input.links)),
        ...a.ignored.map((index) => ignoredRow(index, input.links)),
      ]),
    ],
    reviewFindings: input.reviews.flatMap((r) =>
      r.findings.map((f) => {
        const kept = reviewFacts(f.facts);
        return {
          proposalIndex: `#${f.proposalIndex}`,
          severity: f.severity,
          rule: f.kind,
          message: f.message,
          url: input.links.proposal(f.proposalIndex),
          ...(kept.length > 0 ? { facts: kept } : {}),
        };
      }),
    ),
  };
}

/** Figures a risky-proposal card may headline. Address facts and every other label stay out. */
const REVIEW_FACT_LABELS = new Set([
  "transfer value (USD)",
  "total value (USD)",
  "share of treasury (bps)",
  "limit (bps)",
  "current threshold",
  "new threshold",
  "permissions",
]);

function reviewFacts(
  facts: { label: string; value: string }[],
): { label: string; value: string }[] {
  return facts
    .filter((f) => REVIEW_FACT_LABELS.has(f.label))
    .map((f) => ({ label: f.label, value: f.value }));
}

function modelNote(review: boolean): RunReport["proposals"] {
  if (!review) return [];
  return [
    {
      index: "—",
      status: "model review",
      url: "",
      summary:
        "model recommends holding off; planned transfers go only to the members' vote, never the spending limit",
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
        status: STATUS.proposed,
        url: links.proposal(a.index),
        summary,
      };
    case "already_proposed":
      return {
        index: `#${a.index}`,
        status: STATUS.alreadyProposed,
        url: links.proposal(a.index),
        summary,
      };
    case "spent":
      return {
        index: "—",
        status: STATUS.spent,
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
      return { index: "—", status: STATUS.failed, url: "", summary: `${summary}: ${a.error}` };
  }
}

/** Writes `<dir>/report.json` and `<dir>/report.html`. */
export async function writeRunReport(report: RunReport, dir = "site"): Promise<void> {
  await mkdir(dir, { recursive: true });
  const safe = redactDeep(report); // the page is public: no secret may reach it
  await writeFile(join(dir, "report.json"), `${JSON.stringify(safe, null, 2)}\n`);
  await writeFile(join(dir, "report.html"), renderReport(safe));
}
