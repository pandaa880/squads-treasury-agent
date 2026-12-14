import { describe, expect, it } from "vitest";
import { parseRunReport } from "../src/report/parse.ts";
import { renderReport } from "../src/report/render.ts";
import { vaultSummary } from "../src/runner/report.ts";
import { baseReport, issue } from "./helpers/redesign-report.ts";

const holding = (
  vault: number,
  symbol: string,
  amount: string,
  valueUsd: string | null,
  shareBps: string | null,
) => ({
  vault,
  symbol,
  standsFor: symbol,
  amount,
  valueUsd,
  shareBps,
});

const withVaults = (over: Record<string, unknown> = {}) =>
  baseReport({
    issues: [issue()],
    vaults: [
      { index: 0, name: "operating", totalUsd: "$85,286.40" },
      { index: 1, name: "reserve", totalUsd: "$86,711.64" },
    ],
    holdings: [
      holding(0, "tUSDC", "60,047", "$60,142.99", "7052"),
      holding(0, "SOL", "0", "$0.00", "0"),
      holding(1, "tJUP", "290,208", "$56,710.97", "6540"),
    ],
    ...over,
  });

describe("holdings per vault", () => {
  it("groups holdings under each vault with its total", () => {
    const html = renderReport(withVaults());
    expect(html).toContain("Operating vault");
    expect(html).toContain("$85,286.40");
    expect(html.indexOf("Operating vault")).toBeLessThan(html.indexOf("Reserve vault"));
  });

  it("hides zero-amount rows and draws a share bar per token", () => {
    const html = renderReport(withVaults());
    expect(html).not.toMatch(/>SOL</);
    expect(html).toMatch(/<progress[^>]*value="7052"[^>]*max="10000"/);
  });

  it("round-trips vaults and shares through the parser; old reports still parse", () => {
    const r = withVaults();
    expect(parseRunReport(JSON.parse(JSON.stringify(r)))).toEqual(r);
    expect(() => parseRunReport(JSON.parse(JSON.stringify(baseReport())))).not.toThrow();
  });

  it("rejects a share that is not whole basis points", () => {
    const bad = withVaults({ holdings: [holding(0, "tUSDC", "1", "$1", "70.5")] });
    expect(() => parseRunReport(JSON.parse(JSON.stringify(bad)))).toThrow();
  });

  it("computes vault totals and shares with exact integers", () => {
    const { vaults, shares } = vaultSummary(
      [
        { vaultIndex: 0, valueMicroUsd: 3_000_000n },
        { vaultIndex: 0, valueMicroUsd: 1_000_000n },
        { vaultIndex: 1, valueMicroUsd: null },
      ],
      { operating: 0, reserve: 1 },
    );
    expect(vaults).toEqual([
      { index: 0, name: "operating", totalUsd: "$4.00" },
      { index: 1, name: "reserve", totalUsd: "no price" },
    ]);
    expect(shares).toEqual(["7500", "2500", null]);
  });
});

describe("proposals as review buttons", () => {
  const proposals = [
    {
      index: "#8",
      status: "proposed this run",
      url: "https://explorer.solana.com/address/X?cluster=devnet",
      summary: "move 1 tUSDC",
    },
    { index: "#9", status: "already proposed", url: "http://bad", summary: "move 2 tJUP" },
  ];

  it("gives each https proposal a Review #N button", () => {
    const html = renderReport(baseReport({ issues: [issue()], proposals }));
    expect(html).toMatch(/<a [^>]*href="https:\/\/explorer\.solana\.com[^"]*"[^>]*>Review #8<\/a>/);
    expect(html).not.toMatch(/href="http:\/\/bad"/);
    expect(html).toContain("Proposed for your vote");
  });
});

describe("summary paragraph", () => {
  it("is hidden when no sentence cites a figure", () => {
    const html = renderReport(
      baseReport({ issues: [issue()], summary: [{ text: "No remedy is available.", cites: [] }] }),
    );
    expect(html).not.toContain("No remedy is available.");
  });

  it("is shown when it cites a figure", () => {
    const html = renderReport(
      baseReport({ issues: [issue()], summary: [{ text: "Total is $5 [F3].", cites: ["F3"] }] }),
    );
    expect(html).toContain("Total is $5");
  });
});

describe("review round 1", () => {
  const vaults = [
    { index: 0, name: "operating", totalUsd: "$0.00" },
    { index: 1, name: "reserve", totalUsd: "$5.00" },
  ];

  it("keeps the transaction link of a spending-limit transfer", () => {
    const html = renderReport(
      baseReport({
        issues: [issue()],
        proposals: [
          {
            index: "—",
            status: "moved via spending limit",
            url: "https://explorer.solana.com/tx/abc?cluster=devnet",
            summary: "move 1 tUSDC",
          },
        ],
      }),
    );
    expect(html).toMatch(
      /<a [^>]*href="https:\/\/explorer\.solana\.com\/tx\/abc[^"]*"[^>]*>View transaction<\/a>/,
    );
    expect(html).not.toContain("Proposed for your vote");
  });

  it("gives no link to javascript: or data: URLs", () => {
    const html = renderReport(
      baseReport({
        issues: [issue()],
        proposals: [
          { index: "#3", status: "proposed this run", url: "javascript:alert(1)", summary: "a" },
          { index: "—", status: "moved via spending limit", url: "data:text/html,x", summary: "b" },
        ],
      }),
    );
    expect(html).not.toMatch(/href="(javascript|data):/);
  });

  it("escapes vault names, symbols and standsFor", () => {
    const html = renderReport(
      baseReport({
        issues: [issue()],
        vaults: [{ index: 0, name: '<b x="1">', totalUsd: "$1.00" }],
        holdings: [
          {
            vault: 0,
            symbol: "<s>",
            standsFor: "'q\"",
            amount: "1",
            valueUsd: "$1.00",
            shareBps: "10000",
          },
        ],
      }),
    );
    expect(html).not.toContain("<b x=");
    expect(html).not.toContain("<s>");
    expect(html).toContain("&lt;s&gt;");
  });

  it("hides 0.000 rows and shows 10 and 1,000", () => {
    const html = renderReport(
      baseReport({
        issues: [issue()],
        vaults,
        holdings: [
          {
            vault: 1,
            symbol: "AAA",
            standsFor: "AAA",
            amount: "0.000",
            valueUsd: "$0.00",
            shareBps: "0",
          },
          {
            vault: 1,
            symbol: "BBB",
            standsFor: "BBB",
            amount: "10",
            valueUsd: "$1.00",
            shareBps: "2000",
          },
          {
            vault: 1,
            symbol: "CCC",
            standsFor: "CCC",
            amount: "1,000",
            valueUsd: "$4.00",
            shareBps: "8000",
          },
        ],
      }),
    );
    expect(html).not.toMatch(/>AAA</);
    expect(html).toMatch(/>BBB</);
    expect(html).toMatch(/>CCC</);
  });

  it("says 'no price' for a vault whose tokens are all unpriced", () => {
    const { vaults: v } = vaultSummary([{ vaultIndex: 0, valueMicroUsd: null }], { operating: 0 });
    expect(v[0]?.totalUsd).toBe("no price");
  });

  it("parser rejects shares over 10000 bps and holdings in unknown vaults", () => {
    const over = baseReport({
      vaults,
      holdings: [
        { vault: 1, symbol: "A", standsFor: "A", amount: "1", valueUsd: "$1", shareBps: "10001" },
      ],
    });
    expect(() => parseRunReport(JSON.parse(JSON.stringify(over)))).toThrow();
    const stray = baseReport({
      vaults,
      holdings: [
        { vault: 7, symbol: "A", standsFor: "A", amount: "1", valueUsd: "$1", shareBps: "1" },
      ],
    });
    expect(() => parseRunReport(JSON.parse(JSON.stringify(stray)))).toThrow(/vault/);
  });

  it("drops the 'Sentences written by' note when the summary is hidden", () => {
    const html = renderReport(
      baseReport({
        issues: [issue()],
        summary: [{ text: "Alert only.", cites: [] }],
        explanation: { text: "Alert only.", explainedBy: "llm" },
      }),
    );
    expect(html).not.toContain("Sentences written by");
  });

  it("styles the share bar without the native appearance", () => {
    const html = renderReport(
      baseReport({
        issues: [issue()],
        vaults,
        holdings: [
          {
            vault: 1,
            symbol: "A",
            standsFor: "A",
            amount: "1",
            valueUsd: "$5.00",
            shareBps: "10000",
          },
        ],
      }),
    );
    expect(html).toMatch(/<progress class="[^"]*appearance-none/);
  });
});
