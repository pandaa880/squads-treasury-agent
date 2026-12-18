import type { Sentence, Tone } from "./issues.ts";

export type ReportSource = { endpoint: string; fetchedAt: string };

/** One breach as members read it: code-written figures plus the model's sentences about it. */
export type ReportIssue = {
  key: string;
  rank: number;
  headline: string;
  value: string;
  target: string;
  /** Position of the value and the limit on one 0–10000 scale, for the meter; null: no meter. */
  meterBps: string | null;
  limitBps: string | null;
  tone: Tone;
  action: string;
  sentences: Sentence[];
};

/** A figure the model could cite: what it is, its value, and where it came from. */
export type ReportFact = {
  id: string;
  label: string;
  value: string;
  endpoint: string;
  fetchedAt: string;
  breachKey: string | null;
};

export type RunReport = {
  /** ISO time the report was generated. */
  generatedAt: string;
  cluster: "devnet" | "mainnet-beta";
  /** Display text, e.g. "Demo treasury (devnet)". */
  multisigLabel: string;
  /**
   * Where members vote: the Squads app's transactions list (it has no per-proposal URL; the app
   * keeps the selected squad itself). Absent in older reports; used only when https.
   */
  squadsUrl?: string;
  holdings: {
    vault: number;
    symbol: string;
    standsFor: string;
    amount: string;
    valueUsd: string | null;
    /** Share of its vault's value, whole basis points; null when unpriced. Absent before D7b. */
    shareBps?: string | null;
  }[];
  /** Vault names and totals, for the per-vault holdings view. Absent before D7b. */
  vaults?: { index: number; name: string; totalUsd: string }[];
  /** `key` identifies the same issue across runs (kind, or kind:symbol); absent in older reports. */
  breaches: { kind: string; key?: string; text: string; sources: ReportSource[] }[];
  remedies: { kind: "transfer" | "alert"; text: string }[];
  transfersBlocked: boolean;
  /** The Telegram message for this run could not be sent: the next run sends regardless. */
  notifyFailed?: boolean;
  explanation: { text: string; explainedBy: "llm" | "template" } | null;
  proposals: { index: string; status: string; url: string; summary: string }[];
  /** Added in D7; absent in older reports. */
  issues?: ReportIssue[];
  facts?: ReportFact[];
  /** Explanation sentences that cite no single issue. */
  summary?: Sentence[];
  reviewFindings: {
    proposalIndex: string;
    severity: "critical" | "high" | "medium" | "info";
    /** The review rule that fired; absent in older reports. */
    rule?: string;
    message: string;
    /** Link to the proposal; absent in older reports. Renderers use it only when it is https. */
    url?: string;
    /**
     * Allowlisted review facts (label and value only). Absent in older reports. The runner copies
     * transfer value, treasury share, limit, thresholds and permissions — never addresses.
     */
    facts?: { label: string; value: string }[];
  }[];
};

/** Report row statuses that drive logic: notify/changes (proposed, spent, failed = acted this run) and the page heading. */
export const STATUS = {
  proposed: "proposed this run",
  alreadyProposed: "already proposed",
  spent: "moved via spending limit",
  failed: "failed",
} as const;
