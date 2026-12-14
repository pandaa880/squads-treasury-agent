/**
 * Last gate before a run report leaves the process (page, report.json, Telegram). Token symbols and
 * other text can come from untrusted chain or API data: control, format (bidi, zero-width) and
 * line/paragraph separator characters are removed and every string field is length-capped, so a
 * hostile value can neither scramble what members read nor blow up the page or the message.
 */
import type { RunReport } from "../report/types.ts";

const MAX_SYMBOL = 32;
const MAX_FIELD = 1000;

/** Removes control/format characters (keeps newlines) and caps the length with an ellipsis. */
export function safeText(text: string, max: number = MAX_FIELD): string {
  const clean = text.normalize("NFKC").replaceAll(/(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "");
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

/** A token symbol from chain or API data: one line, no control/format characters, at most 32. */
export function safeSymbol(symbol: string): string {
  return safeText(symbol.replaceAll(/\s+/g, " ").trim(), MAX_SYMBOL);
}

export function sanitizeReport(report: RunReport): RunReport {
  return deepClean(report) as RunReport;
}

function deepClean(value: unknown, key = ""): unknown {
  if (typeof value === "string") return safeText(value, key === "symbol" ? MAX_SYMBOL : MAX_FIELD);
  if (Array.isArray(value)) return value.map((v) => deepClean(v));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deepClean(v, k)]));
  }
  return value;
}
