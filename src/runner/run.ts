/**
 * One unattended run: read → evaluate → review → explain → act within limits → report → notify.
 * Every side effect is an injected dependency, so the whole flow is tested without a network.
 * Breaches are not failures; only infrastructure problems (a read, a send, writing the report) make
 * the exit code non-zero, and the run notifies before it gives up whenever it can. A failed
 * notification is a warning only: the page is already written and correct by then.
 */
import { safeSymbol, sanitizeReport } from "./sanitize.ts";
import type { PublicKey } from "@solana/web3.js";
import { explain, templateAnswer } from "../agent/run.ts";
import type { AgentInput, AgentResult } from "../agent/types.ts";
import type { Llm } from "../llm/client.ts";
import { evaluate } from "../policy/evaluate.ts";
import type { Plan, Policy, TimeLock } from "../policy/types.ts";
import type { RunReport } from "../report/types.ts";
import type { ProposalReview, ReviewPolicy } from "../review/types.ts";
import type { SpendingLimitState } from "../squads/spending-limit.ts";
import type { Snapshot } from "../treasury/snapshot.ts";
import { act, type ActResult, modelWantsReview, type Sender } from "./act.ts";
import { planToAgentInput, planTransfers, policyToReviewPolicy } from "./adapt.ts";
import type { OpenProposal } from "./idempotency.ts";
import { redactSecrets } from "../redact.ts";
import { buildRunReport, type Links } from "./report.ts";
import { type Changes, changes } from "../notify/changes.ts";

export type RunDeps = {
  /** The Squads app page where members vote (see `RunReport.squadsUrl`). */
  squadsUrl?: string;
  now(): Date;
  policy: Policy;
  multisigLabel: string;
  standsFor: Map<string, string>;
  readSnapshot(): Promise<Snapshot>;
  readTimeLock(): Promise<TimeLock>;
  review(policy: ReviewPolicy, snapshot: Snapshot): Promise<ProposalReview[]>;
  /** Null when LLM_* is not configured: the code template explains. */
  llm: Llm | null;
  readOpenProposals(): Promise<OpenProposal[]>;
  /** A failure here only disables the spending-limit route (proposals still go out). */
  readSpendingLimit(): Promise<SpendingLimitState | null>;
  /** Agent public key + cluster time for `chooseRoute`. */
  routeContext(): Promise<{ multisigPda: PublicKey; agent: PublicKey; nowSeconds: bigint }>;
  /** Live runs only: refuses to sign unless the RPC is devnet. */
  assertCanSend(): Promise<void>;
  sender: Sender;
  links: Links;
  writeReport(report: RunReport): Promise<void>;
  /** The last published report, to message members only on change. Null or a throw: always send. */
  readPreviousReport?(): Promise<RunReport | null>;
  sendMessage(report: RunReport, problems: string[], changes?: Changes): Promise<void>;
  /** Dry run only: show the message that would have been sent. */
  previewMessage?(report: RunReport, problems: string[]): void;
  log(line: string): void;
};

export type RunOutcome = {
  exitCode: 0 | 1;
  report: RunReport | null;
  actions: ActResult[];
  problems: string[];
  /** Non-fatal: the Telegram message could not be sent (the report was still written). */
  warnings: string[];
  /** False when writing `site/` failed. */
  reportWritten: boolean;
};

export type RunOptions = {
  dryRun: boolean;
  /** Send the message even when nothing changed (manual runs). */
  notifyAlways?: boolean;
};

export async function runAgent(deps: RunDeps, options: RunOptions): Promise<RunOutcome> {
  const problems: string[] = [];
  // Read before this run writes anything, so "previous" is never this run's own report.
  const previous = await readPrevious(deps);
  const read = await readTreasury(deps, problems);
  if (!read) return failEarly(deps, problems, options.dryRun);
  const { snapshot, timeLock } = read;
  const plan = evaluate({ snapshot, policy: deps.policy, timeLock, now: deps.now() });
  const reviews = await step(problems, "proposal review", () =>
    deps.review(policyToReviewPolicy(deps.policy), snapshot),
  );
  const agentInput = planToAgentInput({ plan, policy: deps.policy, reviews: reviews ?? [] });
  const result = await explainPlan(deps, agentInput, problems);
  const actions = await actOnPlan(deps, plan, result, options.dryRun, problems);
  problems.push(
    ...actions.filter((a) => a.kind === "failed").map((a) => `send failed: ${a.error}`),
  );

  const report = sanitizeReport(
    buildRunReport({
      generatedAt: deps.now().toISOString(),
      multisigLabel: deps.multisigLabel,
      ...(deps.squadsUrl ? { squadsUrl: deps.squadsUrl } : {}),
      snapshot,
      plan,
      policy: deps.policy,
      agentInput,
      standsFor: deps.standsFor,
      result,
      actions,
      modelReview: modelWantsReview(result) && planTransfers(plan).length > 0,
      reviews: reviews ?? [],
      links: deps.links,
    }),
  );
  const reportWritten = await writeReport(deps, report, problems);
  const change = changes(previous, report, { problems });
  const warnings: string[] = [];
  if (options.dryRun || options.notifyAlways || change.notify)
    await notifyOrLog(deps, report, problems, options.dryRun, change, warnings);
  else deps.log("nothing changed since the last run: no message sent");
  // Members missed this message: record it on the page, so the next run sends again.
  const final = warnings.length > 0 && reportWritten ? { ...report, notifyFailed: true } : report;
  if (final !== report) await writeReport(deps, final, problems);
  return {
    exitCode: problems.length > 0 ? 1 : 0,
    report: final,
    actions,
    problems,
    warnings,
    reportWritten,
  };
}

async function readTreasury(
  deps: RunDeps,
  problems: string[],
): Promise<{ snapshot: Snapshot; timeLock: TimeLock } | null> {
  const both = await step(problems, "read treasury", () =>
    Promise.all([deps.readSnapshot(), deps.readTimeLock()]),
  );
  if (!both) return null;
  // Symbols can come from untrusted token metadata: clean them once, before anything derives text.
  const [raw, timeLock] = both;
  const holdings = raw.holdings.map((h) => ({ ...h, symbol: safeSymbol(h.symbol) }));
  return { snapshot: { ...raw, holdings }, timeLock };
}

async function explainPlan(
  deps: RunDeps,
  input: AgentInput,
  problems: string[],
): Promise<AgentResult> {
  const template = (): AgentResult => ({
    ...templateAnswer(input),
    explainedBy: "template",
    violations: [],
  });
  if (!deps.llm) {
    deps.log(
      "LLM not configured (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL): the code template explains.",
    );
    return template();
  }
  const llm = deps.llm;
  return (await step(problems, "explain", () => explain(input, llm))) ?? template();
}

async function actOnPlan(
  deps: RunDeps,
  plan: Plan,
  result: AgentResult,
  dryRun: boolean,
  problems: string[],
): Promise<ActResult[]> {
  if (planTransfers(plan).length === 0) return [];
  const ready = await step(problems, "prepare transfers", async () => {
    if (!dryRun) await deps.assertCanSend();
    const [open, route] = await Promise.all([deps.readOpenProposals(), deps.routeContext()]);
    return { open, route };
  });
  if (!ready) return [];
  const limit = await step(problems, "read spending limit", () => deps.readSpendingLimit());
  const { operating, reserve } = deps.policy.vaults;
  return act({
    plan,
    result,
    ...ready,
    limit,
    dryRun,
    sender: deps.sender,
    allowedVaults: [operating, reserve],
  });
}

/** Infrastructure failed before there was anything to report: still tell the members. */
async function failEarly(deps: RunDeps, problems: string[], dryRun: boolean): Promise<RunOutcome> {
  const report: RunReport = sanitizeReport({
    generatedAt: deps.now().toISOString(),
    cluster: "devnet",
    multisigLabel: deps.multisigLabel,
    holdings: [],
    breaches: problems.map((text) => ({ kind: "run_problem", text, sources: [] })),
    remedies: [],
    transfersBlocked: true,
    explanation: null,
    proposals: [],
    reviewFindings: [],
  });
  const reportWritten = await writeReport(deps, report, problems);
  const warnings: string[] = [];
  await notifyOrLog(deps, report, problems, dryRun, undefined, warnings);
  return { exitCode: 1, report, actions: [], problems, warnings, reportWritten };
}

async function writeReport(deps: RunDeps, report: RunReport, problems: string[]): Promise<boolean> {
  return (
    (await step(problems, "write report", async () => (await deps.writeReport(report), true))) ??
    false
  );
}

/** A dry run sends nothing to anyone: the message is only previewed (printed by the script). */
async function notifyOrLog(
  deps: RunDeps,
  report: RunReport,
  problems: string[],
  dryRun: boolean,
  change: Changes | undefined,
  warnings: string[],
): Promise<void> {
  const known = [...problems];
  if (dryRun) {
    deps.previewMessage?.(report, known);
    return;
  }
  await step(warnings, "notify", () => deps.sendMessage(report, known, change));
}

/** Runs one step; a failure is recorded in `into` (message only) and returns null. */
async function step<T>(into: string[], name: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    into.push(redactSecrets(`${name} failed: ${message}`));
    return null;
  }
}

/** Any failure counts as "no previous report": the run then messages members (fail loud). */
async function readPrevious(deps: RunDeps): Promise<RunReport | null> {
  if (!deps.readPreviousReport) return null;
  try {
    return await deps.readPreviousReport();
  } catch (error) {
    deps.log(redactSecrets(`previous report unavailable: ${(error as Error).message}`));
    return null;
  }
}
