import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  BADGE_BASE_CLASS,
  BADGE_CLASSES,
  NEUTRAL_BADGE_CLASS,
  renderReport,
} from "../src/report/render.ts";
import type { RunReport } from "../src/report/types.ts";

const neutralBadge = `class="${BADGE_BASE_CLASS} ${NEUTRAL_BADGE_CLASS}"`;

/** Every class attribute on a badge span (they all start with the badge base). */
function badgeClassAttrs(html: string): string[] {
  return [...html.matchAll(/<span class="([^"]*)">/g)]
    .map((m) => m[1])
    .filter((cls) => cls.startsWith(`${BADGE_BASE_CLASS} `));
}

const emptyReport: RunReport = {
  generatedAt: "2026-12-12T00:00:00.000Z",
  cluster: "devnet",
  multisigLabel: "Demo treasury (devnet)",
  holdings: [],
  breaches: [],
  remedies: [],
  transfersBlocked: false,
  explanation: null,
  proposals: [],
  reviewFindings: [],
};

describe("renderReport", () => {
  it("escapes every untrusted field with a distinct marker per field", () => {
    const report = {
      generatedAt: "g?a",
      cluster: "devnet",
      multisigLabel: "</title><b>ML</b>",
      holdings: [{ vault: 0, symbol: "<S>", standsFor: 's"f', amount: "a't", valueUsd: "v&u" }],
      breaches: [
        {
          kind: "k<k",
          text: "t>t",
          sources: [{ endpoint: 'e"e', fetchedAt: "f'f" }],
        },
      ],
      remedies: [{ kind: "transfer", text: "r&r" }],
      transfersBlocked: false,
      explanation: { text: "x<x", explainedBy: "llm" },
      proposals: [{ index: 'i"i', status: "s's", url: "u<u", summary: "m>m" }],
      reviewFindings: [{ proposalIndex: 'p"p', severity: "info", message: "msg'msg" }],
    } as unknown as RunReport;

    const html = renderReport(report);

    for (const escaped of [
      "g?a", // generatedAt
      "&lt;/title&gt;&lt;b&gt;ML&lt;/b&gt;", // multisigLabel incl. </title>
      "&lt;S&gt;", // holding symbol
      "s&quot;f", // holding standsFor (double quote)
      "a&#39;t", // holding amount (single quote)
      "v&amp;u", // holding valueUsd (ampersand)
      "k&lt;k", // breach kind
      "t&gt;t", // breach text
      "e&quot;e", // source endpoint (double quote)
      "f&#39;f", // source fetchedAt (single quote)
      "r&amp;r", // remedy text
      "x&lt;x", // explanation text
      "i&quot;i", // proposal index (double quote)
      "s&#39;s", // proposal status (single quote)
      "u&lt;u", // proposal url (non-link, still escaped)
      "m&gt;m", // proposal summary
      "p&quot;p", // finding proposalIndex (double quote)
      "msg&#39;msg", // finding message (single quote)
    ]) {
      expect(html).toContain(escaped);
    }
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
  });

  it("escapes quotes inside an https URL in the href", () => {
    const report: RunReport = {
      ...emptyReport,
      proposals: [
        { index: "1", status: "Active", url: 'https://example.com/a?x="y"', summary: "ok" },
      ],
    };
    const html = renderReport(report);
    expect(html).toContain('href="https://example.com/a?x=&quot;y&quot;"');
    expect(html).not.toContain('href="https://example.com/a?x="y""');
  });

  it("links only https URLs with a host", () => {
    const report: RunReport = {
      ...emptyReport,
      proposals: [
        { index: "1", status: "Active", url: "https://app.squads.so/example", summary: "good" },
        {
          index: "2",
          status: "Active",
          url: "data:text/html,<script>alert(1)</script>",
          summary: "data",
        },
        { index: "3", status: "Active", url: "JAVASCRIPT:alert(1)", summary: "js" },
        { index: "4", status: "Active", url: "//host/path", summary: "no-scheme" },
        { index: "5", status: "Active", url: "https://", summary: "no-host" },
      ],
    };
    const html = renderReport(report);
    expect(html).toContain('href="https://app.squads.so/example"');
    expect(html).not.toContain('href="data:');
    expect(html).not.toContain('href="JAVASCRIPT:');
    expect(html).not.toContain('href="//host');
    expect(html).not.toContain('href="https://"');
    expect(html).not.toContain("<script");
  });

  it("does not read inherited keys as badge classes", () => {
    const report = {
      ...emptyReport,
      reviewFindings: [{ proposalIndex: "1", severity: "constructor", message: "m" }],
    } as unknown as RunReport;
    const html = renderReport(report);
    expect(html).toContain(neutralBadge);
    expect(html).not.toContain("native code");
  });

  it("maps an unknown bad-severity kind to the neutral class with no injected class", () => {
    const report = {
      ...emptyReport,
      reviewFindings: [{ proposalIndex: "1", severity: 'x" onmouseover="evil', message: "m" }],
    } as unknown as RunReport;
    const html = renderReport(report);
    expect(html).toContain(neutralBadge);
    expect(html).toContain("x&quot; onmouseover=&quot;evil");
    for (const m of html.matchAll(/class="([^"]*)"/g)) {
      expect(m[1]).not.toMatch(/evil|onmouseover|&quot;/);
    }
    expect(html).not.toContain('onmouseover="evil"');
  });

  it("shows the devnet note only for devnet", () => {
    expect(renderReport(emptyReport)).toContain("Devnet test tokens are priced");
    const mainnet = renderReport({ ...emptyReport, cluster: "mainnet-beta" });
    expect(mainnet).not.toContain("Devnet test tokens are priced");
    expect(mainnet).toContain(`class="${BADGE_BASE_CLASS} ${BADGE_CLASSES["mainnet-beta"]}"`);
  });

  it("renders an accessible holdings table", () => {
    const report: RunReport = {
      ...emptyReport,
      holdings: [{ vault: 0, symbol: "tUSDC", standsFor: "USDC", amount: "10", valueUsd: null }],
    };
    const html = renderReport(report);
    expect(html).toMatch(/<div class="[^"]*" tabindex="0" role="region" aria-label="Holdings">/);
    expect(html).toMatch(/<caption class="sr-only">Holdings<\/caption>/);
    for (const header of ["Vault", "Symbol", "Stands for", "Amount", "Value (USD)"]) {
      expect(html).toMatch(
        new RegExp(`<th scope="col" class="[^"]*">${header.replace(/[()]/g, "\\$&")}</th>`),
      );
    }
    // amount columns use tabular numerals, right-aligned
    expect(html).toMatch(/<th scope="col" class="[^"]*text-right tabular-nums[^"]*">Amount<\/th>/);
  });

  it("links the generated stylesheet and carries no inline styles", () => {
    const html = renderReport(emptyReport);
    expect(html).toContain('<link rel="stylesheet" href="report.css">');
    expect(html).not.toMatch(/<style/i);
    expect(html).not.toMatch(/\sstyle=/i);
  });

  it("takes every badge class from the fixed map", async () => {
    const report = JSON.parse(
      await readFile(new URL("./fixtures/report/sample-report.json", import.meta.url), "utf8"),
    ) as RunReport;
    const allowed = new Set(
      [...Object.values(BADGE_CLASSES), NEUTRAL_BADGE_CLASS].map((c) => `${BADGE_BASE_CLASS} ${c}`),
    );
    const attrs = badgeClassAttrs(renderReport({ ...report, transfersBlocked: true }));
    expect(attrs.length).toBeGreaterThan(0);
    for (const attr of attrs) expect(allowed).toContain(attr);
    expect(attrs).toContain(`${BADGE_BASE_CLASS} ${BADGE_CLASSES.medium}`);
    expect(attrs).toContain(`${BADGE_BASE_CLASS} ${BADGE_CLASSES.devnet}`);
  });

  it("always includes the CoinGecko attribution and the propose-only footer", () => {
    const html = renderReport(emptyReport);
    expect(html).toContain("Data provided by CoinGecko");
    expect(html).toContain('href="https://www.coingecko.com/en/api"');
    expect(html).toContain("The agent can only propose. Members approve in Squads.");
  });

  it("shows the blocked banner only when transfersBlocked", () => {
    expect(renderReport(emptyReport)).not.toContain("Data stale or missing");
    const html = renderReport({ ...emptyReport, transfersBlocked: true });
    expect(html).toContain("Data stale or missing: no transfers proposed");
  });

  it("renders every empty-state text for an empty report", () => {
    const html = renderReport(emptyReport);
    for (const text of [
      "No findings",
      "No breaches",
      "No remedies",
      "No explanation",
      "No proposals",
      "No holdings",
    ]) {
      expect(html).toContain(text);
    }
  });

  it("renders the sample fixture with every section heading and some values", async () => {
    const report = JSON.parse(
      await readFile(new URL("./fixtures/report/sample-report.json", import.meta.url), "utf8"),
    ) as RunReport;
    const html = renderReport(report);
    for (const heading of [
      "Proposal review",
      "Policy breaches",
      "Plan",
      "Agent explanation",
      "Proposals",
      "Holdings",
    ]) {
      expect(html).toContain(heading);
    }
    for (const value of [
      "tUSDC",
      "1,250.00",
      "Move 1,000 tUSDC",
      "https://app.squads.so/example-proposal-3",
      "concentration",
      "Data provided by CoinGecko",
    ]) {
      expect(html).toContain(value);
    }
  });
});
