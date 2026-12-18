import { compareDecimal, formatBpsDecimal } from "../money/index.ts";
import type { RunReport } from "./types.ts";

/**
 * Pending proposals the review flagged, one entry per proposal: what it does in plain words, how
 * close it is to executing, and its findings worst first. Shared by the page and Telegram so both
 * say the same thing.
 */

type Finding = RunReport["reviewFindings"][number];
type Severity = Finding["severity"];

export type RiskyProposal = {
  index: string;
  /** Link to the proposal (validated as https by each renderer before use); "" when unknown. */
  url: string;
  title: string;
  verdict: "Do not approve" | "Check before approving";
  severity: Exclude<Severity, "info">;
  /** How close it is to executing, from the review's info findings; null when not close. */
  stage: string | null;
  /** Headline from allowlisted facts; null when none of the known shapes are present. */
  figure: { value: string; context: string } | null;
  findings: { severity: Exclude<Severity, "info">; message: string }[];
};

const RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, info: 3 };

/** Rules that change who controls the multisig or its funds. */
const CONTROL = new Set([
  "member_added_with_vote_or_execute",
  "member_added",
  "member_removed",
  "threshold_lowered",
  "time_lock_reduced",
  "rent_collector_changed",
  "spending_limit_added",
  "spending_limit_removed",
  "account_reassigned",
  "token_authority_change",
  "token_delegate_approved",
  "unknown_config_action",
]);

/** Adding a member, with or without Vote or Execute. */
const MEMBER_ADDED = new Set(["member_added", "member_added_with_vote_or_execute"]);

/** Rules about money leaving the allowlisted vaults. */
const OUTSIDE = new Set([
  "outside_destination",
  "vault_funds_outside_account",
  "destination_has_outside_control",
  "unverified_destination",
  "large_outflow_total",
]);

const STAGES: Record<string, string> = {
  one_approval_from_execution: "One more approval and it can execute",
  approved_awaiting_execution: "Approved: any member with Execute can run it now",
};

export function riskyProposals(findings: Finding[]): RiskyProposal[] {
  const byIndex = new Map<string, Finding[]>();
  for (const f of findings)
    byIndex.set(f.proposalIndex, [...(byIndex.get(f.proposalIndex) ?? []), f]);
  const groups: RiskyProposal[] = [];
  for (const [index, all] of byIndex) {
    const shown = all
      .filter((f): f is Finding & { severity: Exclude<Severity, "info"> } => f.severity !== "info")
      .toSorted((a, b) => RANK[a.severity] - RANK[b.severity]);
    const worst = shown[0];
    if (!worst) continue;
    const rules = new Set(all.map((f) => f.rule ?? ""));
    const stageRule = [...rules].find((r) => Object.hasOwn(STAGES, r));
    groups.push({
      index,
      url: all.find((f) => f.url)?.url ?? "",
      title: titleFor(rules),
      verdict: worst.severity === "medium" ? "Check before approving" : "Do not approve",
      severity: worst.severity,
      stage: stageRule ? STAGES[stageRule]! : null,
      figure: figureFor(all, rules),
      findings: shown.map((f) => ({ severity: f.severity, message: f.message })),
    });
  }
  return groups.toSorted(
    (a, b) => RANK[a.severity] - RANK[b.severity] || newestFirst(a.index, b.index),
  );
}

/** "2 proposals: do not approve · 1 to check", or "" when nothing is flagged. */
export function riskyCounts(groups: RiskyProposal[]): string[] {
  const stop = groups.filter((g) => g.verdict === "Do not approve").length;
  const check = groups.length - stop;
  return [
    stop > 0 ? `${stop} proposal${stop === 1 ? "" : "s"}: do not approve` : "",
    check > 0 ? `${check} proposal${check === 1 ? "" : "s"} to check` : "",
  ].filter(Boolean);
}

/**
 * Headline for one proposal from its non-info findings only (an info finding such as
 * `threshold_unchanged` or a plain `member_added` is no risk). Facts are read from one finding at a
 * time, first match wins: the total outflow, the largest single transfer, a threshold change, then
 * members added.
 */
function figureFor(
  findings: Finding[],
  rules: Set<string>,
): { value: string; context: string } | null {
  const risky = findings
    .filter((f) => f.severity !== "info")
    .toSorted((a, b) => RANK[a.severity] - RANK[b.severity]);
  return (
    outflowFigure(risky) ??
    transferFigure(risky, rules) ??
    thresholdFigure(risky) ??
    memberFigure(risky)
  );
}

type Figure = { value: string; context: string };

function outflowFigure(risky: Finding[]): Figure | null {
  const total = risky.find((f) => f.rule === "large_outflow_total");
  if (!total) return null;
  const value = fact(total, "total value (USD)");
  const share = percentFromBps(fact(total, "share of treasury (bps)"));
  const limit = percentFromBps(fact(total, "limit (bps)"));
  if (value === undefined || share === null || limit === null) return null;
  return { value, context: `${share} of the treasury in total, limit ${limit}` };
}

function transferFigure(risky: Finding[], rules: Set<string>): Figure | null {
  const sized = risky
    .map((f) => ({ f, share: fact(f, "share of treasury (bps)") }))
    .filter((x) => fact(x.f, "transfer value (USD)") !== undefined && isDecimal(x.share))
    .toSorted((a, b) => compareDecimal(b.share!, a.share!));
  for (const { f } of sized) {
    const share = percentFromBps(fact(f, "share of treasury (bps)"));
    const limit = percentFromBps(fact(f, "limit (bps)"));
    if (share !== null && limit !== null) {
      return {
        value: fact(f, "transfer value (USD)")!,
        context: `${share} of the treasury, limit ${limit}`,
      };
    }
  }
  const priced = risky.find((f) => fact(f, "transfer value (USD)") !== undefined);
  if (!priced) return null;
  return {
    value: fact(priced, "transfer value (USD)")!,
    context: rules.has("outside_destination") ? "leaves the allowlisted vaults" : "transfer value",
  };
}

function thresholdFigure(risky: Finding[]): Figure | null {
  for (const f of risky) {
    const current = fact(f, "current threshold");
    const next = fact(f, "new threshold");
    if (current !== undefined && next !== undefined) {
      return { value: `${current} → ${next}`, context: "approvals needed to move funds" };
    }
  }
  return null;
}

function memberFigure(risky: Finding[]): Figure | null {
  const added = risky.filter((f) => MEMBER_ADDED.has(f.rule ?? ""));
  const permissions = added.map((f) => fact(f, "permissions")).find((p) => p !== undefined);
  if (added.length === 0 || permissions === undefined) return null;
  const members = added.length === 1 ? "member" : "members";
  return { value: `+${added.length} ${members}`, context: `with ${permissions}` };
}

function fact(finding: Finding, label: string): string | undefined {
  return finding.facts?.find((f) => f.label === label)?.value;
}

function isDecimal(text: string | undefined): boolean {
  return percentFromBps(text) !== null;
}

/** `formatBpsDecimal`, or null when the fact is missing or not a usable decimal. */
function percentFromBps(text: string | undefined): string | null {
  if (text === undefined) return null;
  try {
    return formatBpsDecimal(text);
  } catch (e) {
    if (e instanceof Error) return null;
    throw e;
  }
}

function titleFor(rules: Set<string>): string {
  if ([...rules].some((r) => CONTROL.has(r))) return "Changes who controls the treasury";
  if ([...rules].some((r) => OUTSIDE.has(r))) return "Sends funds outside the multisig";
  if (rules.has("large_transfer")) return "Moves a large share of the treasury";
  return "Needs a close look before approving";
}

/** Higher proposal number first, exact for u64; anything that isn't "#digits" sorts last. */
function newestFirst(a: string, b: string): number {
  const x = /^#?(\d+)$/.exec(a)?.[1];
  const y = /^#?(\d+)$/.exec(b)?.[1];
  if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined);
  const d = BigInt(y) - BigInt(x);
  return d > 0n ? 1 : d < 0n ? -1 : 0;
}
