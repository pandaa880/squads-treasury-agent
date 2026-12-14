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
      { index: 1, name: "reserve", totalUsd: "$0.00" },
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
