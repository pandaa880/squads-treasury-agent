/**
 * The run's Telegram message (plain text), built from the same `RunReport` as the page, so the two
 * never disagree. Order: review findings, breaches with their numbers and sources, the explanation
 * (marked llm or template), actions with links, problems, CoinGecko attribution.
 */
import type { RunReport } from "../report/types.ts";

export const ATTRIBUTION = "Market data: CoinGecko (onchain API, GeckoTerminal data).";
const MAX_FINDINGS = 5;

export function formatRunMessage(
  report: RunReport,
  extras: { problems?: string[]; reportUrl?: string } = {},
): string {
  const sections = [
    `Squads Treasury Agent: ${report.multisigLabel}, ${report.generatedAt}`,
    findingsSection(report),
    breachesSection(report),
    explanationSection(report),
    actionsSection(report),
    list("Run problems", extras.problems ?? []),
    extras.reportUrl ? `Report: ${extras.reportUrl}` : "",
    ATTRIBUTION,
  ];
  return sections.filter((s) => s !== "").join("\n\n");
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

function actionsSection(report: RunReport): string {
  if (report.proposals.length === 0) return "Actions: none this run.";
  return list(
    "Actions",
    report.proposals.map((p) => {
      const ref = p.index === "—" ? "" : ` ${p.index}`;
      return `${p.status}${ref}: ${p.summary}${p.url ? ` ${p.url}` : ""}`;
    }),
  );
}

/** Endpoints carry mint lists; the page keeps them in full, the chat message shortens them. */
function shortEndpoint(endpoint: string): string {
  return endpoint.replaceAll(/[1-9A-HJ-NP-Za-km-z]{32,}(,[1-9A-HJ-NP-Za-km-z]{32,})*/g, "…");
}

function list(title: string, lines: string[]): string {
  return lines.length === 0 ? "" : `${title}:\n${lines.map((l) => `- ${l}`).join("\n")}`;
}
