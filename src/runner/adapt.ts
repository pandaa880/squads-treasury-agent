/**
 * The one adapter layer between the policy engine and the agent / review modules (each owns its own
 * small input type). Facts carry exact display text from `src/money`; untrusted text (token symbols,
 * review messages) only ever goes into labels and summaries, never into a fact value (PR #10
 * decision 4), so a number planted in a token name can never be "cited".
 */
import { checkCitations } from "../agent/citations.ts";
import { staticExplanation, templateAnswer } from "../agent/run.ts";
import type { AgentBreach, AgentInput, AgentOption, Fact } from "../agent/types.ts";
import type { Source } from "../coingecko/parse.ts";
import { formatBps, formatMicroUsd, formatUnits } from "../money/index.ts";
import type { Breach, Plan, Policy, Transfer } from "../policy/types.ts";
import { reviewPolicyFrom } from "../review/policy.ts";
import type { Finding, ProposalReview, ReviewPolicy } from "../review/types.ts";
import { SEVERITY_ORDER } from "../review/types.ts";
import { vaultName } from "./describe.ts";

/** Option ids. `options[0]` is always the code's own default (PR #10 template rule). */
export const PLAN_OPTION_ID = "apply-plan";
export const ALERT_OPTION_ID = "alerts-only";
export const HOLD_OPTION_ID = "hold";

/** Review findings shown to the model (most severe first, info left out), to keep the prompt small. */
export const MAX_REVIEW_FINDINGS = 3;
/** Untrusted token symbols and review labels are cut to these lengths before the model sees them. */
export const MAX_SYMBOL = 16;
export const MAX_LABEL = 60;

export type AdaptInput = {
  plan: Plan;
  policy: Pick<Policy, "vaults">;
  reviews?: ProposalReview[];
};

type Draft = { label: string; value: string; source: Source };

/** Hands out F1, F2, … in order. */
class FactList {
  readonly facts: Fact[] = [];
  add(draft: Draft): string {
    const id = `F${this.facts.length + 1}`;
    this.facts.push({ id, ...draft });
    return id;
  }
}

/**
 * Review findings are dropped (least severe first) until the code template fits its length limit,
 * so the fallback always explains the policy breaches instead of a static sentence.
 */
export function planToAgentInput({ plan, policy, reviews = [] }: AdaptInput): AgentInput {
  const findings = topFindings(reviews);
  for (let n = findings.length; n > 0; n -= 1) {
    const input = buildInput(plan, policy, findings.slice(0, n));
    if (templateAnswer(input).explanation !== staticExplanation(input.options[0]!.kind)) {
      return input;
    }
  }
  return buildInput(plan, policy, []);
}

function buildInput(plan: Plan, policy: Pick<Policy, "vaults">, top: Finding[]): AgentInput {
  const list = new FactList();
  const breaches: AgentBreach[] = plan.breaches.map((b, i) => ({
    id: `B${i + 1}`,
    kind: b.kind,
    factIds: breachFacts(b, policy, plan.evaluatedAt).map((d) => list.add(d)),
  }));
  const findings = top.map((f, i): AgentBreach => ({
    id: `R${i + 1}`,
    kind: `review_${f.kind}`,
    factIds: findingFacts(f, plan.evaluatedAt).map((d) => list.add(d)),
  }));
  const options = planOptions(plan, policy, list);
  return { facts: list.facts, breaches: [...breaches, ...findings], options };
}

/** The review's policy, from the members' policy (PR #11 default for the size rule). */
export function policyToReviewPolicy(policy: Pick<Policy, "vaults">): ReviewPolicy {
  return reviewPolicyFrom(policy);
}

/** Transfers the code's plan would make; none when data is missing or stale (invariant 5). */
export function planTransfers(plan: Plan): Transfer[] {
  if (plan.transfersBlocked) return [];
  return plan.remedies.filter((r): r is Transfer => r.kind === "transfer");
}

function planOptions(plan: Plan, policy: Pick<Policy, "vaults">, list: FactList): AgentOption[] {
  if (plan.breaches.length === 0) {
    return [{ id: HOLD_OPTION_ID, kind: "hold", summary: "No breach: do nothing.", factIds: [] }];
  }
  const transfers = planTransfers(plan);
  const alerts: AgentOption = {
    id: ALERT_OPTION_ID,
    kind: "alert",
    summary:
      transfers.length === 0
        ? "Alert members only."
        : "Recommend that members hold off: the planned transfers still go to the members as proposals, never through the spending limit.",
    factIds: [],
  };
  if (transfers.length === 0) return [alerts];
  const parts = transfers.map((t) => transferPart(t, policy, plan.evaluatedAt, list));
  const plan0: AgentOption = {
    id: PLAN_OPTION_ID,
    kind: "transfer",
    summary: `Apply the policy plan: ${parts.map((p) => p.text).join("; ")}.`,
    factIds: parts.flatMap((p) => p.factIds),
  };
  return [plan0, alerts];
}

function transferPart(
  t: Transfer,
  policy: Pick<Policy, "vaults">,
  at: string,
  list: FactList,
): { text: string; factIds: string[] } {
  const to = `to the ${vaultName(policy, t.toVault)}`;
  const source = engineSource(at);
  const amount = list.add({
    label: `${sym(t.symbol)} to move ${to}`,
    value: formatUnits(t.amount, t.decimals),
    source,
  });
  const value = list.add({
    label: `USD value of the ${sym(t.symbol)} move`,
    value: formatMicroUsd(t.valueMicroUsd),
    source,
  });
  return {
    // The marker must follow the number directly (the symbol is not a unit word the checker knows).
    text: `move ${sym(t.symbol)} ${formatUnits(t.amount, t.decimals)} [${amount}] ${to}`,
    factIds: [amount, value],
  };
}

function breachFacts(b: Breach, policy: Pick<Policy, "vaults">, at: string): Draft[] {
  const src = breachSource(b.sources, at);
  const operating = capitalise(vaultName(policy, policy.vaults.operating));
  const usd = (label: string, v: bigint): Draft => ({
    label,
    value: formatMicroUsd(v),
    source: src,
  });
  const pct = (label: string, v: bigint): Draft => ({ label, value: formatBps(v), source: src });
  const secs = (label: string, v: number): Draft => ({ label, value: `${v} s`, source: src });
  switch (b.kind) {
    case "operating_runway":
      return [
        usd(`${operating} stablecoins`, b.haveMicroUsd),
        usd("Runway needed (policy)", b.needMicroUsd),
        ...(b.shortfallAfterPlanMicroUsd > 0n
          ? [usd("Not covered by the plan", b.shortfallAfterPlanMicroUsd)]
          : []),
      ];
    case "operating_volatility":
      return [
        usd(`${operating} non-stable value`, b.volatileMicroUsd),
        usd(`${operating} total`, b.totalMicroUsd),
        pct("Non-stable share", b.shareBps),
        pct("Max non-stable share (policy)", b.maxBps),
        ...(b.excessAfterPlanMicroUsd > 0n
          ? [usd("Excess not covered by the plan", b.excessAfterPlanMicroUsd)]
          : []),
      ];
    case "concentration":
      return [
        pct(`${sym(b.symbol)} share of treasury`, b.shareBps),
        pct("Max token share (policy)", b.maxBps),
      ];
    case "risky_token":
      return [{ label: `${sym(b.symbol)} risk`, value: riskText(b.reason), source: src }];
    case "thin_liquidity":
      return [
        usd(`${sym(b.symbol)} held (all vaults)`, b.holdingMicroUsd),
        usd(`${sym(b.symbol)} top pool liquidity`, b.liquidityMicroUsd),
        ...(b.shareBps === null ? [] : [pct(`${sym(b.symbol)} share of top pool`, b.shareBps)]),
        pct("Max share of a pool (policy)", b.maxBps),
      ];
    case "missing_data":
      // `what` can hold mints and API text: it goes to the report, not to the model.
      return [{ label: "Market or chain data", value: "missing", source: src }];
    case "stale_data":
      return [secs("Data age", b.ageSeconds), secs("Max data age (policy)", b.maxSeconds)];
    case "weak_time_lock":
      return [secs("Time lock", b.seconds), secs("Min time lock (policy)", b.minSeconds)];
  }
}

function riskText(reason: string): string {
  return (
    { freeze_authority: "freeze authority set", mint_authority: "mint authority set" }[reason] ??
    "low GeckoTerminal score"
  );
}

function topFindings(reviews: ProposalReview[]): Finding[] {
  return reviews
    .flatMap((r) => r.findings)
    .filter((f) => f.severity !== "info")
    .toSorted((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity))
    .slice(0, MAX_REVIEW_FINDINGS);
}

/**
 * A finding's proposal number plus every fact whose value is safe to quote: a value that fails the
 * citation check on its own (an address, a transaction blob) is left out, so the template still passes.
 */
function findingFacts(f: Finding, at: string): Draft[] {
  const index: Draft = {
    label: `Pending proposal number (${f.severity} finding)`,
    value: f.proposalIndex.toString(),
    source: f.facts[0]?.source ?? { endpoint: "rpc:proposal", fetchedAt: at },
  };
  const safe = f.facts
    .filter((fact) => quotable(fact.value))
    .map((fact) => ({ ...fact, label: cleanText(fact.label, MAX_LABEL) }));
  return [index, ...safe];
}

function quotable(value: string): boolean {
  const probe: Fact = { id: "F1", label: "", value, source: { endpoint: "", fetchedAt: "" } };
  return checkCitations(`${value} [F1]`, [probe]).length === 0;
}

/** One source per fact: the breach's only source, or all of them joined (oldest time = conservative). */
export function breachSource(sources: Source[], at: string): Source {
  if (sources.length === 0) return engineSource(at);
  if (sources.length === 1) return sources[0]!;
  const fetchedAt = sources.map((s) => s.fetchedAt).toSorted()[0]!;
  return { endpoint: [...new Set(sources.map((s) => s.endpoint))].join(" + "), fetchedAt };
}

function engineSource(at: string): Source {
  return { endpoint: "policy-engine (computed from the snapshot)", fetchedAt: at };
}

/** Untrusted text bound for the model: no control or format characters, one line, bounded. */
export function cleanText(text: string, max: number): string {
  const flat = text
    .replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function sym(symbol: string): string {
  return cleanText(symbol, MAX_SYMBOL) || "token";
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
