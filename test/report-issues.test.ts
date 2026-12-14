import { describe, expect, it } from "vitest";
import { assignSentences, rankTone, splitSentences } from "../src/report/issues.ts";

describe("splitSentences", () => {
  it("splits on sentence ends and keeps each sentence trimmed and verbatim", () => {
    const out = splitSentences("First one [F1]. Second! Third? Last");
    expect(out.map((s) => s.text)).toEqual(["First one [F1].", "Second!", "Third?", "Last"]);
  });

  it("does not split on decimal points", () => {
    const out = splitSentences("SOL is 62.6% of $49,958.74 [F2]. Done.");
    expect(out.map((s) => s.text)).toEqual(["SOL is 62.6% of $49,958.74 [F2].", "Done."]);
  });

  it("collects cited fact ids in order without duplicates", () => {
    const [s] = splitSentences("A [F3] then [F1] and again [F3].");
    expect(s.cites).toEqual(["F3", "F1"]);
  });

  it("gives an empty cites list when a sentence cites nothing", () => {
    expect(splitSentences("Nothing here.")[0].cites).toEqual([]);
  });
});

describe("assignSentences", () => {
  const facts = [
    { id: "F1", breachKey: "stale_data" },
    { id: "F2", breachKey: "concentration:SOL" },
    { id: "F3", breachKey: null },
  ];
  const s = (text: string, cites: string[]) => ({ text, cites });

  it("puts a sentence under the first issue in rank order that matches a cited fact", () => {
    const sent = s("Both [F1] [F2].", ["F1", "F2"]);
    const out = assignSentences([sent], facts, ["concentration:SOL", "stale_data"]);
    expect(out.byIssue.get("concentration:SOL")).toEqual([sent]);
    expect(out.summary).toEqual([]);
  });

  it("puts uncited sentences and sentences citing unkeyed facts in the summary", () => {
    const a = s("Plain.", []);
    const b = s("General [F3].", ["F3"]);
    const out = assignSentences([a, b], facts, ["stale_data"]);
    expect(out.summary).toEqual([a, b]);
  });
});

describe("rankTone", () => {
  it.each([
    ["stale_data", false, "blocked"],
    ["missing_data", true, "blocked"],
    ["concentration", true, "vote"],
    ["thin_liquidity", false, "watch"],
    ["concentration", false, "fix"],
  ])("%s with proposal=%s is %s", (kind, has, tone) => {
    expect(rankTone(kind, has)).toBe(tone);
  });
});
