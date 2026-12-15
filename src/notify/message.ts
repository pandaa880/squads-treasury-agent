/**
 * The run's Telegram message (plain text), built from the same `RunReport` as the page, so the two
 * never disagree. Scannable top-down: verdict, what changed, proposals to stop, ranked issues, what
 * the agent did, problems, why (model summary, citation markers removed), data attribution.
 */
import type { Changes } from "./changes.ts";
import { splitSentences, stripCites } from "../report/issues.ts";
import { type RiskyProposal, riskyCounts, riskyProposals } from "../report/review-cards.ts";
import type { RunReport } from "../report/types.ts";
import { safeText } from "../runner/sanitize.ts";
import { MAX_MESSAGE_CHARS, messageButtons } from "./telegram.ts";

export const ATTRIBUTION = "Powered by CoinGecko API";
const MAX_ISSUES = 5;
const MAX_ROWS = 6;
const MAX_RISKY = 3;
const MAX_FINDINGS_PER_PROPOSAL = 3;
const MAX_PROBLEMS = 5;
const MAX_LINE = 280;
const MAX_WHY = 2;

type Line = {
  key?: string;
  headline: string;
  value: string;
  target: string;
  tone: string;
  action: string;
};

export function formatRunMessage(
  report: RunReport,
  extras: { problems?: string[]; reportUrl?: string; maxChars?: number; changes?: Changes } = {},
): string {
  const issues: Line[] = report.issues ?? legacyIssues(report);
  const problems = extras.problems ?? [];
  const risky = riskyProposals(report.reviewFindings);
  const head = [
    verdict(report, issues.length + risky.length),
    [...riskyCounts(risky), counts(issues)].filter(Boolean).join(" · "),
  ]
    .filter(Boolean)
    .join("\n");
  // Rows that get a "Review #N" button skip the URL; every other row keeps its link in the text.
  // Matched by proposal number: the button may open Squads rather than the row's own link.
  const buttoned = new Set(
    messageButtons(report)
      .flat()
      .map((b) => /^Review #(\d+)/.exec(b.text)?.[1])
      .filter((n): n is string => n !== undefined),
  );
  const footer = [
    extras.reportUrl ? `Full report: ${safeText(extras.reportUrl, MAX_LINE)}` : "",
    `${ATTRIBUTION} · Solana ${report.cluster} · ${clock(report.generatedAt)}`,
  ]
    .filter(Boolean)
    .join("\n");
  // Dropped from the end of this list first when the message is too long; head and footer stay.
  const body = [
    // Flagged proposals go first: the length loop drops parts from the end.
    riskyLines(risky),
    changeLines(extras.changes, issues),
    block(
      "Problems",
      problems.slice(0, MAX_PROBLEMS).map((p) => line(p)),
      problems.length - MAX_PROBLEMS,
    ),
    block("", issues.slice(0, MAX_ISSUES).map(issueLine), issues.length - MAX_ISSUES),
    block(
      "What the agent did",
      report.proposals.slice(0, MAX_ROWS).map((p) => rowLine(p, buttoned)),
      report.proposals.length - MAX_ROWS,
    ),
    // With flagged proposals and no treasury issue to act on, the model only repeats the findings.
    risky.length > 0 && !issues.some((i) => i.tone !== "watch") ? "" : why(report),
  ];
  const max = extras.maxChars ?? MAX_MESSAGE_CHARS;
  const parts = [head, ...body, footer];
  while (size(parts) > max && parts.length > 2) parts.splice(parts.length - 2, 1);
  const text = parts.filter((p) => p !== "").join("\n\n");
  if (text.length <= max) return text;
  // Only a tiny custom limit gets here: shorten the head, never the attribution footer.
  const room = max - footer.length - 3;
  return room > 0 ? `${codePoints(head, room)}…\n\n${footer}` : codePoints(footer, max);
}

/** Whole code points, while the UTF-16 length (what Telegram counts) stays within `max`. */
function codePoints(text: string, max: number): string {
  let out = "";
  for (const ch of text) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

function verdict(report: RunReport, count: number): string {
  const label = line(report.multisigLabel);
  return count > 0 ? `${label} needs attention` : `${label} is within policy`;
}

function counts(issues: Line[]): string {
  const n = (tone: string) => issues.filter((i) => i.tone === tone).length;
  return [
    n("blocked") > 0 ? "paused: data stale or missing" : "",
    n("vote") > 0 ? `${n("vote")} ${n("vote") === 1 ? "needs" : "need"} your vote` : "",
    n("fix") > 0 ? `${n("fix")} to fix` : "",
    n("watch") > 0 ? `${n("watch")} to watch` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function changeLines(changes: Changes | undefined, issues: Line[]): string {
  if (!changes) return "";
  const name = (key: string) => issues.find((i) => i.key === key)?.headline ?? kindLabel(key);
  return [
    changes.added.length > 0 ? `New: ${changes.added.map(name).join(", ")}` : "",
    changes.resolved.length > 0 ? `Resolved: ${changes.resolved.map(name).join(", ")}` : "",
  ]
    .filter(Boolean)
    .map((l) => line(l))
    .join("\n");
}

/** Card names for issues that are gone from this run (a resolved issue has no card to look up). */
const KIND_LABELS: Record<string, string> = {
  operating_runway: "Runway",
  operating_volatility: "Price exposure",
  concentration: "Concentration",
  risky_token: "Token risk",
  thin_liquidity: "Pool share",
  weak_time_lock: "Time lock",
  stale_data: "Stale data",
  missing_data: "Missing data",
};

function kindLabel(key: string): string {
  const kind = key.split(":")[0] ?? key;
  return Object.hasOwn(KIND_LABELS, kind) ? KIND_LABELS[kind]! : kind.replaceAll("_", " ");
}

/** Flagged pending proposals come before the issues: one heading each, every finding under it. */
function riskyLines(risky: RiskyProposal[]): string {
  const shown = risky.slice(0, MAX_RISKY).map((g) => {
    const stage = g.stage ? ` (${g.stage.toLowerCase()})` : "";
    const mark = g.verdict === "Do not approve" ? "🛑 " : "";
    // Capped per proposal: an attacker can pad one with instructions, and an over-long message
    // loses whole blocks from the end (see the length loop above).
    const hidden = g.findings.length - MAX_FINDINGS_PER_PROPOSAL;
    return [
      line(`${mark}${g.verdict} ${g.index}${stage}`),
      ...g.findings.slice(0, MAX_FINDINGS_PER_PROPOSAL).map((f) => `  – ${line(f.message)}`),
      hidden > 0 ? `  – and ${hidden} more (see the report)` : "",
    ]
      .filter(Boolean)
      .join("\n");
  });
  const more = risky.length - MAX_RISKY;
  const noun = more === 1 ? "proposal" : "proposals";
  return [...shown, more > 0 ? `and ${more} more flagged ${noun} (see the report)` : ""]
    .filter(Boolean)
    .join("\n\n");
}

function issueLine(i: Line): string {
  const action = i.action ? ` ${i.action}.` : "";
  return line(`${i.headline}: ${i.value} (${i.target}).${action}`);
}

function rowLine(p: RunReport["proposals"][number], buttoned: Set<string>): string {
  const ref = p.index === "—" ? "" : ` ${p.index}`;
  const n = /^#?(\d+)$/.exec(p.index)?.[1];
  const url = p.url && !(n && buttoned.has(n)) ? ` ${safeText(p.url, MAX_LINE)}` : "";
  return `${line(`${p.status}${ref}: ${p.summary}`)}${url}`;
}

/** The model's summary sentences (or its first sentences), without [F#] markers. */
function why(report: RunReport): string {
  const sentences =
    report.summary && report.summary.length > 0
      ? report.summary
      : splitSentences(report.explanation?.text ?? "");
  const text = sentences
    .slice(0, MAX_WHY)
    .map((s) => stripCites(s.text))
    .join(" ");
  const by = report.explanation?.explainedBy === "template" ? " (code template)" : " (model)";
  return text ? `Why${by}: ${line(text, MAX_LINE * 2)}` : "";
}

/** Reports written before issues existed: one line per breach text. */
function legacyIssues(report: RunReport): Line[] {
  return report.breaches.map((b) => ({
    headline: b.kind.replaceAll("_", " "),
    value: b.text,
    target: "see report",
    tone: report.transfersBlocked ? "blocked" : "fix",
    action: "",
  }));
}

function block(title: string, lines: string[], more: number): string {
  if (lines.length === 0) return "";
  const all = more > 0 ? [...lines, `and ${more} more (see the report)`] : lines;
  return [title ? `${title}:` : "", ...all.map((l) => `• ${l}`)].filter(Boolean).join("\n");
}

function line(text: string, max = MAX_LINE): string {
  return safeText(stripCites(text), max);
}

function clock(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.toISOString().slice(11, 16)} UTC`;
}

function size(parts: string[]): number {
  return parts.filter((p) => p !== "").join("\n\n").length;
}
