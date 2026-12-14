import { describe, expect, it } from "vitest";
import { parseRunReport } from "../src/report/parse.ts";
import { renderReport } from "../src/report/render.ts";
import { baseReport, fact, issue } from "./helpers/redesign-report.ts";

const withIssues = (over: Record<string, unknown> = {}) =>
  baseReport({
    issues: [
      issue({ key: "a", rank: 1, headline: "Alpha headline" }),
      issue({ key: "b", rank: 2, headline: "Bravo headline", tone: "watch" }),
    ],
    facts: [fact()],
    summary: [{ text: "Overall fine [F3].", cites: ["F3"] }],
    ...over,
  });

describe("parseRunReport with issues and facts", () => {
  it("still parses a report without them", () => {
    expect(() => parseRunReport(structuredClone(baseReport()))).not.toThrow();
  });

  it("round-trips issues, facts and summary", () => {
    const report = withIssues();
    expect(parseRunReport(JSON.parse(JSON.stringify(report)))).toEqual(report);
  });

  it("rejects an unknown tone", () => {
    const bad = withIssues({ issues: [issue({ tone: "loud" as never })] });
    expect(() => parseRunReport(JSON.parse(JSON.stringify(bad)))).toThrow();
  });

  it("rejects sentences that are not an array", () => {
    const bad = withIssues({ issues: [issue({ sentences: "nope" as never })] });
    expect(() => parseRunReport(JSON.parse(JSON.stringify(bad)))).toThrow();
  });
});

describe("renderReport redesign", () => {
  it("renders issues in rank order", () => {
    const html = renderReport(withIssues());
    expect(html.indexOf("Alpha headline")).toBeGreaterThan(-1);
    expect(html.indexOf("Alpha headline")).toBeLessThan(html.indexOf("Bravo headline"));
  });

  it("renders each cited figure as a button carrying data-fact", () => {
    expect(renderReport(withIssues())).toMatch(/<button[^>]*data-fact="F3"/);
  });

  it("lists every fact with its label and endpoint", () => {
    const html = renderReport(withIssues());
    expect(html).toContain("SOL share");
    expect(html).toContain("https://api.coingecko.com/api/v3/simple/price");
  });

  it("uses Tailwind only: no style tag or style attribute", () => {
    const html = renderReport(withIssues());
    expect(html).not.toMatch(/<style/i);
    expect(html).not.toMatch(/\sstyle=/i);
  });

  it("escapes untrusted headline, sentence and fact text", () => {
    const html = renderReport(
      withIssues({
        issues: [
          issue({
            headline: "<script>h</script>",
            sentences: [{ text: "<script>s</script> [F3]", cites: ["F3"] }],
          }),
        ],
        facts: [fact({ label: "<script>alert(1)</script>" })],
      }),
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("escapes attribute contexts and renders an unknown cite as text", () => {
    const html = renderReport(
      withIssues({
        issues: [
          issue({
            headline: 'x" onmouseover="a',
            value: "<b>",
            sentences: [{ text: "Odd [F9].", cites: ["F9"] }],
          }),
        ],
      }),
    );
    expect(html).not.toContain('" onmouseover="a');
    expect(html).toContain("&quot; onmouseover=&quot;a");
    expect(html).not.toMatch(/data-fact="F9"/);
    expect(html).toContain("[F9]");
  });

  it("rejects fact ids and bps that are not plain formats", () => {
    const bad = withIssues({ facts: [fact({ id: "source" })] });
    expect(() => parseRunReport(JSON.parse(JSON.stringify(bad)))).toThrow();
    const badBps = withIssues({ issues: [issue({ meterBps: "1e9" })] });
    expect(() => parseRunReport(JSON.parse(JSON.stringify(badBps)))).toThrow();
  });

  it("the source script copies text only (no innerHTML)", () => {
    const html = renderReport(withIssues());
    const script = /<script type="module">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
    expect(script).toContain("textContent");
    expect(script).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|eval\(/);
  });

  it("says needs attention when only a pending proposal is flagged", () => {
    const html = renderReport(
      baseReport({
        issues: [],
        reviewFindings: [{ proposalIndex: "#3", severity: "critical", message: "m" }],
      }),
    );
    expect(html).toContain("needs attention");
  });

  it("credits CoinGecko", () => {
    expect(renderReport(withIssues())).toContain("Powered by CoinGecko API");
  });

  it("renders a legacy report without issues", () => {
    expect(() => renderReport(baseReport())).not.toThrow();
  });
});
