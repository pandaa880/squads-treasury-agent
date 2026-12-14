/**
 * Turns the model's checked explanation into per-issue sentences: each sentence goes to the issue
 * whose facts it cites. Pure text work on an explanation that already passed the citation check.
 */
export type Sentence = { text: string; cites: string[] };
export type Tone = "blocked" | "vote" | "fix" | "watch";

/** Order members should read issues in: what stops the agent, what needs a vote, what to fix, what to watch. */
export const TONE_ORDER: readonly Tone[] = ["blocked", "vote", "fix", "watch"];

const CITE = /\[(F\d+)\]/g;

/** Splits after ". ", "! " or "? " (a decimal point has no space after it, so "62.6%" stays whole). */
export function splitSentences(text: string): Sentence[] {
  const parts: string[] = [];
  for (const raw of text.split(/(?<=[.!?])(?<!\b(?:[Ee]\.[Gg]|[Ii]\.[Ee]|[Vv][Ss])\.)\s+/)) {
    const part = raw.trim();
    if (part === "") continue;
    // A marker written after the full stop ("… short. [F1] Next") belongs to the sentence before.
    const lead = /^((?:\[F\d+\]\s*)+)(.*)$/s.exec(part);
    if (lead && parts.length > 0) {
      const rest = lead[2]!.trim();
      // "[F1]." : the stray full stop also belongs to the sentence before.
      const tail = /^[.!?]*$/.test(rest) ? rest : "";
      parts[parts.length - 1] += ` ${lead[1]!.trim()}${tail}`;
      if (rest !== "" && tail === "") parts.push(rest);
    } else parts.push(part);
  }
  return parts.map((s) => ({
    text: s,
    cites: [...new Set([...s.matchAll(CITE)].map((m) => m[1]!))],
  }));
}

export function assignSentences(
  sentences: Sentence[],
  facts: { id: string; breachKey: string | null }[],
  issueKeys: string[],
): { byIssue: Map<string, Sentence[]>; summary: Sentence[] } {
  const keyOf = new Map(facts.map((f) => [f.id, f.breachKey]));
  const byIssue = new Map<string, Sentence[]>();
  const summary: Sentence[] = [];
  for (const sentence of sentences) {
    const keys = new Set(sentence.cites.map((id) => keyOf.get(id)).filter((k) => k != null));
    const issue = issueKeys.find((k) => keys.has(k));
    if (issue) byIssue.set(issue, [...(byIssue.get(issue) ?? []), sentence]);
    else summary.push(sentence);
  }
  return { byIssue, summary };
}

export function rankTone(kind: string, hasProposal: boolean): Tone {
  if (kind === "stale_data" || kind === "missing_data") return "blocked";
  if (hasProposal) return "vote";
  return kind === "thin_liquidity" ? "watch" : "fix";
}

/** Pending proposals the review flags critical or high: shown before anything else. */
export function seriousFindings<T extends { severity: string }>(report: {
  reviewFindings: T[];
}): T[] {
  return report.reviewFindings.filter((f) => f.severity === "critical" || f.severity === "high");
}

/** Removes `[F3]` markers, for plain-text channels. */
export function stripCites(text: string): string {
  return text.replaceAll(/\s?\[F\d+\]/g, "");
}
