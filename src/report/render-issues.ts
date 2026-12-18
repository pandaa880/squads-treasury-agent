/**
 * The D7 page body: verdict, ranked issue cards with the model's cited sentences, the source of the
 * figure in focus, and the facts list. Every string from the report is escaped; class names are
 * literals (Tailwind scans this file); the inline script only copies text between DOM nodes.
 */
import type { Sentence, Tone } from "./issues.ts";
import { type RiskyProposal, riskyCounts, riskyProposals } from "./review-cards.ts";
import { esc } from "./escape.ts";
import { safeHttpsUrl } from "./url.ts";
import type { ReportFact, ReportIssue, RunReport } from "./types.ts";

const MUTED = "text-zinc-600 dark:text-zinc-400";
const TEXT = "wrap-anywhere text-pretty";
const BUTTON =
  "inline-flex min-h-11 items-center rounded-lg bg-zinc-900 px-3 text-sm font-medium text-white hover:bg-zinc-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300";

const TONE_LABEL: Record<Tone, string> = {
  blocked: "Paused",
  vote: "Needs your vote",
  fix: "Members fix",
  watch: "Watch",
};

const TONE_TAG: Record<Tone, string> = {
  blocked:
    "border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200",
  vote: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200",
  fix: "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-200",
  watch:
    "border-zinc-300 bg-zinc-100 text-zinc-800 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200",
};

const TONE_BAR: Record<Tone, string> = {
  blocked: "[&::-webkit-progress-value]:bg-red-600 [&::-moz-progress-bar]:bg-red-600",
  vote: "[&::-webkit-progress-value]:bg-amber-500 [&::-moz-progress-bar]:bg-amber-500",
  fix: "[&::-webkit-progress-value]:bg-sky-600 [&::-moz-progress-bar]:bg-sky-600",
  watch: "[&::-webkit-progress-value]:bg-zinc-500 [&::-moz-progress-bar]:bg-zinc-500",
};

/** Stagger by rank (literal classes so Tailwind finds them); later cards share the last delay. */
const DELAY = [
  "motion-safe:[animation-delay:80ms]",
  "motion-safe:[animation-delay:140ms]",
  "motion-safe:[animation-delay:200ms]",
  "motion-safe:[animation-delay:260ms]",
  "motion-safe:[animation-delay:320ms]",
];

export function verdictHtml(report: RunReport, issues: ReportIssue[]): string {
  const n = (t: Tone) => issues.filter((i) => i.tone === t).length;
  const parts = [
    n("blocked") > 0 ? "transfers paused: data stale or missing" : "",
    n("vote") > 0 ? `${n("vote")} ${n("vote") === 1 ? "needs" : "need"} your vote` : "",
    n("fix") > 0 ? `${n("fix")} for members to fix` : "",
    n("watch") > 0 ? `${n("watch")} to watch` : "",
  ].filter(Boolean);
  const risky = riskyCounts(riskyProposals(report.reviewFindings));
  parts.unshift(...risky);
  const title = issues.length + risky.length > 0 ? "needs attention" : "is within policy";
  return `<h1 class="mt-3 text-2xl/8 font-semibold tracking-tight text-balance wrap-anywhere text-zinc-950 sm:text-3xl/9 dark:text-white">${esc(report.multisigLabel)} ${title}</h1>
  ${parts.length > 0 ? `<p class="mt-2 text-base ${MUTED}">${esc(parts.join(" · "))}</p>` : ""}`;
}

const SEVERITY_TEXT: Record<RiskyProposal["severity"], string> = {
  critical: "text-red-700 dark:text-red-400",
  high: "text-amber-700 dark:text-amber-400",
  medium: "text-zinc-600 dark:text-zinc-400",
};

const VERDICT_TAG: Record<RiskyProposal["severity"], string> = {
  critical:
    "border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200",
  high: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200",
  medium: "border-zinc-300 text-zinc-700 dark:border-zinc-700 dark:text-zinc-300",
};

/** One card per flagged pending proposal: what it does, how close it is to executing, why, and a link. */
/** "Review #N in Squads" when the report has a Squads link, plus a small on-chain link; else on-chain only. */
function reviewLinksHtml(n: string, url: string, squadsUrl: string | undefined): string {
  const squads = squadsUrl && safeHttpsUrl(squadsUrl) ? squadsUrl : null;
  const chain = safeHttpsUrl(url) ? url : null;
  if (!squads)
    return chain
      ? `<a class="${BUTTON}" href="${esc(chain)}" rel="noopener noreferrer">Review #${esc(n)}</a>`
      : "";
  const onChain = chain
    ? `<a class="text-sm underline underline-offset-2 ${MUTED} hover:text-zinc-950 dark:hover:text-white" href="${esc(chain)}" rel="noopener noreferrer">#${esc(n)} on-chain</a>`
    : "";
  return `<span class="inline-flex flex-wrap items-center gap-3"><a class="${BUTTON}" href="${esc(squads)}" rel="noopener noreferrer">Review #${esc(n)} in Squads</a>${onChain}</span>`;
}

export function riskyCardsHtml(groups: RiskyProposal[], squadsUrl?: string): string {
  return groups
    .map((g, i) => {
      const n = g.index.replace(/^#/, "");
      const stop = g.verdict === "Do not approve";
      const findings = g.findings
        .map(
          (f) => `<li class="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 py-2">
      <span class="font-mono text-xs/6 font-medium uppercase ${SEVERITY_TEXT[f.severity]}">${f.severity}</span>
      <span class="${TEXT}">${esc(f.message)}</span>
    </li>`,
        )
        .join("\n");
      const stage = g.stage
        ? `<p class="mt-2 flex items-center gap-2 text-sm"><span class="inline-flex gap-1" aria-hidden="true"><span class="h-1.5 w-5 rounded-full ${stop ? "bg-red-600" : "bg-amber-500"}"></span><span class="h-1.5 w-5 rounded-full bg-zinc-300 dark:bg-zinc-700"></span></span><span class="font-medium text-zinc-950 dark:text-white">${esc(g.stage)}</span></p>`
        : "";
      const links = reviewLinksHtml(n, g.url, squadsUrl);
      const button = links ? `<div class="mt-3">${links}</div>` : "";
      const figure = g.figure
        ? `\n  <p class="mt-3 flex flex-wrap items-baseline gap-x-2"><span class="text-2xl/8 font-semibold tracking-tight tabular-nums text-zinc-950 dark:text-white">${esc(g.figure.value)}</span><span class="text-sm ${MUTED} ${TEXT}">${esc(g.figure.context)}</span></p>`
        : "";
      return `<li data-risky-proposal class="rounded-xl border bg-white p-4 shadow-xs sm:p-5 dark:bg-zinc-900 ${stop ? "border-red-300 shadow-[inset_3px_0_0_var(--color-red-600)] dark:border-red-900" : "border-amber-300 shadow-[inset_3px_0_0_var(--color-amber-500)] dark:border-amber-900"} motion-safe:animate-rise ${DELAY[Math.min(i, DELAY.length - 1)]}">
  <div class="flex flex-wrap items-center gap-2">
    <h3 class="text-base/6 font-semibold text-zinc-950 dark:text-white ${TEXT}">#${esc(n)} · ${esc(g.title)}</h3>
    <span class="ml-auto inline-flex rounded-full border px-2 text-xs/5 font-medium ${VERDICT_TAG[g.severity]}">${esc(g.verdict)}</span>
  </div>${figure}
  ${stage}
  <ul class="mt-2 divide-y divide-zinc-200 text-[0.95rem]/6 dark:divide-zinc-800">
    ${findings}
  </ul>
  ${button}
</li>`;
    })
    .join("\n");
}

export function issuesHtml(issues: ReportIssue[], facts: ReportFact[]): string {
  if (issues.length === 0) return "";
  const known = new Set(facts.map((f) => f.id));
  const cards = issues
    .toSorted((a, b) => a.rank - b.rank)
    .map((issue, i) => cardHtml(issue, i, known))
    .join("\n");
  return `<ol class="mt-8 space-y-4" aria-label="Issues, most urgent first">\n${cards}\n</ol>`;
}

function cardHtml(issue: ReportIssue, i: number, known: Set<string>): string {
  const delay = DELAY[Math.min(i, DELAY.length - 1)];
  const said =
    issue.sentences.length > 0
      ? `<ul class="mt-3 space-y-1.5 text-[0.95rem]/6">${issue.sentences.map((s) => `<li class="${TEXT}">${sentenceHtml(s, known)}</li>`).join("")}</ul>`
      : "";
  return `<li class="rounded-xl border border-zinc-200 bg-white p-4 shadow-xs sm:p-5 dark:border-zinc-800 dark:bg-zinc-900 motion-safe:animate-rise ${delay}">
  <div class="flex flex-wrap items-center gap-2">
    <span class="inline-flex size-6 items-center justify-center rounded-full bg-zinc-900 text-xs font-semibold text-white tabular-nums dark:bg-zinc-100 dark:text-zinc-900">${issue.rank}</span>
    <h2 class="text-base/6 font-semibold text-zinc-950 dark:text-white ${TEXT}">${esc(issue.headline)}</h2>
    <span class="ml-auto inline-flex rounded-full border px-2 text-xs/5 font-medium ${TONE_TAG[issue.tone]}">${TONE_LABEL[issue.tone]}</span>
  </div>
  <p class="mt-3 flex flex-wrap items-baseline gap-x-2"><span class="text-2xl/8 font-semibold tracking-tight tabular-nums text-zinc-950 dark:text-white">${esc(issue.value)}</span><span class="text-sm ${MUTED} ${TEXT}">${esc(issue.target)}</span></p>
  ${meterHtml(issue)}
  ${said}
  <p class="mt-3 text-sm font-medium text-zinc-900 dark:text-zinc-100">→ ${esc(issue.action)}</p>
</li>`;
}

/** A native progress bar (no inline style): value against the larger of value and limit. */
function meterHtml(issue: ReportIssue): string {
  if (issue.meterBps === null || issue.limitBps === null) return "";
  const value = Number(issue.meterBps);
  const limit = Number(issue.limitBps);
  if (!Number.isFinite(value) || !Number.isFinite(limit) || limit <= 0) return "";
  const max = Math.max(value, limit) * 1.1;
  return `<progress class="mt-3 block h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800 [&::-webkit-progress-bar]:bg-transparent ${TONE_BAR[issue.tone]}" value="${value}" max="${max}" aria-label="${esc(issue.headline)}: ${esc(issue.value)} (${esc(issue.target)})"></progress>`;
}

/** "[F3]" becomes a button showing the cited figure's source; unknown ids stay as text. */
function sentenceHtml(s: Sentence, known: Set<string>): string {
  return s.text
    .split(/(\[F\d+\])/)
    .map((part) => {
      const id = /^\[(F\d+)\]$/.exec(part)?.[1];
      if (!id) return esc(part);
      if (!known.has(id)) return esc(part);
      return `<button type="button" data-fact="${id}" class="mx-0.5 rounded-sm px-1 align-baseline font-mono text-[0.7rem] font-medium text-sky-800 ring-1 ring-sky-200 hover:bg-sky-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 dark:text-sky-300 dark:ring-sky-800 dark:hover:bg-sky-950" aria-describedby="fact-source">${id}</button>`;
    })
    .join("");
}

export function sourceBarHtml(facts: ReportFact[]): string {
  if (facts.length === 0) return "";
  return `<aside id="fact-source" aria-live="polite" class="sticky bottom-3 z-10 mt-6 rounded-lg border border-zinc-200 bg-white/95 p-3 text-sm shadow-sm backdrop-blur dark:border-zinc-800 dark:bg-zinc-900/95">
  <p class="${MUTED}" data-source-hint>Tap a figure tag (like F1) to see where its number came from.</p>
  <p class="hidden motion-safe:animate-fade" data-source-body><span class="font-semibold" data-source-label></span>: <span class="tabular-nums" data-source-value></span><br><span class="font-mono text-xs ${MUTED} wrap-anywhere" data-source-where></span></p>
</aside>`;
}

export function factsHtml(facts: ReportFact[]): string {
  if (facts.length === 0) return "";
  const rows = facts
    .map(
      (
        f,
      ) => `<li id="fact-${esc(f.id)}" data-fact-row="${esc(f.id)}" class="grid grid-cols-[3rem_minmax(0,1fr)] gap-x-3 py-2">
    <span class="font-mono text-xs/6 font-medium ${MUTED}">${esc(f.id)}</span>
    <span><span class="font-medium" data-k="label">${esc(f.label)}</span>: <span class="tabular-nums" data-k="value">${esc(f.value)}</span><br><span class="font-mono text-xs ${MUTED} wrap-anywhere" data-k="where">${esc(f.endpoint)} @ ${esc(f.fetchedAt)}</span></span>
  </li>`,
    )
    .join("\n");
  return `<details class="mt-10 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
  <summary class="cursor-pointer text-sm font-semibold">Every figure and its source (${facts.length})</summary>
  <ol class="mt-3 divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
${rows}
  </ol>
</details>`;
}

/** Copies a fact row's text into the source bar on tap or focus. No HTML is built from data. */
export const FACT_SCRIPT = `<script type="module">
(() => {
  const bar = document.getElementById("fact-source");
  if (!bar) return;
  const body = bar.querySelector("[data-source-body]");
  const hint = bar.querySelector("[data-source-hint]");
  const show = (id) => {
    const row = document.querySelector('[data-fact-row="' + CSS.escape(id) + '"]');
    if (!row) return;
    for (const k of ["label", "value", "where"]) {
      bar.querySelector("[data-source-" + k + "]").textContent = row.querySelector('[data-k="' + k + '"]').textContent;
    }
    hint.classList.add("hidden");
    body.classList.remove("hidden");
    body.getAnimations().forEach((a) => { a.cancel(); a.play(); });
  };
  for (const b of document.querySelectorAll("button[data-fact]")) {
    b.addEventListener("click", () => show(b.dataset.fact));
    b.addEventListener("focus", () => show(b.dataset.fact));
  }
})();
</script>`;

const VAULT_LABEL: Record<string, string> = {
  operating: "Operating vault",
  reserve: "Reserve vault",
};

/** One card per vault: its total, then each token held with its share of the vault (zero rows hidden). */
export function vaultsHtml(report: RunReport, vaults: NonNullable<RunReport["vaults"]>): string {
  const cards = vaults
    .map((v) => {
      const rows = report.holdings.filter((h) => h.vault === v.index && !isZero(h.amount));
      const name = Object.hasOwn(VAULT_LABEL, v.name)
        ? VAULT_LABEL[v.name]!
        : `${esc(v.name)} vault`;
      const body =
        rows.length === 0
          ? `<p class="mt-3 text-sm ${MUTED}">Empty</p>`
          : `<ul class="mt-3 space-y-3">${rows.map(holdingRowHtml).join("")}</ul>`;
      return `<section class="rounded-xl border border-zinc-200 bg-white p-4 sm:p-5 dark:border-zinc-800 dark:bg-zinc-900" aria-label="${name}">
  <div class="flex items-baseline justify-between gap-3"><h3 class="font-semibold text-zinc-950 dark:text-white">${name}</h3><p class="text-lg font-semibold tabular-nums">${esc(v.totalUsd)}</p></div>
  ${body}
</section>`;
    })
    .join("\n");
  return `<div class="grid gap-4 sm:grid-cols-2">${cards}</div>`;
}

function holdingRowHtml(h: RunReport["holdings"][number]): string {
  const value = h.valueUsd === null ? "no price" : esc(h.valueUsd);
  const stands =
    h.standsFor === h.symbol ? "" : ` <span class="text-xs ${MUTED}">(${esc(h.standsFor)})</span>`;
  const share =
    h.shareBps === undefined || h.shareBps === null
      ? ""
      : `<progress class="mt-1.5 block h-1 w-full appearance-none overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800 [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-sky-600 [&::-moz-progress-bar]:bg-sky-600" value="${esc(h.shareBps)}" max="10000" aria-label="${esc(h.symbol)} share of vault"></progress>`;
  return `<li>
    <div class="flex items-baseline justify-between gap-3 text-sm"><span><span class="font-medium">${esc(h.symbol)}</span>${stands} <span class="tabular-nums ${MUTED}">${esc(h.amount)}</span></span><span class="tabular-nums">${value}</span></div>
    ${share}
  </li>`;
}

function isZero(amount: string): boolean {
  return /^[0,.]+$/.test(amount);
}

/** Proposals with a number get a "Review #N" button (https only); other rows are plain text. */
export function proposalCardsHtml(proposals: RunReport["proposals"], squadsUrl?: string): string {
  if (proposals.length === 0) return `<p class="text-sm ${MUTED}">Nothing proposed this run.</p>`;
  const rows = proposals
    .map((p) => {
      const n = /^#?(\d+)$/.exec(p.index)?.[1];
      const button = n
        ? reviewLinksHtml(n, p.url, squadsUrl)
        : safeHttpsUrl(p.url)
          ? `<a class="${BUTTON} shrink-0" href="${esc(p.url)}" rel="noopener noreferrer">View transaction</a>`
          : "";
      return `<li class="flex flex-wrap items-center justify-between gap-3 py-3">
    <div class="min-w-0"><p class="text-xs font-medium uppercase tracking-wide ${MUTED}">${esc(p.status)}${n ? ` · #${n}` : ""}</p><p class="${TEXT}">${esc(p.summary)}</p></div>
    ${button}
  </li>`;
    })
    .join("\n");
  return `<ul class="divide-y divide-zinc-200 dark:divide-zinc-800">${rows}</ul>`;
}
