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
