import { describe, expect, it } from "vitest";
import { parseRunReport } from "../src/report/parse.ts";

const good: Record<string, unknown> = {
  generatedAt: "2026-12-12T09:30:00.000Z",
  cluster: "devnet",
  multisigLabel: "Demo treasury (devnet)",
  holdings: [
    { vault: 0, symbol: "tUSDC", standsFor: "USDC", amount: "10", valueUsd: "10.00" },
    { vault: 1, symbol: "tBONK", standsFor: "BONK", amount: "5", valueUsd: null },
  ],
  breaches: [
    {
      kind: "concentration",
      text: "over cap",
      sources: [
        { endpoint: "https://api.coingecko.com/api/v3", fetchedAt: "2026-12-12T09:29:00.000Z" },
      ],
    },
  ],
  remedies: [{ kind: "transfer", text: "move" }],
  transfersBlocked: false,
  explanation: { text: "why", explainedBy: "template" },
  proposals: [{ index: "3", status: "Active", url: "https://app.squads.so/x", summary: "s" }],
  reviewFindings: [{ proposalIndex: "3", severity: "info", message: "m" }],
};

function mutate(patch: (r: Record<string, unknown>) => void): unknown {
  const r = structuredClone(good);
  patch(r);
  return r;
}

describe("parseRunReport", () => {
  it("accepts and returns a valid report", () => {
    const report = parseRunReport(structuredClone(good));
    expect(report.cluster).toBe("devnet");
    expect(report.multisigLabel).toBe("Demo treasury (devnet)");
    expect(report.holdings[1].valueUsd).toBeNull();
    expect(report.remedies[0].kind).toBe("transfer");
    expect(report.explanation?.explainedBy).toBe("template");
    expect(report.reviewFindings[0].severity).toBe("info");
    expect(report.reviewFindings[0].facts).toBeUndefined();
  });

  it("accepts review-finding facts of string label and value", () => {
    const report = parseRunReport(
      mutate((r) => {
        (r.reviewFindings as Record<string, unknown>[])[0]!.facts = [
          { label: "transfer value (USD)", value: "$1.00" },
          { label: "permissions", value: "Initiate" },
        ];
      }),
    );
    expect(report.reviewFindings[0]!.facts).toEqual([
      { label: "transfer value (USD)", value: "$1.00" },
      { label: "permissions", value: "Initiate" },
    ]);
  });

  it.each<[string, () => unknown, string]>([
    ["input is not an object", () => "nope", "report"],
    ["generatedAt is not a string", () => mutate((r) => (r.generatedAt = 5)), ".generatedAt"],
    ["multisigLabel is not a string", () => mutate((r) => (r.multisigLabel = 5)), ".multisigLabel"],
    [
      "transfersBlocked is not a boolean",
      () => mutate((r) => (r.transfersBlocked = "no")),
      ".transfersBlocked",
    ],
    ["cluster is missing", () => mutate((r) => delete r.cluster), ".cluster"],
    ["cluster is not in its set", () => mutate((r) => (r.cluster = "mainnet")), ".cluster"],
    ["holdings is not an array", () => mutate((r) => (r.holdings = {})), ".holdings"],
    [
      "holding is not an object",
      () => mutate((r) => ((r.holdings as unknown[])[0] = "x")),
      ".holdings[0]",
    ],
    [
      "holding.vault is not a number",
      () => mutate((r) => ((r.holdings as Record<string, unknown>[])[0].vault = "0")),
      ".holdings[0].vault",
    ],
    [
      "holding.vault is negative",
      () => mutate((r) => ((r.holdings as Record<string, unknown>[])[0].vault = -1)),
      ".holdings[0].vault",
    ],
    [
      "holding.vault is not a whole number",
      () => mutate((r) => ((r.holdings as Record<string, unknown>[])[0].vault = 0.5)),
      ".holdings[0].vault",
    ],
    [
      "holding.vault is above 255",
      () => mutate((r) => ((r.holdings as Record<string, unknown>[])[0].vault = 256)),
      ".holdings[0].vault",
    ],
    [
      "holding.symbol is not a string",
      () => mutate((r) => ((r.holdings as Record<string, unknown>[])[0].symbol = 1)),
      ".holdings[0].symbol",
    ],
    [
      "holding.valueUsd is not string or null",
      () => mutate((r) => ((r.holdings as Record<string, unknown>[])[0].valueUsd = 5)),
      ".holdings[0].valueUsd",
    ],
    ["breaches is not an array", () => mutate((r) => (r.breaches = "x")), ".breaches"],
    [
      "breach.kind is not a string",
      () => mutate((r) => ((r.breaches as Record<string, unknown>[])[0].kind = 1)),
      ".breaches[0].kind",
    ],
    [
      "breach.sources is not an array",
      () => mutate((r) => ((r.breaches as Record<string, unknown>[])[0].sources = "x")),
      ".breaches[0].sources",
    ],
    [
      "source.endpoint is not a string",
      () =>
        mutate(
          (r) =>
            ((
              (r.breaches as Record<string, unknown>[])[0].sources as Record<string, unknown>[]
            )[0].endpoint = 1),
        ),
      ".breaches[0].sources[0].endpoint",
    ],
    ["remedies is not an array", () => mutate((r) => (r.remedies = {})), ".remedies"],
    [
      "remedy.kind is not in its set",
      () => mutate((r) => ((r.remedies as Record<string, unknown>[])[0].kind = "swap")),
      ".remedies[0].kind",
    ],
    [
      "remedy.text is not a string",
      () => mutate((r) => ((r.remedies as Record<string, unknown>[])[0].text = 1)),
      ".remedies[0].text",
    ],
    ["explanation is missing", () => mutate((r) => delete r.explanation), ".explanation"],
    ["explanation is not an object", () => mutate((r) => (r.explanation = "x")), ".explanation"],
    [
      "explanation.text is not a string",
      () => mutate((r) => ((r.explanation as Record<string, unknown>).text = 1)),
      ".explanation.text",
    ],
    [
      "explanation.explainedBy is not in its set",
      () => mutate((r) => ((r.explanation as Record<string, unknown>).explainedBy = "gpt")),
      ".explanation.explainedBy",
    ],
    ["proposals is not an array", () => mutate((r) => (r.proposals = null)), ".proposals"],
    [
      "proposal.index is not a string",
      () => mutate((r) => ((r.proposals as Record<string, unknown>[])[0].index = 3)),
      ".proposals[0].index",
    ],
    [
      "proposal.status is not a string",
      () => mutate((r) => ((r.proposals as Record<string, unknown>[])[0].status = 1)),
      ".proposals[0].status",
    ],
    [
      "proposal.url is not a string",
      () => mutate((r) => ((r.proposals as Record<string, unknown>[])[0].url = 1)),
      ".proposals[0].url",
    ],
    [
      "proposal.summary is not a string",
      () => mutate((r) => ((r.proposals as Record<string, unknown>[])[0].summary = 1)),
      ".proposals[0].summary",
    ],
    [
      "reviewFindings is not an array",
      () => mutate((r) => (r.reviewFindings = "x")),
      ".reviewFindings",
    ],
    [
      "finding.proposalIndex is not a string",
      () => mutate((r) => ((r.reviewFindings as Record<string, unknown>[])[0].proposalIndex = 3)),
      ".reviewFindings[0].proposalIndex",
    ],
    [
      "finding.severity is not in its set",
      () => mutate((r) => ((r.reviewFindings as Record<string, unknown>[])[0].severity = "fatal")),
      ".reviewFindings[0].severity",
    ],
    [
      "finding.message is not a string",
      () => mutate((r) => ((r.reviewFindings as Record<string, unknown>[])[0].message = 1)),
      ".reviewFindings[0].message",
    ],
    [
      "finding.facts is not an array",
      () => mutate((r) => ((r.reviewFindings as Record<string, unknown>[])[0].facts = "x")),
      ".reviewFindings[0].facts",
    ],
    [
      "finding.facts item is not an object",
      () => mutate((r) => ((r.reviewFindings as Record<string, unknown>[])[0].facts = ["x"])),
      ".reviewFindings[0].facts[0]",
    ],
    [
      "finding.facts label is not a string",
      () =>
        mutate(
          (r) =>
            ((r.reviewFindings as Record<string, unknown>[])[0].facts = [{ label: 1, value: "a" }]),
        ),
      ".reviewFindings[0].facts[0].label",
    ],
    [
      "finding.facts value is not a string",
      () =>
        mutate(
          (r) =>
            ((r.reviewFindings as Record<string, unknown>[])[0].facts = [{ label: "a", value: 1 }]),
        ),
      ".reviewFindings[0].facts[0].value",
    ],
  ])("%s", (_name, build, expected) => {
    expect(() => parseRunReport(build())).toThrowError(expected);
  });
});
