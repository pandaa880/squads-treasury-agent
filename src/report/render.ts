import type { ReportSource, RunReport } from "./types.ts";

const COINGECKO_API_URL = "https://www.coingecko.com/en/api";

/**
 * Badge class names come only from this allowlist. A kind that is not a key
 * here gets the neutral style, so no report data ever lands in a class
 * attribute.
 */
const BADGE_CLASSES: Readonly<Record<string, string>> = {
  // review-finding severity
  critical: "badge-critical",
  high: "badge-high",
  medium: "badge-medium",
  info: "badge-info",
  // remedy kind
  transfer: "badge-transfer",
  alert: "badge-alert",
  // cluster
  devnet: "badge-devnet",
  "mainnet-beta": "badge-mainnet-beta",
  // proposal status
  Active: "badge-status",
  Draft: "badge-status",
  Voting: "badge-status",
  Executed: "badge-status",
  Rejected: "badge-status",
  Cancelled: "badge-status",
};

/** Escape every string from the report: `& < > " '`. Call on any untrusted value. */
function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Render a URL: a link only when it is a https URL with a host, otherwise plain text. */
function linkOrText(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return esc(url);
  }
  if (parsed.protocol !== "https:" || parsed.host === "") {
    return esc(url);
  }
  return `<a href="${esc(url)}" rel="noopener noreferrer">${esc(url)}</a>`;
}

function badge(label: string, kind: string): string {
  const cls = Object.hasOwn(BADGE_CLASSES, kind) ? BADGE_CLASSES[kind] : "badge-neutral";
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}

function findingsHtml(findings: RunReport["reviewFindings"]): string {
  if (findings.length === 0) return `<p class="empty">No findings</p>`;
  const items = findings
    .map(
      (f) =>
        `<li>${badge(f.severity, f.severity)} <span class="muted">proposal ${esc(f.proposalIndex)}</span> — ${esc(f.message)}</li>`,
    )
    .join("\n");
  return `<ul class="list">${items}</ul>`;
}

function breachesHtml(breaches: RunReport["breaches"]): string {
  if (breaches.length === 0) return `<p class="empty">No breaches</p>`;
  const items = breaches
    .map((b) => {
      const sources =
        b.sources.length === 0
          ? ""
          : `<ul class="sources">${b.sources
              .map(
                (s: ReportSource) =>
                  `<li><span class="muted">${esc(s.endpoint)}</span> · fetched ${esc(s.fetchedAt)}</li>`,
              )
              .join("\n")}</ul>`;
      return `<li><strong>${esc(b.kind)}</strong>: ${esc(b.text)}${sources}</li>`;
    })
    .join("\n");
  return `<ul class="list">${items}</ul>`;
}

function planHtml(remedies: RunReport["remedies"], transfersBlocked: boolean): string {
  const banner = transfersBlocked
    ? `<p class="banner">Data stale or missing: no transfers proposed</p>`
    : "";
  const body =
    remedies.length === 0
      ? `<p class="empty">No remedies</p>`
      : `<ul class="list">${remedies
          .map((r) => `<li>${badge(r.kind, r.kind)} ${esc(r.text)}</li>`)
          .join("\n")}</ul>`;
  return `${banner}${body}`;
}

function explanationHtml(explanation: RunReport["explanation"]): string {
  if (explanation === null) return `<p class="empty">No explanation</p>`;
  return `<p>${esc(explanation.text)}</p><p class="muted">Explained by: ${esc(explanation.explainedBy)}</p>`;
}

function proposalsHtml(proposals: RunReport["proposals"]): string {
  if (proposals.length === 0) return `<p class="empty">No proposals</p>`;
  const items = proposals
    .map(
      (p) =>
        `<li>${badge(p.status, p.status)} proposal ${esc(p.index)} — ${esc(p.summary)} · ${linkOrText(p.url)}</li>`,
    )
    .join("\n");
  return `<ul class="list">${items}</ul>`;
}

function holdingsHtml(holdings: RunReport["holdings"]): string {
  if (holdings.length === 0) return `<p class="empty">No holdings</p>`;
  const rows = holdings
    .map(
      (h) =>
        `<tr><td>${esc(String(h.vault))}</td><td>${esc(h.symbol)}</td><td>${esc(h.standsFor)}</td><td class="num">${esc(h.amount)}</td><td class="num">${h.valueUsd === null ? "—" : esc(h.valueUsd)}</td></tr>`,
    )
    .join("\n");
  return `<div class="table-wrap" tabindex="0" role="region" aria-label="Holdings"><table><caption>Holdings</caption><thead><tr><th scope="col">Vault</th><th scope="col">Symbol</th><th scope="col">Stands for</th><th scope="col" class="num">Amount</th><th scope="col" class="num">Value (USD)</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

const CSS = `
:root {
  color-scheme: light dark;
  --bg: #f6f7f9;
  --card: #ffffff;
  --text: #1b1f24;
  --muted: #5b6472;
  --border: #d8dce1;
  --accent: #1d5bd6;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #101317;
    --card: #1a1f26;
    --text: #e6e9ed;
    --muted: #9aa4b1;
    --border: #2c333d;
    --accent: #6b9cff;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  line-height: 1.55;
  background: var(--bg);
  color: var(--text);
}
main { max-width: 44rem; margin: 0 auto; padding: 1rem 1rem 2rem; }
header { border-bottom: 1px solid var(--border); padding-bottom: 0.75rem; margin-bottom: 1rem; }
h1 { font-size: 1.4rem; margin: 0.25rem 0; overflow-wrap: anywhere; }
h2 { font-size: 1.1rem; margin: 0 0 0.5rem; }
section {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  padding: 0.75rem 1rem;
  margin-bottom: 1rem;
}
footer { text-align: center; color: var(--muted); padding: 1rem 0; }
a { color: var(--accent); overflow-wrap: anywhere; }
.meta { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
.muted { color: var(--muted); }
.badge {
  display: inline-block;
  font-size: 0.75rem;
  font-weight: 600;
  padding: 0.05rem 0.5rem;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
}
.badge-critical { background: #fdecea; color: #b3261e; border-color: #f2b8b5; }
.badge-high { background: #fef0e0; color: #9a5b00; border-color: #f6d3a6; }
.badge-medium { background: #fff8e1; color: #8a6d00; border-color: #f2e2a4; }
.badge-info { background: #e7f0fe; color: #1a56c4; border-color: #b8d1fb; }
.badge-transfer { background: #e6f4ea; color: #137333; border-color: #a9d9b4; }
.badge-alert { background: var(--bg); color: var(--text); border-color: var(--border); }
.badge-devnet { background: #f0e9fd; color: #6b3ab8; border-color: #d6c4f0; }
.badge-mainnet-beta { background: #e6f4ea; color: #137333; border-color: #a9d9b4; }
.badge-status { background: var(--bg); color: var(--text); border-color: var(--border); }
.badge-neutral { background: var(--bg); color: var(--text); border-color: var(--border); }
@media (prefers-color-scheme: dark) {
  .badge-critical { background: #3a1c1a; color: #f6b8b3; border-color: #6e2f2a; }
  .badge-high { background: #3a2a14; color: #f6c98a; border-color: #6e4c1e; }
  .badge-medium { background: #332b10; color: #e6cf78; border-color: #5e5220; }
  .badge-info { background: #16283f; color: #a8c7ff; border-color: #2a4a74; }
  .badge-transfer { background: #14301f; color: #9fe0b3; border-color: #2a5c3c; }
  .badge-devnet { background: #281a45; color: #cbb3f0; border-color: #4a3480; }
  .badge-mainnet-beta { background: #14301f; color: #9fe0b3; border-color: #2a5c3c; }
}
.list { margin: 0; padding-left: 1.25rem; }
.list li { margin: 0.35rem 0; overflow-wrap: anywhere; }
.sources { margin: 0.25rem 0 0; padding-left: 1rem; font-size: 0.85rem; }
.sources li { margin: 0.1rem 0; }
.empty { color: var(--muted); margin: 0.25rem 0; }
.banner {
  background: #fdecea;
  color: #b3261e;
  border: 1px solid #f2b8b5;
  border-radius: 0.5rem;
  padding: 0.5rem 0.75rem;
  font-weight: 600;
  margin: 0 0 0.5rem;
}
@media (prefers-color-scheme: dark) {
  .banner { background: #3a1c1a; color: #f6b8b3; border-color: #6e2f2a; }
}
.note { font-size: 0.85rem; color: var(--muted); margin: 0.5rem 0 0; }
.table-wrap { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-size: 0.9rem; }
caption { text-align: left; font-weight: 600; padding: 0.4rem 0; }
th, td { text-align: left; padding: 0.4rem 0.5rem; border-bottom: 1px solid var(--border); }
th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
td { overflow-wrap: anywhere; }
`;

export function renderReport(report: RunReport): string {
  const devnetNote =
    report.cluster === "devnet"
      ? `<p class="note">Devnet test tokens are priced by the mainnet token they stand for (shown in 'Stands for').</p>`
      : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(report.multisigLabel)} — treasury report</title>
<style>${CSS}</style>
</head>
<body>
<main>
<header>
  <h1>${esc(report.multisigLabel)}</h1>
  <p class="meta">${badge(report.cluster, report.cluster)} <span class="muted">Generated ${esc(report.generatedAt)}</span></p>
</header>

<section>
  <h2>Proposal review</h2>
  ${findingsHtml(report.reviewFindings)}
</section>

<section>
  <h2>Policy breaches</h2>
  ${breachesHtml(report.breaches)}
</section>

<section>
  <h2>Plan</h2>
  ${planHtml(report.remedies, report.transfersBlocked)}
</section>

<section>
  <h2>Agent explanation</h2>
  ${explanationHtml(report.explanation)}
</section>

<section>
  <h2>Proposals</h2>
  ${proposalsHtml(report.proposals)}
</section>

<section>
  <h2>Holdings</h2>
  ${holdingsHtml(report.holdings)}
  ${devnetNote}
</section>

<footer>
  <p><a href="${COINGECKO_API_URL}" rel="noopener noreferrer">Data provided by CoinGecko</a></p>
  <p class="muted">The agent can only propose. Members approve in Squads.</p>
</footer>
</main>
</body>
</html>
`;
}
