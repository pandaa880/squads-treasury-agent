/**
 * Minimal OpenAI-compatible chat completions client over `fetch` (DeepSeek via OpenCode Go for dev,
 * Gemini's OpenAI-compatible endpoint planned). The key is sent only in the Authorization header and
 * never appears in errors, logs or returned values. The model's output is untrusted: callers parse
 * and check it (`src/agent/run.ts`).
 */
import { type LlmSettings, llmSettings } from "../config.ts";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

/** What the agent needs from a model: messages in, raw text out. Fakes implement this in tests. */
export type Llm = { complete(messages: ChatMessage[]): Promise<string> };

export type LlmClientOptions = LlmSettings & {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export function createLlmClient(options: LlmClientOptions): Llm {
  const { apiKey, model, fetchImpl = fetch, timeoutMs = 60_000 } = options;
  const url = `${options.baseUrl.replace(/\/+$/, "")}/chat/completions`;

  async function post(messages: ChatMessage[]): Promise<Response> {
    return fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      // JSON mode where supported; providers that ignore it are handled by extractJsonObject.
      body: JSON.stringify({
        model,
        messages,
        temperature: 0,
        response_format: { type: "json_object" },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  async function complete(messages: ChatMessage[]): Promise<string> {
    for (let attempt = 0; ; attempt += 1) {
      const last = attempt === 1;
      let res: Response;
      try {
        res = await post(messages);
      } catch (error) {
        if (!last && isRetryableError(error)) continue;
        throw new Error(`LLM request failed: ${errorName(error)}`, { cause: error });
      }
      if (!res.ok) {
        await res.body?.cancel();
        if (!last && (res.status === 429 || res.status >= 500)) continue;
        throw new Error(`LLM ${res.status}`);
      }
      return contentOf(await res.json());
    }
  }

  return { complete };
}

/** Client from `.env` (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL). */
export function llmFromEnv(env: NodeJS.ProcessEnv = process.env): Llm {
  return createLlmClient(llmSettings(env));
}

/**
 * The JSON object in a model reply: the whole text, or the span from the first "{" to the last "}"
 * (code fences, leading prose). Throws when there is no object.
 */
export function extractJsonObject(text: string): Record<string, unknown> {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  for (const candidate of [text.trim(), start >= 0 ? text.slice(start, end + 1) : ""]) {
    const parsed = tryParse(candidate);
    if (isObject(parsed)) return parsed;
  }
  throw new Error("no JSON object in model reply");
}

function contentOf(body: unknown): string {
  const choices = isObject(body) && Array.isArray(body.choices) ? body.choices : [];
  const message: unknown = isObject(choices[0]) ? choices[0].message : undefined;
  const content = isObject(message) ? message.content : undefined;
  if (typeof content !== "string") throw new Error("LLM reply has no message content");
  return content;
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRetryableError(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error instanceof TypeError);
}

/** Error class name only: provider messages are not echoed. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown error";
}
