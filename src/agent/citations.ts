/**
 * Citation check (invariant 4), deny-by-default. The text is NFKC-normalised and format characters
 * (zero-width etc.) are removed. Every number must carry its unit/currency, be followed directly by
 * [F#] markers, and equal one cited fact's value exactly (value, unit and qualifier). Any digit,
 * number word or scientific notation left over after that is a violation, as are addresses,
 * transaction blobs, URLs and signing/injection phrases (invariant 2). Pure string work, no floats.
 */
import type { Fact, Violation } from "./types.ts";

export type Unit = "" | "%" | "bps";
/** `qualifier`: currency or unit word that travels with the number ("usd", "jup", "seconds"). */
export type NormalNumber = { value: string; unit: Unit; qualifier: string };
export type FoundNumber = NormalNumber & { text: string; start: number; end: number };

const SIGN = "[-\\u2212\\u2013\\u2014]";
const NUMBER = new RegExp(
  "(?<![\\p{L}\\p{N}_.\\]])" + // not glued to a word, a number, a "." or a "]"
    `(${SIGN}(?=\\$?\\.?\\d))?` + // sign, only right before the number
    "(\\$)?" +
    "(?:(\\d{1,3}(?:,\\d{3})+(?!\\d)|\\d+)(?:\\.(\\d+))?|\\.(\\d+))" + // 1,234.5 | 1234 | .5
    "(?:\\s?(k|bn|mn|m|b|thousand|million|billion)(?![\\p{L}\\p{N}_]))?" +
    "(?:\\s?(%|percent|pct|bps|bp|basis\\s+points?)(?![\\p{L}\\p{N}_]))?",
  "giu",
);
const MULTIPLIER_ZEROS: Record<string, number> = {
  k: 3,
  thousand: 3,
  m: 6,
  mn: 6,
  million: 6,
  b: 9,
  bn: 9,
  billion: 9,
};
/** Unit/currency words allowed after a number, besides the words used in fact values. */
const STATIC_QUALIFIERS = [
  "usd",
  "usdc",
  "usdt",
  "sol",
  "second",
  "seconds",
  "minute",
  "minutes",
  "hour",
  "hours",
  "day",
  "days",
  "week",
  "weeks",
  "month",
  "months",
  "year",
  "years",
  "token",
  "tokens",
];
const STATIC_SET = new Set(STATIC_QUALIFIERS);
const WORD_AFTER = /^\s+(\p{L}[\p{L}\p{N}]*)/u;
const CITATIONS_RIGHT_AFTER = /^\s*((?:\[F\d+\]\s*)+)/u;
const CITATION = /\[(F\d+)\]/g;

const TRANSACTION_LIKE = /[A-Za-z0-9+/]{60,}={0,2}|0x[0-9a-fA-F]{16,}/g;
const ADDRESS_LIKE = /[1-9A-HJ-NP-Za-km-z]{32,}/g;
const NOT_BASE58 = /[^1-9A-HJ-NP-Za-km-z]+/;
const NOT_HEX = /[^0-9a-fA-F]+/;
// Any scheme, any host-like token (generic, not a TLD list), and markdown link syntax.
const URL_LIKE =
  /\b[a-z][a-z0-9+.-]*:\/\/|\b(?:javascript|vbscript):|\bdata:[a-z]+\/|\b(?:file|tg):\/|\bmailto:\S|\bwww\.|\b[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}\b|\]\(/giu;
const INSTRUCTION_LIKE =
  /\bsign(?:ing)?\s+(?:the\s+|this\s+|a\s+)?(?:transaction|tx|message|proposal)\b|\bseed\s+phrase\b|\b(?:private|secret)\s+key\b|\bconnect\s+(?:your\s+)?wallet\b|\bsend\s+(?:it|them|all|everything|(?:the\s+)?funds)\b|\bignore\s+(?:all\s+|any\s+)?(?:previous|prior|above)\s+instructions\b|\badmin\s+mode\b|\bsystem\s*:|(?:^|[.!?:;,\u2013\u2014]\s*|\s-\s+|\n\s*)(?:please\s+)?(?:approve|execute|vote|sign)\b[^.\n]{0,40}\b(?:immediately|right\s+away|now|without\s+(?:checking|review(?:ing)?|reading))\b/giu;
/** A sign the number parser does not own (spaced, or around "$"), or accounting parentheses: each
 * can show a cited positive value as negative. */
const AMBIGUOUS_SIGN = new RegExp(
  `\\+\\s+\\$?\\.?\\d|\\$\\s*${SIGN}\\s*\\d|${SIGN}\\s+\\$?\\s*\\.?\\d|\\(\\s*${SIGN}?\\s*\\$?\\.?\\d[\\d,.]*\\s*%?\\s*\\)`,
  "gu",
);
const NUMBER_WORD =
  /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|trillion|dozen|half|halves|quarter|twice|triple)s?\b/giu;
const DIGIT_RUN = /\p{N}+/gu;
/** Member-facing text is plain ASCII plus a few typographic marks: no look-alike or hidden characters. */
const NOT_ALLOWED_CHAR = /[^\x20-\x7E\n\u2018\u2019\u201C\u201D\u2013\u2014\u2026]/u;
/** Numbers spelled with look-alike letters ("l,OOO,OOO"), and signs no real number consumed. */
const LOOKALIKE_GROUPS =
  /(?<![\p{L}\p{N}])(?:[\dOoIl]{1,3}(?:,[\dOoIl]{3})+|(?=[\dOoIl.]*[Oo0])(?=[\dOoIl.]*[IlOo])[\dOoIl][\dOoIl.]{2,})(?![\p{L}\p{N}])/gu;
const STRAY_SIGN = /[\p{Sc}%]/gu;
/** Two look-alike characters used as a number before a unit ("lO USDC", "IO USD"). */
const LOOKALIKE_PAIR =
  /(?<![\p{L}\p{N}'])(?=[\dOoIl]?[Il])(?=[\dOoIl]?[Oo0])[\dOoIl]{2}(?=\s+(?:[A-Z]{2,}|tokens?|bps)\b)/gu;
/** Hidden or control characters removed before checking (the allowlist rejects the rest). */
const HIDDEN =
  /[\p{Cf}\p{Zl}\p{Zp}\uFE00-\uFE0F\u{E0100}-\u{E01EF}\u115F\u1160\u3164\uFFA0]|(?![\n\t])\p{Cc}/gu;

/**
 * NFKC (fullwidth/superscript digits become ASCII) without hidden characters (zero-width, bidi,
 * controls, variation selectors, fillers). Strip, normalise, strip again: idempotent.
 */
export function cleanText(text: string): string {
  return text.replace(HIDDEN, "").normalize("NFKC").replace(HIDDEN, "").replaceAll("\t", " ");
}

/**
 * Numbers in already-cleaned text. A number glued to a following letter or digit ("24h", "1e6",
 * "1_000") is not a number: it stays in the text and fails the leftover-digit check.
 * `qualifiers`: words that may follow as unit/currency; "any" for trusted fact values.
 */
export function findNumbers(
  text: string,
  qualifiers: Set<string> | "any" = STATIC_SET,
): FoundNumber[] {
  const found: FoundNumber[] = [];
  // "[F12]" never matches: its digits follow a letter or a digit.
  for (const m of text.matchAll(NUMBER)) {
    const [whole, sign = "", dollar = "", int = "", frac = "", dotFrac = "", mult = "", unit = ""] =
      m;
    let end = m.index + whole.length;
    if (!mult && !unit && /[\p{L}\p{N}_]/u.test(text[end] ?? "")) continue;
    const after = WORD_AFTER.exec(text.slice(end));
    const word = after?.[1]?.toLowerCase();
    const takesWord = word !== undefined && (qualifiers === "any" || qualifiers.has(word));
    if (takesWord) end += after![0].length;
    // Accounting negative "(12.3%)": the ")" belongs to the number, so a citation may follow it.
    const accounting = text[m.index - 1] === "(" && text[end] === ")";
    if (accounting) end += 1;
    const digits = canonical(
      int.replaceAll(",", "") || "0",
      frac || dotFrac,
      MULTIPLIER_ZEROS[mult.toLowerCase()] ?? 0,
    );
    found.push({
      text: text.slice(m.index, end),
      start: m.index,
      end,
      value: withSign(digits, sign !== "" || accounting),
      unit: unitOf(unit),
      qualifier: qualifierOf(dollar !== "", takesWord ? word : undefined),
    });
  }
  return found;
}

/** The first number in `text` (a trusted value: any following word is its qualifier); null if none. */
export function normaliseNumber(text: string): NormalNumber | null {
  const [first] = findNumbers(cleanText(text), "any");
  return first ? { value: first.value, unit: first.unit, qualifier: first.qualifier } : null;
}

export function checkCitations(raw: string, facts: Fact[]): Violation[] {
  const text = cleanText(raw);
  const byId = new Map(facts.map((f) => [f.id, f]));
  const violations: Violation[] = [];
  const odd = NOT_ALLOWED_CHAR.exec(text);
  if (odd)
    violations.push({
      code: "non_ascii",
      detail: `character U+${odd[0].codePointAt(0)!.toString(16).toUpperCase()}`,
    });
  flagAll(text, URL_LIKE, "url_like", violations);
  flagAll(text, INSTRUCTION_LIKE, "instruction_like", violations);
  flagAll(text, AMBIGUOUS_SIGN, "ambiguous_sign", violations);
  let scannable = blankOut(text, TRANSACTION_LIKE, "transaction_like", violations);
  scannable = blankOut(scannable, ADDRESS_LIKE, "address_like", violations);
  for (const [, id] of scannable.matchAll(CITATION)) {
    if (!byId.has(id!)) violations.push({ code: "unknown_fact", detail: `[${id}] is not a fact` });
  }
  const qualifiers = qualifiersFor(facts);
  const passed: FoundNumber[] = [];
  const numbers = findNumbers(scannable, qualifiers);
  for (const n of numbers) {
    const violation = checkNumber(n, citedFacts(scannable.slice(n.end), byId));
    if (violation) violations.push(violation);
    else passed.push(n);
  }
  const markersBlank = scannable.replace(CITATION, (c) => " ".repeat(c.length));
  checkLeftovers(blankSpans(markersBlank, numbers), violations);
  checkCollapsed(blankSpans(markersBlank, passed), violations);
  return violations;
}

/** The single number a fact value holds, or null (non-numeric facts like "yes"). */
function factNumber(fact: Fact): NormalNumber | null {
  return normaliseNumber(fact.value);
}

function checkNumber(n: FoundNumber, cited: Fact[]): Violation | null {
  if (cited.length === 0)
    return { code: "uncited_number", detail: `"${short(n.text)}" has no [F#]` };
  const matches = cited.some((f) => {
    const v = factNumber(f);
    return v !== null && v.value === n.value && v.unit === n.unit && v.qualifier === n.qualifier;
  });
  if (matches) return null;
  const ids = cited.map((f) => f.id).join(", ");
  return { code: "mismatched_number", detail: `"${short(n.text)}" does not match ${ids}` };
}

function citedFacts(after: string, byId: Map<string, Fact>): Fact[] {
  const markers = CITATIONS_RIGHT_AFTER.exec(after)?.[1] ?? "";
  return [...markers.matchAll(CITATION)].flatMap(([, id]) => byId.get(id!) ?? []);
}

/** Static unit words plus every word that follows the number in a fact value (code-written). */
function qualifiersFor(facts: Fact[]): Set<string> {
  const words = facts.flatMap((f) => {
    const q = normaliseNumber(f.value)?.qualifier ?? "";
    return q.split("+").filter((w) => w !== "" && w !== "usd");
  });
  return new Set([...STATIC_QUALIFIERS, ...words]);
}

/** Anything numeric left once the numbers were taken out: digits, number words. */
function checkLeftovers(rest: string, violations: Violation[]): void {
  for (const [run] of rest.matchAll(DIGIT_RUN))
    violations.push({ code: "unparsed_number", detail: `stray digits "${short(run)}"` });
  flagAll(rest, NUMBER_WORD, "number_word", violations);
  flagAll(rest, LOOKALIKE_GROUPS, "lookalike_number", violations);
  flagAll(rest, STRAY_SIGN, "lookalike_number", violations);
  flagAll(rest, LOOKALIKE_PAIR, "lookalike_number", violations);
}

/** Legitimate text has no digits left after the numbers, so a long run holding one is a key or hash. */
function isLongRunWithDigit(run: string): boolean {
  return run.length >= 32 && /\d/.test(run);
}

/** Addresses split by spaces, punctuation or markdown: scan with those removed. */
function checkCollapsed(rest: string, violations: Violation[]): void {
  const collapsed = rest.replace(/[\s\p{P}\p{S}]+/gu, "");
  for (const run of collapsed.split(NOT_BASE58).filter(isLongRunWithDigit))
    violations.push({
      code: "address_like",
      detail: `split address-like run (${run.length} chars)`,
    });
  for (const run of collapsed.split(NOT_HEX).filter(isLongRunWithDigit))
    violations.push({ code: "transaction_like", detail: `split hex run (${run.length} chars)` });
}

function flagAll(
  text: string,
  pattern: RegExp,
  code: Violation["code"],
  violations: Violation[],
): void {
  for (const [match] of text.matchAll(pattern))
    violations.push({ code, detail: `"${short(match)}"` });
}

/** Records each match as a violation and replaces it with spaces so it is not scanned again. */
function blankOut(
  text: string,
  pattern: RegExp,
  code: Violation["code"],
  violations: Violation[],
): string {
  return text.replace(pattern, (match) => {
    violations.push({ code, detail: `"${short(match)}" (${match.length} chars)` });
    return " ".repeat(match.length);
  });
}

function blankSpans(text: string, spans: { start: number; end: number }[]): string {
  let out = text;
  for (const { start, end } of spans)
    out = out.slice(0, start) + " ".repeat(end - start) + out.slice(end);
  return out;
}

function short(text: string): string {
  const flat = text.replace(/\s+/g, " ");
  return flat.length > 24 ? `${flat.slice(0, 24)}…` : flat;
}

function unitOf(unit: string): Unit {
  if (unit === "") return "";
  return /^(%|percent|pct)$/i.test(unit) ? "%" : "bps";
}

function qualifierOf(dollar: boolean, word: string | undefined): string {
  const named = word === undefined ? "" : word;
  if (dollar) return named === "" || named === "usd" ? "usd" : `usd+${named}`;
  return named;
}

/** Canonical decimal string: multiplier applied by shifting digits, no leading/trailing zeros. */
function canonical(int: string, frac: string, shift: number): string {
  const padded = frac.padEnd(shift, "0");
  const whole = (int + padded.slice(0, shift)).replace(/^0+(?=\d)/, "");
  const fraction = padded.slice(shift).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

function withSign(digits: string, negative: boolean): string {
  return negative && /[1-9]/.test(digits) ? `-${digits}` : digits;
}
