/**
 * One unattended run: read → evaluate → review → explain → act within limits → report → notify.
 * Every side effect is an injected dependency, so the whole flow is tested without a network.
 * Breaches are not failures; only infrastructure problems (a read, a send, the notification) make
 * the exit code non-zero, and the run notifies before it gives up whenever it can.
 */
import { safeSymbol, sanitizeReport } from "./sanitize.ts";
import type { PublicKey } from "@solana/web3.js";
import { explain, templateAnswer } from "../agent/run.ts";
import type { AgentResult } from "../agent/types.ts";
import type { Llm } from "../llm/client.ts";
import { evaluate } from "../policy/evaluate.ts";
import type { Plan, Policy, TimeLock } from "../policy/types.ts";
import type { RunReport } from "../report/types.ts";
import type { ProposalReview, ReviewPolicy } from "../review/types.ts";
import type { SpendingLimitState } from "../squads/spending-limit.ts";
import type { Snapshot } from "../treasury/snapshot.ts";
import { act, approvedTransfers, type ActResult, type Sender } from "./act.ts";
import { planToAgentInput, planTransfers, policyToReviewPolicy } from "./adapt.ts";
import type { OpenProposal } from "./idempotency.ts";
import { redactSecrets } from "../redact.ts";
import { buildRunReport, type Links } from "./report.ts";

export type RunDeps = {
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
  sendMessage(report: RunReport, problems: string[]): Promise<void>;
  /** Dry run only: show the message that would have been sent. */
  previewMessage?(report: RunReport, problems: string[]): void;
  log(line: string): void;
};

export type RunOutcome = {
  exitCode: 0 | 1;
  report: RunReport | null;
  actions: ActResult[];
  problems: string[];
  /** False when writing `site/` failed. */
  reportWritten: boolean;
};

export async function runAgent(deps: RunDeps, options: { dryRun: boolean }): Promise<RunOutcome> {
  const problems: string[] = [];
  const read = await readTreasury(deps, problems);
  if (!read) return failEarly(deps, problems, options.dryRun);
  const { snapshot, timeLock } = read;
  const plan = evaluate({ snapshot, policy: deps.policy, timeLock, now: deps.now() });
  const reviews = await step(problems, "proposal review", () =>
    deps.review(policyToReviewPolicy(deps.policy), snapshot),
  );
  const result = await explainPlan(deps, plan, reviews ?? [], problems);
  const actions = await actOnPlan(deps, plan, result, options.dryRun, problems);
  problems.push(
    ...actions.filter((a) => a.kind === "failed").map((a) => `send failed: ${a.error}`),
  );

  const report = sanitizeReport(
    buildRunReport({
      generatedAt: deps.now().toISOString(),
      multisigLabel: deps.multisigLabel,
      snapshot,
      plan,
      policy: deps.policy,
      standsFor: deps.standsFor,
      result,
      actions,
      notProposedByModel: notProposedByModel(plan, result),
      reviews: reviews ?? [],
      links: deps.links,
    }),
  );
  const reportWritten = await writeReport(deps, report, problems);
  await notifyOrLog(deps, report, problems, options.dryRun);
  return { exitCode: problems.length > 0 ? 1 : 0, report, actions, problems, reportWritten };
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
  plan: Plan,
  reviews: ProposalReview[],
  problems: string[],
): Promise<AgentResult> {
  const input = planToAgentInput({ plan, policy: deps.policy, reviews });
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

/** Planned transfers the model's choice (alerts only) left out; 0 when it chose the plan. */
function notProposedByModel(plan: Plan, result: AgentResult): number {
  return planTransfers(plan).length - approvedTransfers(plan, result).length;
}

async function actOnPlan(
  deps: RunDeps,
  plan: Plan,
  result: AgentResult,
  dryRun: boolean,
  problems: string[],
): Promise<ActResult[]> {
  if (approvedTransfers(plan, result).length === 0) return [];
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
  await notifyOrLog(deps, report, problems, dryRun);
  return { exitCode: 1, report, actions: [], problems, reportWritten };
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
): Promise<void> {
  const known = [...problems];
  if (dryRun) {
    deps.previewMessage?.(report, known);
    return;
  }
  await step(problems, "notify", () => deps.sendMessage(report, known));
}

/** Runs one infrastructure step; a failure is recorded (message only) and returns null. */
async function step<T>(problems: string[], name: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    problems.push(redactSecrets(`${name} failed: ${message}`));
    return null;
  }
}
