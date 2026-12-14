/**
 * Decides whether a run is worth a Telegram message: members hear about what changed (a new or
 * resolved issue, anything sent, a new serious finding, a problem), not the same alert every run.
 * The report page is still rewritten on every run.
 */
import { type RunReport, STATUS } from "../report/types.ts";

export type Changes = { notify: boolean; added: string[]; resolved: string[] };

/** Rows that mean the agent did something this run (proposal, spend or a failed attempt). */
// "already proposed" is not an action this run: a quiet rerun must stay quiet.
const ACTION_STATUSES = new Set<string>([STATUS.proposed, STATUS.spent, STATUS.failed]);
const SERIOUS = new Set(["critical", "high"]);

export function changes(
  previous: RunReport | null,
  current: RunReport,
  options: { problems?: string[] } = {},
): Changes {
  const now = breachKeys(current);
  if (!previous) return { notify: true, added: [...now], resolved: [] };
  const before = breachKeys(previous);
  const added = [...now].filter((k) => !before.has(k));
  const resolved = [...before].filter((k) => !now.has(k));
  const acted = current.proposals.some((p) => ACTION_STATUSES.has(p.status));
  const seen = new Set(previous.reviewFindings.map(findingKey));
  const newFinding = current.reviewFindings.some(
    (f) => SERIOUS.has(f.severity) && !seen.has(findingKey(f)),
  );
  const problems = (options.problems ?? []).length > 0;
  // The last message never arrived: send this one even if nothing changed since.
  const missed = previous.notifyFailed === true;
  return {
    notify: added.length > 0 || resolved.length > 0 || acted || newFinding || problems || missed,
    added,
    resolved,
  };
}

/** A report written before keys existed falls back to the breach kind. */
function breachKeys(report: RunReport): Set<string> {
  return new Set(report.breaches.map((b) => b.key ?? b.kind));
}

function findingKey(f: RunReport["reviewFindings"][number]): string {
  return `${f.proposalIndex}|${f.rule ?? f.message}`;
}
