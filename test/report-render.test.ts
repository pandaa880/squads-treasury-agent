import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { renderReport } from "../src/report/render.ts";
import type { RunReport } from "../src/report/types.ts";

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
  it("escapes untrusted strings (symbols, messages, explanations)", () => {
    const report: RunReport = {
      ...emptyReport,
      holdings: [
        {
          vault: 0,
          symbol: `<script>alert(1)</script>`,
          standsFor: "USDC",
          amount: "10",
          valueUsd: "10.00",
        },
      ],
      explanation: { text: `<img src=x onerror="alert(1)">`, explainedBy: "llm" },
    };
    const html = renderReport(report);
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain('onerror="alert(1)"');
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });

  it("renders only https URLs as links", () => {
    const report: RunReport = {
      ...emptyReport,
      proposals: [
        { index: "1", status: "Active", url: "https://app.squads.so/example", summary: "ok" },
        { index: "2", status: "Active", url: "javascript:alert(1)", summary: "bad" },
      ],
    };
    const html = renderReport(report);
    expect(html).toContain('href="https://app.squads.so/example"');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain("<script");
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

  it("renders the sample fixture with every section heading", async () => {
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
  });
});
