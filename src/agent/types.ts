/**
 * What the agent sees and returns. Code builds `AgentInput` from the policy plan; the model only reads
 * it and picks one option id (invariant 2). Every number the model writes must cite a fact (invariant 4).
 */
import type { Source } from "../coingecko/parse.ts";

/** A number or status the model may quote. `value` is the exact display text, e.g. "$12,000.50". */
export type Fact = {
  /** "F1", "F2", …: cited in text as [F1]. */
  id: string;
  /** Code-written, no bare digits (say "operating vault", not "vault 0"). */
  label: string;
  value: string;
  source: Source;
};

export type AgentBreach = { id: string; kind: string; factIds: string[] };

export type OptionKind = "transfer" | "alert" | "hold";

/**
 * One remedy the code allows. The code computed any amount it describes; the model only picks the id.
 * `summary` is code-written text that cites its numbers, e.g. "Move 18,000 USDC [F5] to the operating vault".
 */
export type AgentOption = { id: string; kind: OptionKind; summary: string; factIds: string[] };

/**
 * `options[0]` is the default: the remedy the code would apply without the model. The template
 * fallback picks it. Must hold at least one option.
 */
export type AgentInput = { facts: Fact[]; breaches: AgentBreach[]; options: AgentOption[] };

export type ViolationCode =
  | "llm_error"
  | "bad_json"
  | "unknown_option"
  | "empty_explanation"
  | "too_long"
  | "unknown_fact"
  | "uncited_number"
  | "mismatched_number"
  | "unparsed_number"
  | "number_word"
  | "ambiguous_sign"
  | "address_like"
  | "transaction_like"
  | "url_like"
  | "instruction_like"
  | "non_ascii"
  | "lookalike_number";

export type Violation = { code: ViolationCode; detail: string };

export type AgentResult = {
  /** An id from `input.options`, always. */
  choice: string;
  explanation: string;
  explainedBy: "llm" | "template";
  /** Every violation from every model attempt, in order (empty when the first answer passed). */
  violations: (Violation & { attempt: number })[];
};
