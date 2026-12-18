import { type Sentence, TONE_ORDER } from "./issues.ts";
import type { ReportFact, ReportIssue, RunReport } from "./types.ts";

const CLUSTERS = ["devnet", "mainnet-beta"] as const;
const REMEDY_KINDS = ["transfer", "alert"] as const;
const EXPLAINERS = ["llm", "template"] as const;
const SEVERITIES = ["critical", "high", "medium", "info"] as const;

function describe(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "an array";
  if (typeof v === "object") return "an object";
  return typeof v;
}

function fail(path: string, expected: string, got: unknown): never {
  throw new Error(`report${path}: expected ${expected}, got ${describe(got)}`);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asObject(v: unknown, path: string): Record<string, unknown> {
  if (!isRecord(v)) fail(path, "an object", v);
  if (Object.hasOwn(v, "__proto__")) throw new Error(`report${path}: unexpected key __proto__`);
  return v;
}

function asArray(v: unknown, path: string): unknown[] {
  if (!Array.isArray(v)) fail(path, "an array", v);
  return v;
}

function asString(v: unknown, path: string): string {
  if (typeof v !== "string") fail(path, "a string", v);
  return v;
}

/** A vault index: a whole number 0–255 (Squads vault indexes are u8). */
function asVaultIndex(v: unknown, path: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 255) {
    fail(path, "a whole number 0-255", v);
  }
  return v;
}

function asBoolean(v: unknown, path: string): boolean {
  if (typeof v !== "boolean") fail(path, "a boolean", v);
  return v;
}

function asNullableString(v: unknown, path: string): string | null {
  if (v === null) return null;
  return asString(v, path);
}

function asEnum<T extends string>(v: unknown, set: readonly T[], path: string): T {
  if (typeof v !== "string" || !set.includes(v as T)) {
    const options = set.map((s) => JSON.stringify(s)).join(", ");
    fail(path, `one of ${options}`, v);
  }
  return v as T;
}

/** Validate a value from JSON as a RunReport, with field-path errors. */
export function parseRunReport(input: unknown): RunReport {
  const r = asObject(input, "");

  const holdings = asArray(r.holdings, ".holdings").map((v, i) => {
    const h = asObject(v, `.holdings[${i}]`);
    return {
      vault: asVaultIndex(h.vault, `.holdings[${i}].vault`),
      symbol: asString(h.symbol, `.holdings[${i}].symbol`),
      standsFor: asString(h.standsFor, `.holdings[${i}].standsFor`),
      amount: asString(h.amount, `.holdings[${i}].amount`),
      valueUsd: asNullableString(h.valueUsd, `.holdings[${i}].valueUsd`),
      ...(h.shareBps === undefined
        ? {}
        : { shareBps: asShareBps(h.shareBps, `.holdings[${i}].shareBps`) }),
    };
  });

  const breaches = asArray(r.breaches, ".breaches").map((v, i) => {
    const b = asObject(v, `.breaches[${i}]`);
    const sources = asArray(b.sources, `.breaches[${i}].sources`).map((s, j) => {
      const src = asObject(s, `.breaches[${i}].sources[${j}]`);
      return {
        endpoint: asString(src.endpoint, `.breaches[${i}].sources[${j}].endpoint`),
        fetchedAt: asString(src.fetchedAt, `.breaches[${i}].sources[${j}].fetchedAt`),
      };
    });
    return {
      kind: asString(b.kind, `.breaches[${i}].kind`),
      ...(b.key === undefined ? {} : { key: asString(b.key, `.breaches[${i}].key`) }),
      text: asString(b.text, `.breaches[${i}].text`),
      sources,
    };
  });

  const remedies = asArray(r.remedies, ".remedies").map((v, i) => {
    const rem = asObject(v, `.remedies[${i}]`);
    return {
      kind: asEnum(rem.kind, REMEDY_KINDS, `.remedies[${i}].kind`),
      text: asString(rem.text, `.remedies[${i}].text`),
    };
  });

  let explanation: RunReport["explanation"] = null;
  if (r.explanation !== null) {
    const e = asObject(r.explanation, ".explanation");
    explanation = {
      text: asString(e.text, ".explanation.text"),
      explainedBy: asEnum(e.explainedBy, EXPLAINERS, ".explanation.explainedBy"),
    };
  }

  const proposals = asArray(r.proposals, ".proposals").map((v, i) => {
    const p = asObject(v, `.proposals[${i}]`);
    return {
      index: asString(p.index, `.proposals[${i}].index`),
      status: asString(p.status, `.proposals[${i}].status`),
      url: asString(p.url, `.proposals[${i}].url`),
      summary: asString(p.summary, `.proposals[${i}].summary`),
    };
  });

  const reviewFindings = asArray(r.reviewFindings, ".reviewFindings").map((v, i) => {
    const f = asObject(v, `.reviewFindings[${i}]`);
    return {
      proposalIndex: asString(f.proposalIndex, `.reviewFindings[${i}].proposalIndex`),
      severity: asEnum(f.severity, SEVERITIES, `.reviewFindings[${i}].severity`),
      ...(f.rule === undefined ? {} : { rule: asString(f.rule, `.reviewFindings[${i}].rule`) }),
      message: asString(f.message, `.reviewFindings[${i}].message`),
      ...(f.url === undefined ? {} : { url: asString(f.url, `.reviewFindings[${i}].url`) }),
      ...(f.facts === undefined
        ? {}
        : { facts: asReviewFacts(f.facts, `.reviewFindings[${i}].facts`) }),
    };
  });

  return {
    generatedAt: asString(r.generatedAt, ".generatedAt"),
    cluster: asEnum(r.cluster, CLUSTERS, ".cluster"),
    multisigLabel: asString(r.multisigLabel, ".multisigLabel"),
    ...(r.squadsUrl === undefined ? {} : { squadsUrl: asString(r.squadsUrl, ".squadsUrl") }),
    transfersBlocked: asBoolean(r.transfersBlocked, ".transfersBlocked"),
    ...(r.notifyFailed === undefined
      ? {}
      : { notifyFailed: asBoolean(r.notifyFailed, ".notifyFailed") }),
    holdings,
    breaches,
    remedies,
    explanation,
    proposals,
    reviewFindings,
    ...(r.vaults === undefined ? {} : { vaults: vaultsFor(r.vaults, holdings) }),
    ...(r.issues === undefined ? {} : { issues: asArray(r.issues, ".issues").map(asIssue) }),
    ...(r.facts === undefined ? {} : { facts: asArray(r.facts, ".facts").map(asFact) }),
    ...(r.summary === undefined
      ? {}
      : { summary: asArray(r.summary, ".summary").map((v, i) => asSentence(v, `.summary[${i}]`)) }),
  };
}

function asSentence(v: unknown, path: string): Sentence {
  const o = asObject(v, path);
  return {
    text: asString(o.text, `${path}.text`),
    cites: asArray(o.cites, `${path}.cites`).map((c, j) => asFactId(c, `${path}.cites[${j}]`)),
  };
}

/** Values that end up in HTML attributes and ids get a strict format, not just "a string". */
function asBps(v: unknown, path: string): string | null {
  const s = asNullableString(v, path);
  if (s !== null && !/^\d{1,12}$/.test(s)) fail(path, "whole basis points", v);
  return s;
}

function asFactId(v: unknown, path: string): string {
  const s = asString(v, path);
  if (!/^F\d{1,4}$/.test(s)) fail(path, "a fact id like F3", v);
  return s;
}

function asIssue(v: unknown, i: number): ReportIssue {
  const p = `.issues[${i}]`;
  const o = asObject(v, p);
  const rank = o.rank;
  if (typeof rank !== "number" || !Number.isInteger(rank) || rank < 0)
    fail(`${p}.rank`, "a whole number", rank);
  return {
    key: asString(o.key, `${p}.key`),
    rank,
    headline: asString(o.headline, `${p}.headline`),
    value: asString(o.value, `${p}.value`),
    target: asString(o.target, `${p}.target`),
    meterBps: asBps(o.meterBps, `${p}.meterBps`),
    limitBps: asBps(o.limitBps, `${p}.limitBps`),
    tone: asEnum(o.tone, TONE_ORDER, `${p}.tone`),
    action: asString(o.action, `${p}.action`),
    sentences: asArray(o.sentences, `${p}.sentences`).map((s, j) =>
      asSentence(s, `${p}.sentences[${j}]`),
    ),
  };
}

/** A share of one vault: whole basis points, at most 10000 (100%), or null when unpriced. */
function asShareBps(v: unknown, path: string): string | null {
  const bps = asBps(v, path);
  if (bps !== null && BigInt(bps) > 10_000n) fail(path, "at most 10000 basis points", v);
  return bps;
}

/** Parse `vaults`; every holding must belong to one of them, or the page would drop it silently. */
function vaultsFor(
  v: unknown,
  holdings: { vault: number }[],
): { index: number; name: string; totalUsd: string }[] {
  const vaults = asArray(v, ".vaults").map(asVault);
  const known = new Set(vaults.map((x) => x.index));
  holdings.forEach((h, i) => {
    if (!known.has(h.vault)) fail(`.holdings[${i}].vault`, "a vault listed in .vaults", h.vault);
  });
  return vaults;
}

function asVault(v: unknown, i: number): { index: number; name: string; totalUsd: string } {
  const p = `.vaults[${i}]`;
  const o = asObject(v, p);
  return {
    index: asVaultIndex(o.index, `${p}.index`),
    name: asString(o.name, `${p}.name`),
    totalUsd: asString(o.totalUsd, `${p}.totalUsd`),
  };
}

function asReviewFacts(v: unknown, path: string): { label: string; value: string }[] {
  return asArray(v, path).map((item, j) => {
    const fact = asObject(item, `${path}[${j}]`);
    return {
      label: asString(fact.label, `${path}[${j}].label`),
      value: asString(fact.value, `${path}[${j}].value`),
    };
  });
}

function asFact(v: unknown, i: number): ReportFact {
  const p = `.facts[${i}]`;
  const o = asObject(v, p);
  return {
    id: asFactId(o.id, `${p}.id`),
    label: asString(o.label, `${p}.label`),
    value: asString(o.value, `${p}.value`),
    endpoint: asString(o.endpoint, `${p}.endpoint`),
    fetchedAt: asString(o.fetchedAt, `${p}.fetchedAt`),
    breachKey: asNullableString(o.breachKey, `${p}.breachKey`),
  };
}
