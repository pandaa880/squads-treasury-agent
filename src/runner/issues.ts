/**
 * Builds the report's ranked issues and citable facts: code-written figures for each breach, plus
 * the model's (already checked) sentences attached to the breach whose facts they cite.
 */
import type { AgentInput } from "../agent/types.ts";
import { formatBps, formatMicroUsd, parseUsdToMicro } from "../money/index.ts";
import type { Breach, Plan, Policy } from "../policy/types.ts";
import {
  assignSentences,
  rankTone,
  type Sentence,
  splitSentences,
  TONE_ORDER,
} from "../report/issues.ts";
import type { ReportFact, ReportIssue } from "../report/types.ts";
import type { ActResult } from "./act.ts";

const SCALE = 10_000n;

export type IssuePolicy = Pick<Policy, "vaults"> &
  Partial<Pick<Policy, "monthlyBurnUsd" | "operatingRunwayMonths">>;

export function buildIssues(args: {
  plan: Plan;
  policy: IssuePolicy;
  actions: ActResult[];
  input: AgentInput | null;
  explanation: string | null;
}): { issues: ReportIssue[]; facts: ReportFact[]; summary: Sentence[] } {
  const owners = factOwners(args.plan, args.input);
  const drafts = args.plan.breaches.map((b, i) => {
    const key = breachKey(b);
    const action = actionFor(b, args.actions);
    return { i, key, tone: rankTone(b.kind, action !== null), b, action };
  });
  const ranked = drafts.toSorted(
    (x, y) => TONE_ORDER.indexOf(x.tone) - TONE_ORDER.indexOf(y.tone) || x.i - y.i,
  );
  const order = ranked.map((d) => d.key);
  const facts = reportFacts(args.input, owners, order);
  const { byIssue, summary } = assignSentences(
    args.explanation ? splitSentences(args.explanation) : [],
    facts,
    order,
  );
  const issues = ranked.map((d, n): ReportIssue => {
    const figures = issueFigures(d.b, args.policy);
    return {
      key: d.key,
      rank: n + 1,
      ...figures,
      tone: d.tone,
      action: d.action ?? defaultAction(d.b),
      sentences: byIssue.get(d.key) ?? [],
    };
  });
  return { issues, facts, summary };
}

/** Every breach key that lists each fact (a shared fact, like the treasury total, has several). */
export function factOwners(plan: Plan, input: AgentInput | null): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  for (const agentBreach of input?.breaches ?? []) {
    const match = /^B(\d+)$/.exec(agentBreach.id);
    const breach = match ? plan.breaches[Number(match[1]) - 1] : undefined;
    if (!breach) continue;
    for (const id of agentBreach.factIds)
      owners.set(id, [...(owners.get(id) ?? []), breachKey(breach)]);
  }
  return owners;
}

/** Facts the model saw; each belongs to its best-ranked breach (null: options/findings only). */
function reportFacts(
  input: AgentInput | null,
  owners: Map<string, string[]>,
  order: string[],
): ReportFact[] {
  if (!input) return [];
  return input.facts.map((f) => ({
    id: f.id,
    label: f.label,
    value: f.value,
    endpoint: f.source.endpoint,
    fetchedAt: f.source.fetchedAt,
    breachKey: order.find((key) => owners.get(f.id)?.includes(key)) ?? null,
  }));
}

/** "Approve #8" when a proposal for this breach exists; "Moved via spending limit" when spent. */
function actionFor(b: Breach, actions: ActResult[]): string | null {
  const mine = actions.filter((a) => a.transfer.breach === b.kind);
  if (mine.some((a) => a.kind === "spent")) return "Moved via spending limit";
  const indexes = mine.flatMap((a) =>
    a.kind === "proposed" || a.kind === "already_proposed" ? [`#${a.index}`] : [],
  );
  return indexes.length > 0 ? `Approve ${indexes.join(", ")}` : null;
}

function defaultAction(b: Breach): string {
  switch (b.kind) {
    case "missing_data":
    case "stale_data":
      return "No proposals until data is fresh";
    case "weak_time_lock":
      return "Members: raise the time lock";
    case "thin_liquidity":
      return "Watch";
    default:
      return "Members decide";
  }
}

type Figures = Pick<ReportIssue, "headline" | "value" | "target" | "meterBps" | "limitBps">;

function issueFigures(b: Breach, policy: IssuePolicy): Figures {
  const none = { meterBps: null, limitBps: null };
  switch (b.kind) {
    case "operating_runway":
      return {
        headline: "Runway",
        ...runwayValue(b.haveMicroUsd, b.needMicroUsd, policy),
        meterBps: ratioBps(b.haveMicroUsd, b.needMicroUsd),
        limitBps: SCALE.toString(),
      };
    case "operating_volatility":
      return {
        headline: "Price exposure",
        value: formatBps(b.shareBps),
        target: `non-stable, max ${formatBps(b.maxBps)}`,
        meterBps: b.shareBps.toString(),
        limitBps: b.maxBps.toString(),
      };
    case "concentration":
      return {
        headline: `${b.symbol} share of treasury`,
        value: formatBps(b.shareBps),
        target: `max ${formatBps(b.maxBps)}`,
        meterBps: b.shareBps.toString(),
        limitBps: b.maxBps.toString(),
      };
    case "risky_token":
      return {
        headline: `${b.symbol} token risk`,
        value: b.reason.replaceAll("_", " "),
        target: "policy flags it",
        ...none,
      };
    case "thin_liquidity":
      return {
        headline: `${b.symbol} pool share`,
        value: b.shareBps === null ? "empty pool" : formatBps(b.shareBps),
        target: `of its top pool, max ${formatBps(b.maxBps)}`,
        meterBps: b.shareBps?.toString() ?? null,
        limitBps: b.shareBps === null ? null : b.maxBps.toString(),
      };
    case "weak_time_lock":
      return {
        headline: "Time lock",
        value: `${b.seconds} s`,
        target: `policy wants ${b.minSeconds} s`,
        meterBps: ratioBps(BigInt(b.seconds), BigInt(b.minSeconds)),
        limitBps: SCALE.toString(),
      };
    case "stale_data":
      return {
        headline: "Data is stale",
        value: `${b.ageSeconds} s old`,
        target: `max ${b.maxSeconds} s`,
        ...none,
      };
    case "missing_data":
      return {
        headline: "Data missing",
        value: "no price or balance",
        target: "alerts only",
        ...none,
      };
  }
}

/** "2.4 months" (rounded down) when the policy states a monthly spend, else dollars. */
function runwayValue(
  have: bigint,
  need: bigint,
  policy: IssuePolicy,
): Pick<ReportIssue, "value" | "target"> {
  const burn = policy.monthlyBurnUsd ? parseUsdToMicro(policy.monthlyBurnUsd) : 0n;
  if (burn > 0n && policy.operatingRunwayMonths) {
    const tenths = (have * 10n) / burn;
    return {
      value: `${tenths / 10n}.${tenths % 10n} months`,
      target: `policy wants ${policy.operatingRunwayMonths} · ${formatMicroUsd(have)} of ${formatMicroUsd(need)}`,
    };
  }
  return { value: formatMicroUsd(have), target: `of ${formatMicroUsd(need)} needed` };
}

/** part / whole on the 0–10000 scale, capped at 2× so a huge value still draws. */
function ratioBps(part: bigint, whole: bigint): string | null {
  if (whole <= 0n) return null;
  const r = (part * SCALE) / whole;
  return (r > 2n * SCALE ? 2n * SCALE : r).toString();
}

/**
 * Same issue across runs: kind, plus the token's mint (symbols are untrusted and not unique), plus
 * a coarse level so a breach that gets much worse (2x, 5x the limit) counts as new.
 */
export function breachKey(b: Breach): string {
  switch (b.kind) {
    case "risky_token":
      return `${b.kind}:${b.mint}:${b.reason}`;
    case "concentration":
      return `${b.kind}:${b.mint}:${level(b.shareBps, b.maxBps)}`;
    case "thin_liquidity":
      return `${b.kind}:${b.mint}:${b.shareBps === null ? "empty" : level(b.shareBps, b.maxBps)}`;
    case "operating_volatility":
      return `${b.kind}:${level(b.shareBps, b.maxBps)}`;
    case "operating_runway":
      return `${b.kind}:${level(b.needMicroUsd, b.haveMicroUsd)}`;
    default:
      return b.kind;
  }
}

/** 1 = over the limit, 2 = twice it, 5 = five times it (exact bigint). */
function level(value: bigint, limit: bigint): 1 | 2 | 5 {
  if (value >= 5n * limit) return 5;
  return value >= 2n * limit ? 2 : 1;
}
