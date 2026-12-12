/**
 * The explain step: the model picks one allowed option and explains it with cited facts. Its reply
 * is untrusted: strict shape, option id from the list, citation check. One retry with the
 * violations fed back; then a deterministic template from the facts picks the default option
 * (`options[0]`). The model never produces amounts, addresses or transactions (invariant 2).
 */
import { extractJsonObject, type Llm } from "../llm/client.ts";
import { checkCitations } from "./citations.ts";
import { buildMessages, MAX_EXPLANATION_CHARS, retryMessages } from "./prompt.ts";
import type { AgentInput, AgentResult, Fact, Violation } from "./types.ts";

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
  return { choice, explanation };
}

export function checkAnswer(answer: Answer, input: AgentInput): Violation[] {
  const violations: Violation[] = [];
  if (!input.options.some((o) => o.id === answer.choice))
    violations.push({
      code: "unknown_option",
      detail: `"${answer.choice.slice(0, 40)}" is not an option`,
    });
  const text = answer.explanation.trim();
  if (text === "") violations.push({ code: "empty_explanation", detail: "explanation is empty" });
  if (text.length > MAX_EXPLANATION_CHARS)
    violations.push({
      code: "too_long",
      detail: `${text.length} > ${MAX_EXPLANATION_CHARS} chars`,
    });
  return [...violations, ...checkCitations(text, input.facts)];
}

/**
 * Deterministic fallback: the default option (`options[0]`) and one sentence per breach listing its
 * facts as "label: value [F#]". Labels and summaries are code text but may carry untrusted token
 * names; any that fails the citation check on its own is withheld, so the template always passes.
 */
export function templateAnswer(input: AgentInput): Answer {
  const facts = new Map(input.facts.map((f) => [f.id, f]));
  const safe = (text: string, fallback: string) =>
    checkCitations(text, input.facts).length === 0 ? text : fallback;
  const cite = (f: Fact) => `${safe(f.label, "Fact")}: ${f.value} [${f.id}]`;
  const lines = input.breaches.map(
    (b) => `${humanise(b.kind)}: ${b.factIds.map((id) => cite(facts.get(id)!)).join("; ")}.`,
  );
  const option = input.options[0]!;
  const summary = safe(
    option.summary,
    `${option.kind} (summary withheld: failed the citation check)`,
  );
  const intro = lines.length === 0 ? ["No policy breach found."] : lines;
  return { choice: option.id, explanation: [...intro, `Suggested: ${summary}`].join(" ") };
}

/** Code bugs, not model errors: throw. */
export function assertValidInput(input: AgentInput): void {
  if (input.options.length === 0) throw new Error("AgentInput needs at least one option");
  const ids = new Set(input.facts.map((f) => f.id));
  if (ids.size !== input.facts.length || input.facts.some((f) => !/^F\d+$/.test(f.id)))
    throw new Error("fact ids must be unique F1, F2, …");
  if (new Set(input.options.map((o) => o.id)).size !== input.options.length)
    throw new Error("option ids must be unique");
  const refs = [...input.breaches, ...input.options].flatMap((x) => x.factIds);
  const unknown = refs.filter((id) => !ids.has(id));
  if (unknown.length > 0) throw new Error(`unknown fact ids: ${unknown.join(", ")}`);
}

function humanise(kind: string): string {
  const words = kind.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
