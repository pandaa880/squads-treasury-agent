/**
 * The explain step: the model picks one allowed option and explains it with cited facts. Its reply
 * is untrusted: strict shape, option id from the list, citation check. One retry with the
 * violations fed back; then a deterministic template from the facts picks the default option
 * (`options[0]`). The model never produces amounts, addresses or transactions (invariant 2).
 */
import { extractJsonObject, type Llm } from "../llm/client.ts";
import { checkCitations, cleanText } from "./citations.ts";
import { buildMessages, MAX_EXPLANATION_CHARS, retryMessages } from "./prompt.ts";
import type { AgentInput, AgentOption, AgentResult, Fact, Violation } from "./types.ts";

const MAX_ATTEMPTS = 2;

type Answer = { choice: string; explanation: string };

export async function explain(input: AgentInput, llm: Llm): Promise<AgentResult> {
  assertValidInput(input);
  const violations: AgentResult["violations"] = [];
  let messages = buildMessages(input);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const { reply, answer, problems } = await ask(llm, messages, input);
    violations.push(...problems.map((v) => ({ ...v, attempt })));
    if (answer && problems.length === 0) return { ...answer, explainedBy: "llm", violations };
    messages = retryMessages(input, reply, problems);
  }
  return { ...templateAnswer(input), explainedBy: "template", violations };
}

async function ask(
  llm: Llm,
  messages: ReturnType<typeof buildMessages>,
  input: AgentInput,
): Promise<{ reply: string; answer: Answer | null; problems: Violation[] }> {
  let reply: string;
  try {
    reply = await llm.complete(messages);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown error";
    return { reply: "", answer: null, problems: [{ code: "llm_error", detail }] };
  }
  const parsed = parseAnswer(reply);
  if ("code" in parsed) return { reply, answer: null, problems: [parsed] };
  return { reply, answer: parsed, problems: checkAnswer(parsed, input) };
}

/** Exactly `{choice: string, explanation: string}`; anything else is bad_json. */
export function parseAnswer(reply: string): Answer | Violation {
  let object: Record<string, unknown>;
  try {
    object = extractJsonObject(reply);
  } catch {
    return { code: "bad_json", detail: "reply is not a JSON object" };
  }
  const keys = Object.keys(object).toSorted().join(",");
  const { choice, explanation } = object;
  if (
    keys !== "choice,explanation" ||
    typeof choice !== "string" ||
    typeof explanation !== "string"
  )
    return { code: "bad_json", detail: 'expected only string fields "choice" and "explanation"' };
  // Cleaned (NFKC, no format characters such as bidi overrides or zero-width spaces) and trimmed
  // here, so the length cap, the citation check and the text members see are the same string.
  return { choice, explanation: cleanText(explanation).trim() };
}

export function checkAnswer(answer: Answer, input: AgentInput): Violation[] {
  const violations: Violation[] = [];
  if (!input.options.some((o) => o.id === answer.choice))
    violations.push({ code: "unknown_option", detail: "choice is not one of the option ids" });
  const text = answer.explanation;
  if (text === "") violations.push({ code: "empty_explanation", detail: "explanation is empty" });
  if (text.length > MAX_EXPLANATION_CHARS) {
    // Not scanned further: bounded work on hostile input.
    violations.push({
      code: "too_long",
      detail: `${text.length} > ${MAX_EXPLANATION_CHARS} chars`,
    });
    return violations;
  }
  return [...violations, ...checkCitations(text, input.facts)];
}

const MAX_LABEL_CHARS = 80;
const MAX_SUMMARY_CHARS = 200;

/**
 * Deterministic fallback, chosen by code: the default option (`options[0]`) and one sentence per
 * breach listing its facts as "label: value [F#]". Labels and summaries are code text but may carry
 * untrusted token names: one that is long, multi-line or fails the citation check is withheld. The
 * assembled text is checked again (citations + length); if it still fails, a static sentence is used.
 */
export function templateAnswer(input: AgentInput): Answer {
  const option = input.options[0]!;
  // Labels may carry untrusted token names: return the cleaned text the checks validate.
  const assembled = cleanText(assembleTemplate(input, option));
  const ok =
    assembled.length <= MAX_EXPLANATION_CHARS &&
    checkCitations(assembled, input.facts).length === 0;
  const explanation = ok ? assembled : staticExplanation(option.kind);
  return { choice: option.id, explanation };
}

export function staticExplanation(kind: AgentOption["kind"]): string {
  return `Automatic explanation unavailable; the policy's default remedy (${kind}) was chosen.`;
}

function assembleTemplate(input: AgentInput, option: AgentOption): string {
  const facts = new Map(input.facts.map((f) => [f.id, f]));
  const checked = (text: string, max: number, fallback: string) =>
    text.length <= max && !/[\r\n]/.test(text) && checkCitations(text, input.facts).length === 0
      ? text
      : fallback;
  const cite = (f: Fact) => `${checked(f.label, MAX_LABEL_CHARS, "Fact")}: ${f.value} [${f.id}]`;
  const lines = input.breaches.map(
    (b) => `${humanise(b.kind)}: ${b.factIds.map((id) => cite(facts.get(id)!)).join("; ")}.`,
  );
  const summary = checked(option.summary, MAX_SUMMARY_CHARS, `${option.kind} (summary withheld)`);
  const intro = lines.length === 0 ? ["No policy breach found."] : lines;
  return [...intro, `Suggested: ${summary}`].join(" ");
}

/** Code bugs, not model errors: throw. */
export function assertValidInput(input: AgentInput): void {
  if (input.options.length === 0) throw new Error("AgentInput needs at least one option");
  // Invariant 5: the fallback picks options[0], so it must not be a transfer on stale/missing data.
  const blocked = input.breaches.some((b) => b.kind === "stale_data" || b.kind === "missing_data");
  if (blocked && input.options[0]!.kind === "transfer")
    throw new Error("the default option must not be a transfer on stale or missing data");
  const ids = new Set(input.facts.map((f) => f.id));
  if (ids.size !== input.facts.length || input.facts.some((f) => !/^F\d+$/.test(f.id)))
    throw new Error("fact ids must be unique F1, F2, …");
  if (new Set(input.options.map((o) => o.id)).size !== input.options.length)
    throw new Error("option ids must be unique");
  const refs = [...input.breaches, ...input.options].flatMap((x) => x.factIds);
  const unknown = refs.filter((id) => !ids.has(id));
  if (unknown.length > 0) throw new Error(`unknown fact ids: ${unknown.join(", ")}`);
  // A value holds at most one number with its unit, so citing it is unambiguous.
  const bad = input.facts.filter((f) => checkCitations(`${f.value} [${f.id}]`, [f]).length > 0);
  if (bad.length > 0)
    throw new Error(`fact values must hold at most one number: ${bad.map((f) => f.id).join(", ")}`);
}

function humanise(kind: string): string {
  const words = kind.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
