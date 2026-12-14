import type { RunReport } from "../../src/report/types.ts";

type Issue = {
  key: string;
  rank: number;
  headline: string;
  value: string;
  target: string;
  meterBps: string | null;
  limitBps: string | null;
  tone: "blocked" | "vote" | "fix" | "watch";
  action: string;
  sentences: { text: string; cites: string[] }[];
};
type Fact = {
  id: string;
  label: string;
  value: string;
  endpoint: string;
  fetchedAt: string;
  breachKey: string | null;
};

export function issue(over: Partial<Issue> = {}): Issue {
  return {
    key: "concentration:SOL",
    rank: 1,
    headline: "SOL concentration",
    value: "62.6%",
    target: "max 50%",
    meterBps: "6260",
    limitBps: "5000",
    tone: "fix",
    action: "Move 10 SOL",
    sentences: [{ text: "SOL is 62.6% of the treasury [F3].", cites: ["F3"] }],
    ...over,
  };
}

export function fact(over: Partial<Fact> = {}): Fact {
  return {
    id: "F3",
    label: "SOL share",
    value: "62.6%",
    endpoint: "https://api.coingecko.com/api/v3/simple/price",
    fetchedAt: "2026-12-14T09:00:00.000Z",
    breachKey: "concentration:SOL",
    ...over,
  };
}

export function baseReport(over: Record<string, unknown> = {}): RunReport {
  return {
    generatedAt: "2026-12-14T09:30:00.000Z",
    cluster: "devnet",
    multisigLabel: "Demo treasury (devnet)",
    holdings: [],
    breaches: [],
    remedies: [],
    transfersBlocked: false,
    explanation: null,
    proposals: [],
    reviewFindings: [],
    ...over,
  } as RunReport;
}
