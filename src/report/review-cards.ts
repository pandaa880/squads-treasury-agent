import { formatBpsDecimal } from "../money/index.ts";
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
 * Headline for one proposal, first match wins: priced share of the treasury, the transfer value
 * alone, a threshold change, then a member added with permissions.
 */
function figureFor(
  findings: Finding[],
  rules: Set<string>,
): { value: string; context: string } | null {
  const transfer = factValue(findings, "transfer value (USD)");
  const share = percentFromBps(factValue(findings, "share of treasury (bps)"));
  const limit = percentFromBps(factValue(findings, "limit (bps)"));
  if (transfer !== undefined && share !== null && limit !== null) {
    return { value: transfer, context: `${share} of the treasury, limit ${limit}` };
  }
  if (transfer !== undefined) {
    return {
      value: transfer,
      context: rules.has("outside_destination")
        ? "leaves the allowlisted vaults"
        : "transfer value",
    };
  }
  const current = factValue(findings, "current threshold");
  const next = factValue(findings, "new threshold");
  if (current !== undefined && next !== undefined) {
    return { value: `${current} → ${next}`, context: "approvals needed to move funds" };
  }
  const permissions = factValue(findings, "permissions");
  if (permissions !== undefined && [...rules].some((rule) => MEMBER_ADDED.has(rule))) {
    return { value: "+1 member", context: `with ${permissions}` };
  }
  return null;
}

function factValue(findings: Finding[], label: string): string | undefined {
  for (const finding of findings) {
    const hit = finding.facts?.find((fact) => fact.label === label);
    if (hit) return hit.value;
  }
  return undefined;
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
