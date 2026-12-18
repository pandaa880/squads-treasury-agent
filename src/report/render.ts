import { esc } from "./escape.ts";
import { safeHttpsUrl } from "./url.ts";
import {
  FACT_SCRIPT,
  factsHtml,
  issuesHtml,
  proposalCardsHtml,
  riskyCardsHtml,
  sourceBarHtml,
  vaultsHtml,
  verdictHtml,
} from "./render-issues.ts";
import { riskyProposals } from "./review-cards.ts";
import { type ReportSource, type RunReport, STATUS } from "./types.ts";

/** CoinGecko attribution guide: "Powered by Coingecko API" linking here, close to the data. */
const COINGECKO_API_URL = "https://www.coingecko.com/en/api/";

/** Stylesheet built by `pnpm report:css` (Tailwind CLI), next to report.html. */
export const STYLESHEET_HREF = "report.css";

// Styling is Tailwind utility classes only. Every class string is a literal in
// this file so the Tailwind CLI (`@source "./render.ts"`) finds it; never build
// class names from report data.

/** Shared look of every badge; the colour comes from BADGE_CLASSES. */
export const BADGE_BASE_CLASS =
  "inline-flex shrink-0 items-center justify-self-start rounded-full border px-2 text-xs/5 font-medium whitespace-nowrap";

/** Badge colour for any kind that is not an own key of BADGE_CLASSES. */
export const NEUTRAL_BADGE_CLASS =
  "border-zinc-300 bg-zinc-100 text-zinc-800 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200";

const TONE = {
  red: "border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200",
  orange:
    "border-orange-200 bg-orange-50 text-orange-900 dark:border-orange-800 dark:bg-orange-950 dark:text-orange-200",
  amber:
    "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200",
  sky: "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-200",
  emerald:
    "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  violet:
    "border-violet-200 bg-violet-50 text-violet-900 dark:border-violet-800 dark:bg-violet-950 dark:text-violet-200",
} as const;

/**
 * Badge colour classes come only from this allowlist. A kind that is not an
 * own key here gets NEUTRAL_BADGE_CLASS, so no report data ever lands in a
 * class attribute. The badge text always names the kind: colour is never the
 * only signal.
 */
export const BADGE_CLASSES: Readonly<Record<string, string>> = {
  // review-finding severity
  critical: TONE.red,
  high: TONE.orange,
  medium: TONE.amber,
  info: TONE.sky,
  // remedy kind
  transfer: TONE.emerald,
  alert: NEUTRAL_BADGE_CLASS,
  // cluster
  devnet: TONE.violet,
  "mainnet-beta": TONE.emerald,
  // proposal status (Squads v4 ProposalStatus): approved/executing are one step from moving funds
  Draft: NEUTRAL_BADGE_CLASS,
  Active: NEUTRAL_BADGE_CLASS,
  Approved: TONE.amber,
  Executing: TONE.amber,
  Executed: TONE.emerald,
  Rejected: NEUTRAL_BADGE_CLASS,
  Cancelled: NEUTRAL_BADGE_CLASS,
  // runner action status (src/runner/report.ts); dry-run labels stay neutral
  "proposed this run": TONE.sky,
  "already proposed": NEUTRAL_BADGE_CLASS,
  "moved via spending limit": TONE.emerald,
  failed: TONE.red,
};

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700 dark:focus-visible:outline-sky-300";
const LINK = `rounded-sm font-medium text-sky-800 underline decoration-sky-800/40 underline-offset-2 wrap-anywhere hover:decoration-sky-800 dark:text-sky-300 dark:decoration-sky-300/40 dark:hover:decoration-sky-300 ${FOCUS}`;
const MUTED = "text-zinc-600 dark:text-zinc-400";
const EMPTY = "text-sm text-zinc-600 dark:text-zinc-400";
const LIST = "divide-y divide-zinc-200 dark:divide-zinc-800";
/** Badge column + text column; subgrid lines every badge up in one column. */
const BADGE_LIST = `grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 ${LIST}`;
const BADGE_ITEM = "col-span-2 grid grid-cols-subgrid items-baseline py-2.5 first:pt-0 last:pb-0";
const TEXT = "wrap-anywhere text-pretty";
const SECTION = "mt-10";
const H2 = "mb-3 text-base/6 font-semibold text-balance text-zinc-950 dark:text-white";
const NUM = "text-right tabular-nums whitespace-nowrap";
const TH = "px-2 py-2 text-left font-medium sm:px-3";
const TD = "px-2 py-2 align-top sm:px-3";

/** Render a URL: a link only when it is a https URL with a host, otherwise plain text. */
function linkOrText(url: string): string {
  if (!safeHttpsUrl(url)) return esc(url);
  return `<a class="${LINK}" href="${esc(url)}" rel="noopener noreferrer">${esc(url)}</a>`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad2 = (n: number): string => String(n).padStart(2, "0");

/**
 * An ISO timestamp as readable UTC ("12 Dec 2026, 03:11:28 UTC") inside <time datetime>.
 * Anything that is not a full ISO date-time is shown as-is (escaped).
 */
export function timeHtml(iso: string): string {
  const ms = /^\d{4}-\d{2}-\d{2}T/.test(iso) ? Date.parse(iso) : Number.NaN;
  if (Number.isNaN(ms)) return esc(iso);
  const d = new Date(ms);
  const text = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} UTC`;
  return `<time datetime="${esc(d.toISOString())}">${text}</time>`;
}

/** Attribution line placed right below CoinGecko-sourced data (attribution guide). */
function attributionHtml(): string {
  return `<p class="mt-2 text-xs/5 ${MUTED}"><a class="${LINK}" href="${COINGECKO_API_URL}" rel="noopener noreferrer">Powered by CoinGecko API</a></p>`;
}

function badge(label: string, kind: string): string {
  const cls = Object.hasOwn(BADGE_CLASSES, kind) ? BADGE_CLASSES[kind] : NEUTRAL_BADGE_CLASS;
  return `<span class="${BADGE_BASE_CLASS} ${cls}">${esc(label)}</span>`;
}

function empty(text: string): string {
  return `<p class="${EMPTY}">${text}</p>`;
}

/** A list where each item is a badge followed by its text block. */
function badgeList(items: { badge: string; body: string }[]): string {
  const lis = items
    .map((i) => `<li class="${BADGE_ITEM}">${i.badge}<div class="min-w-0">${i.body}</div></li>`)
    .join("\n");
  return `<ul class="${BADGE_LIST}">${lis}</ul>`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** One line of counts under the title, computed by code from the report arrays. */
function summaryHtml(report: RunReport): string {
  const parts = [
    plural(report.reviewFindings.length, "review finding", "review findings"),
    plural(report.breaches.length, "policy breach", "policy breaches"),
    plural(report.proposals.length, "proposal", "proposals"),
  ];
  return `<p class="mt-2 text-sm ${MUTED}">${parts.join(" · ")}</p>`;
}

function findingsHtml(findings: RunReport["reviewFindings"]): string {
  if (findings.length === 0) return empty("No findings");
  return badgeList(
    findings.map((f) => ({
      badge: badge(f.severity, f.severity),
      body: `<p class="${TEXT}">${esc(f.message)}</p><p class="text-sm ${MUTED}">Proposal ${esc(f.proposalIndex)}</p>`,
    })),
  );
}

function sourcesHtml(sources: ReportSource[]): string {
  if (sources.length === 0) return "";
  const items = sources
    .map(
      (s) =>
        `<li><span class="font-mono wrap-anywhere">${esc(s.endpoint)}</span> <span class="whitespace-nowrap">· fetched ${timeHtml(s.fetchedAt)}</span></li>`,
    )
    .join("\n");
  return `<ul class="mt-1.5 space-y-1 text-xs/5 ${MUTED}">${items}</ul>`;
}

function breachesHtml(breaches: RunReport["breaches"]): string {
  if (breaches.length === 0) return empty("No breaches");
  const items = breaches
    .map(
      (b) =>
        `<li class="py-2.5 first:pt-0 last:pb-0"><p class="max-w-prose ${TEXT}"><strong class="font-semibold">${esc(b.kind)}</strong>: ${esc(b.text)}</p>${sourcesHtml(b.sources)}</li>`,
    )
    .join("\n");
  return `<ul class="${LIST}">${items}</ul>${attributionHtml()}`;
}

function planHtml(remedies: RunReport["remedies"], transfersBlocked: boolean): string {
  const banner = transfersBlocked
    ? `<p class="mb-3 rounded-md border px-3 py-2 text-sm font-semibold ${TONE.red}">Data stale or missing: no transfers proposed</p>`
    : "";
  const body =
    remedies.length === 0
      ? empty("No remedies")
      : badgeList(
          remedies.map((r) => ({
            badge: badge(r.kind, r.kind),
            body: `<p class="${TEXT}">${esc(r.text)}</p>`,
          })),
        );
  return `${banner}${body}`;
}

function explanationHtml(explanation: RunReport["explanation"]): string {
  if (explanation === null) return empty("No explanation");
  return `<p class="max-w-prose ${TEXT}">${esc(explanation.text)}</p><p class="mt-2 text-sm ${MUTED}">Explained by: ${esc(explanation.explainedBy)}</p>`;
}

function proposalsHtml(proposals: RunReport["proposals"]): string {
  if (proposals.length === 0) return empty("No proposals");
  return badgeList(
    proposals.map((p) => ({
      badge: badge(p.status, p.status),
      body: `<p class="font-medium">Proposal ${esc(p.index)}</p><p class="${TEXT}">${esc(p.summary)}</p><p class="mt-1 text-sm wrap-anywhere">${linkOrText(p.url)}</p>`,
    })),
  );
}

function holdingsHtml(holdings: RunReport["holdings"]): string {
  if (holdings.length === 0) return empty("No holdings");
  const rows = holdings
    .map(
      (h) =>
        `<tr><td class="${TD} tabular-nums">${esc(String(h.vault))}</td><td class="${TD} font-medium">${esc(h.symbol)}</td><td class="${TD}">${esc(h.standsFor)}</td><td class="${TD} ${NUM}">${esc(h.amount)}</td><td class="${TD} ${NUM}">${h.valueUsd === null ? `<span class="${MUTED}" aria-hidden="true">—</span><span class="sr-only">No price</span>` : esc(h.valueUsd)}</td></tr>`,
    )
    .join("\n");
  return `<div class="relative overflow-x-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900 ${FOCUS}" tabindex="0" role="region" aria-label="Holdings"><table class="w-full border-collapse text-sm"><caption class="sr-only">Holdings</caption><thead class="border-b border-zinc-200 bg-zinc-100 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300"><tr><th scope="col" class="${TH}">Vault</th><th scope="col" class="${TH}">Symbol</th><th scope="col" class="${TH}">Stands for</th><th scope="col" class="${TH} ${NUM}">Amount</th><th scope="col" class="${TH} ${NUM}">Value (USD)</th></tr></thead><tbody class="${LIST}">${rows}</tbody></table></div>`;
}

function section(id: string, title: string, body: string): string {
  return `<section class="${SECTION}" aria-labelledby="${id}">
  <h2 id="${id}" class="${H2}">${title}</h2>
  ${body}
</section>`;
}

function legacyTitle(report: RunReport): string {
  return `<h1 class="mt-3 text-2xl/8 font-semibold tracking-tight text-balance wrap-anywhere text-zinc-950 sm:text-3xl/9 dark:text-white">${esc(report.multisigLabel)}</h1>
  ${summaryHtml(report)}`;
}

/** Reports written before D7 (no issues): the original section list. */
function legacyBody(report: RunReport): string {
  return `
${section("review", "Proposal review", findingsHtml(report.reviewFindings))}

${section("breaches", "Policy breaches", breachesHtml(report.breaches))}

${section("plan", "Plan", planHtml(report.remedies, report.transfersBlocked))}

${section("explanation", "Agent explanation", explanationHtml(report.explanation))}

${section("proposals", "Proposals", proposalsHtml(report.proposals))}
`;
}

/** D7: a pending-proposal warning first, then ranked issues, the model's summary, actions. */
function redesignedBody(report: RunReport, issues: NonNullable<RunReport["issues"]>): string {
  const facts = report.facts ?? [];
  const risky = riskyProposals(report.reviewFindings);
  // A summary that cites no figure repeats what the cards say ("alert only"): leave it out.
  const summary = (report.summary ?? [])
    .filter((s) => s.cites.length > 0)
    .map((s) => esc(s.text.replaceAll(/\s?\[F\d+\]/g, "")))
    .join(" ");
  return `
${risky.length > 0 ? section("review", "Before you approve anything", `<ol class="space-y-4" aria-label="Flagged pending proposals, most dangerous first">\n${riskyCardsHtml(risky, report.squadsUrl)}\n</ol>`) : ""}
${issuesHtml(issues, facts)}
${issues.length > 0 || facts.length > 0 ? attributionHtml() : ""}
${summary ? `<p class="mt-6 max-w-prose text-pretty ${MUTED}">${summary}</p>` : ""}
${report.explanation && summary ? `<p class="mt-2 text-xs ${MUTED}">Sentences written by ${report.explanation.explainedBy === "llm" ? "the model, every figure checked against its source" : "the code template (model not used this run)"}.</p>` : ""}
${section("proposals", report.proposals.some((p) => VOTE_STATUSES.has(p.status)) ? "Proposed for your vote" : "What the agent did", proposalCardsHtml(report.proposals, report.squadsUrl))}
${sourceBarHtml(facts)}
${factsHtml(facts)}
`;
}

/** Statuses of proposals that wait for the members' vote; other rows (spent, dry run, failed) don't. */
const VOTE_STATUSES = new Set<string>([STATUS.proposed, STATUS.alreadyProposed]);

export function renderReport(report: RunReport): string {
  const devnetNote =
    report.cluster === "devnet"
      ? `<p class="mt-3 max-w-prose text-sm text-pretty ${MUTED}">Devnet test tokens are priced by the mainnet token they stand for (${report.vaults ? "in brackets" : "shown in 'Stands for'"}).</p>`
      : "";
  return `<!doctype html>
<html lang="en" class="scheme-light-dark bg-zinc-50 dark:bg-zinc-950">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(report.multisigLabel)} — treasury report</title>
<link rel="stylesheet" href="${STYLESHEET_HREF}">
</head>
<body class="font-sans text-base/7 text-zinc-900 antialiased selection:bg-sky-200 selection:text-zinc-950 dark:text-zinc-100 dark:selection:bg-sky-800 dark:selection:text-white">
<main class="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
<header class="border-b border-zinc-200 pb-6 dark:border-zinc-800">
  <p class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm ${MUTED}">${badge(report.cluster, report.cluster)} <span>Generated ${timeHtml(report.generatedAt)}</span></p>
  ${report.issues ? verdictHtml(report, report.issues) : legacyTitle(report)}
</header>
${report.issues ? redesignedBody(report, report.issues) : legacyBody(report)}

${section("holdings", "Holdings", `${report.vaults ? vaultsHtml(report, report.vaults) : holdingsHtml(report.holdings)}${report.holdings.length > 0 ? attributionHtml() : ""}\n  ${devnetNote}`)}

<footer class="mt-12 space-y-1 border-t border-zinc-200 pt-6 text-sm dark:border-zinc-800">
  <p class="${MUTED}">The agent can only propose. Members approve in Squads.</p>
  <p><a class="${LINK}" href="./">About</a></p>
</footer>
</main>
${report.facts && report.facts.length > 0 ? FACT_SCRIPT : ""}
</body>
</html>
`;
}
