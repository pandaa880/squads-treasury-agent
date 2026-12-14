export type ReportSource = { endpoint: string; fetchedAt: string };

export type RunReport = {
  /** ISO time the report was generated. */
  generatedAt: string;
  cluster: "devnet" | "mainnet-beta";
  /** Display text, e.g. "Demo treasury (devnet)". */
  multisigLabel: string;
  holdings: {
    vault: number;
    symbol: string;
    standsFor: string;
    amount: string;
    valueUsd: string | null;
  }[];
  /** `key` identifies the same issue across runs (kind, or kind:symbol); absent in older reports. */
  breaches: { kind: string; key?: string; text: string; sources: ReportSource[] }[];
  remedies: { kind: "transfer" | "alert"; text: string }[];
  transfersBlocked: boolean;
  explanation: { text: string; explainedBy: "llm" | "template" } | null;
  proposals: { index: string; status: string; url: string; summary: string }[];
  reviewFindings: {
    proposalIndex: string;
    severity: "critical" | "high" | "medium" | "info";
    /** The review rule that fired; absent in older reports. */
    rule?: string;
    message: string;
  }[];
};
