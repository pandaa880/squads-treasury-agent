/**
 * Citation check (invariant 4). Every number in model text must be followed, within a short unit
 * phrase, by one or more [F#] markers, and must equal the value of one cited fact after
 * normalisation. Addresses and transaction-like blobs are rejected outright (invariant 2).
 * Pure string work: no floats, values are compared as canonical decimal strings.
 */
import type { Fact, Violation } from "./types.ts";

export type Unit = "" | "%" | "bps";
export type NormalNumber = { value: string; unit: Unit };
export type FoundNumber = NormalNumber & { text: string; start: number; end: number };

/**
 * A number not glued to a word (so "tUSDC2" and "[F1]" are skipped): optional sign, optional $,
 * digits with valid thousands groups, optional fraction, optional k/M/B/bn suffix and % or bps unit.
 */
const NUMBER =
  /(?<![\p{L}\p{N}_.])([+\-−])?\$?(\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.(\d+))?(?:\s?(k|K|M|B|bn)(?!\p{L}))?(?:\s?(%|bps|bp)(?!\p{L}))?/gu;
const SUFFIX_ZEROS: Record<string, number> = { k: 3, K: 3, M: 6, B: 9, bn: 9 };
/** After a number: up to three words (e.g. "USDC to operating"), then the [F#] markers. */
const CITATIONS_AFTER = /^(?:\s+[\p{L}$]+){0,3}\s*((?:\[F\d+\]\s*)+)/u;
const CITATION = /\[(F\d+)\]/g;

/** Long unbroken base64/base58/hex runs (signatures, serialized transactions) and 0x hex. */
const TRANSACTION_LIKE = /[A-Za-z0-9+/]{60,}={0,2}|0x[0-9a-fA-F]{16,}/g;
/** A base58 run of public-key length (32–44 chars typical; anything 32+ is refused). */
const ADDRESS_LIKE = /[1-9A-HJ-NP-Za-km-z]{32,}/g;

export function findNumbers(text: string): FoundNumber[] {
  const found: FoundNumber[] = [];
  for (const m of text.replace(CITATION, (c) => " ".repeat(c.length)).matchAll(NUMBER)) {
    const [whole, sign = "", int = "", frac = "", suffix = "", unit = ""] = m;
    const start = m.index;
    found.push({
      text: whole,
      start,
      end: start + whole.length,
      value: canonical(sign, int.replaceAll(",", ""), frac, SUFFIX_ZEROS[suffix] ?? 0),
      unit: unit === "" ? "" : unit === "%" ? "%" : "bps",
    });
  }
  return found;
}

/** The first number in `text`, normalised; null when there is none. */
export function normaliseNumber(text: string): NormalNumber | null {
  const [first] = findNumbers(text);
  return first ? { value: first.value, unit: first.unit } : null;
}

export function checkCitations(text: string, facts: Fact[]): Violation[] {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const violations: Violation[] = [];
  const cleaned = blankOut(text, TRANSACTION_LIKE, "transaction_like", violations);
  const scannable = blankOut(cleaned, ADDRESS_LIKE, "address_like", violations);
  for (const [, id] of scannable.matchAll(CITATION)) {
    if (!byId.has(id!)) violations.push({ code: "unknown_fact", detail: `[${id}] is not a fact` });
  }
  for (const n of findNumbers(scannable)) {
    const violation = checkNumber(n, citedFacts(scannable.slice(n.end), byId));
    if (violation) violations.push(violation);
  }
  return violations;
}

function checkNumber(n: FoundNumber, cited: Fact[]): Violation | null {
  if (cited.length === 0) return { code: "uncited_number", detail: `"${n.text}" has no [F#]` };
  const matches = cited.some((f) =>
    findNumbers(f.value).some((v) => v.value === n.value && v.unit === n.unit),
  );
  if (matches) return null;
  const ids = cited.map((f) => f.id).join(", ");
  return { code: "mismatched_number", detail: `"${n.text}" does not match ${ids}` };
}

function citedFacts(after: string, byId: Map<string, Fact>): Fact[] {
  const markers = CITATIONS_AFTER.exec(after)?.[1] ?? "";
  return [...markers.matchAll(CITATION)].flatMap(([, id]) => byId.get(id!) ?? []);
}

/** Records each match as a violation and replaces it with spaces so it is not scanned again. */
function blankOut(
  text: string,
  pattern: RegExp,
  code: Violation["code"],
  violations: Violation[],
): string {
  return text.replace(pattern, (match) => {
    violations.push({ code, detail: `"${match.slice(0, 12)}…" (${match.length} chars)` });
    return " ".repeat(match.length);
  });
}

/** Canonical decimal string: suffix applied by shifting digits, no leading/trailing zeros, no "-0". */
function canonical(sign: string, int: string, frac: string, shift: number): string {
  const padded = frac.padEnd(shift, "0");
  const whole = (int + padded.slice(0, shift)).replace(/^0+(?=\d)/, "");
  const fraction = padded.slice(shift).replace(/0+$/, "");
  const digits = fraction ? `${whole}.${fraction}` : whole;
  const negative = (sign === "-" || sign === "−") && /[1-9]/.test(digits);
  return negative ? `-${digits}` : digits;
}
