/**
 * The run's Telegram message (plain text), built from the same `RunReport` as the page, so the two
 * never disagree. Order: review findings, breaches with their numbers and sources, the explanation
 * (marked llm or template), actions with links, problems, CoinGecko attribution.
 */
import type { RunReport } from "../report/types.ts";
import { safeText } from "../runner/sanitize.ts";
import { MAX_MESSAGE_CHARS } from "./telegram.ts";

export const ATTRIBUTION = "Market data: CoinGecko (onchain API, GeckoTerminal data).";
const MAX_FINDINGS = 5;
const MAX_ACTIONS = 10;
const MAX_PROBLEMS = 5;
const MAX_PROBLEM_CHARS = 300;
const MAX_SUMMARY_CHARS = 200;
const MAX_URL_CHARS = 300;

export function formatRunMessage(
  report: RunReport,
  extras: { problems?: string[]; reportUrl?: string; maxChars?: number } = {},
): string {
  const header = `Squads Treasury Agent: ${report.multisigLabel}, ${report.generatedAt}`;
  // Shrunk in this order when the message is too long; the rest always survives.
  const shrinkable = {
    explanation: explanationSection(report),
    findings: findingsSection(report),
    breaches: breachesSection(report),
  };
  const max = extras.maxChars ?? MAX_MESSAGE_CHARS;
  const fixedWith = (rows: number) => [
    actionsSection(report, rows),
    list("Run problems", boundedProblems(extras.problems ?? [])),
    extras.reportUrl ? `Report: ${extras.reportUrl}` : "",
    ATTRIBUTION,
  ];
  // The report link and the CoinGecko attribution always survive: drop action rows if needed.
  let rows = MAX_ACTIONS;
  let fixed = fixedWith(rows);
  while (rows > 0 && joined([header, ...fixed]).length > max) fixed = fixedWith(--rows);
  const fitted = fit(shrinkable, [header, ...fixed], max);
  const sections = [header, fitted.findings, fitted.breaches, fitted.explanation, ...fixed];
  return sections.filter((s) => s !== "").join("\n\n");
}

type Shrinkable = { explanation: string; findings: string; breaches: string };

/** Cuts explanation, then findings, then breaches until everything fits in `max` characters. */
function fit(parts: Shrinkable, fixed: string[], max: number): Shrinkable {
  const out = { ...parts };
  const size = () =>
    [...fixed, out.explanation, out.findings, out.breaches].filter((s) => s !== "").join("\n\n")
      .length;
  for (const key of ["explanation", "findings", "breaches"] as const) {
    const over = size() - max;
    if (over <= 0) break;
    out[key] = cut(out[key], out[key].length - over);
  }
  return out;
}

function cut(text: string, keep: number): string {
  const note = " … (cut)";
  if (text.length <= keep) return text;
  return keep > note.length + 20 ? `${text.slice(0, keep - note.length)}${note}` : "";
}

/** Problems are fixed (never cut by `fit`), so each is capped and only the first few are listed. */
function boundedProblems(problems: string[]): string[] {
  const shown = problems.slice(0, MAX_PROBLEMS).map((p) => safeText(p, MAX_PROBLEM_CHARS));
  const more = problems.length - shown.length;
  return more > 0 ? [...shown, `and ${more} more (see the report)`] : shown;
}

function findingsSection(report: RunReport): string {
  const top = report.reviewFindings
    .filter((f) => f.severity !== "info")
    .slice(0, MAX_FINDINGS)
    .map((f) => `[${f.severity.toUpperCase()}] proposal ${f.proposalIndex}: ${f.message}`);
  return list("Pending proposal review", top);
}

function breachesSection(report: RunReport): string {
  if (report.breaches.length === 0) return "No policy breach.";
  const lines = report.breaches.map((b) => {
    const at = b.sources.map((s) => `${shortEndpoint(s.endpoint)} @ ${s.fetchedAt}`).join("; ");
    return at ? `${b.kind}: ${b.text} (source: ${at})` : `${b.kind}: ${b.text}`;
  });
  const blocked = report.transfersBlocked
    ? ["Transfers blocked: data missing or stale, alerts only."]
    : [];
  return list("Breaches", [...lines, ...blocked]);
}

function explanationSection(report: RunReport): string {
  if (!report.explanation) return "";
  return `Explanation (${report.explanation.explainedBy}):\n${report.explanation.text}`;
}

function actionsSection(report: RunReport, maxRows: number): string {
  if (report.proposals.length === 0) return "Actions: none this run.";
  // Bounded like the problems: many open proposals must not push out the link and attribution.
  const rows = report.proposals.slice(0, maxRows).map((p) => {
    const ref = p.index === "—" ? "" : ` ${p.index}`;
    const url = p.url ? ` ${safeText(p.url, MAX_URL_CHARS)}` : "";
    return `${p.status}${ref}: ${safeText(p.summary, MAX_SUMMARY_CHARS)}${url}`;
  });
  const more = report.proposals.length - rows.length;
  return list("Actions", more > 0 ? [...rows, `and ${more} more (see the report)`] : rows);
}

/** Endpoints carry mint lists; the page keeps them in full, the chat message shortens them. */
function shortEndpoint(endpoint: string): string {
  return endpoint.replaceAll(/[1-9A-HJ-NP-Za-km-z]{32,}(,[1-9A-HJ-NP-Za-km-z]{32,})*/g, "…");
}

function joined(sections: string[]): string {
  return sections.filter((s) => s !== "").join("\n\n");
}

function list(title: string, lines: string[]): string {
  return lines.length === 0 ? "" : `${title}:\n${lines.map((l) => `- ${l}`).join("\n")}`;
}
