/**
 * Minimal OpenAI-compatible chat completions client over `fetch` (DeepSeek via OpenCode Go for dev,
 * Gemini's OpenAI-compatible endpoint planned). The key is sent only in the Authorization header and
 * never appears in errors, logs or returned values. The model's output is untrusted: callers parse
 * and check it (`src/agent/run.ts`).
 */
import { type LlmSettings, llmSettings } from "../config.ts";

/** A chat reply is a few KB; anything far larger is hostile or broken. */
const MAX_REPLY_BYTES = 256 * 1024;

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

/** What the agent needs from a model: messages in, raw text out. Fakes implement this in tests. */
export type Llm = { complete(messages: ChatMessage[]): Promise<string> };

export type LlmClientOptions = LlmSettings & {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Base delay before the one retry; the actual delay is jittered to 1–2× this. */
  retryDelayMs?: number;
  /** Injected for tests. */
  wait?: (ms: number) => Promise<void>;
  random?: () => number;
};

type Outcome = { content: string } | { retryable: boolean; error: string };

export function createLlmClient(options: LlmClientOptions): Llm {
  const {
    apiKey,
    model,
    fetchImpl = fetch,
    timeoutMs = 60_000,
    retryDelayMs = 1_000,
    wait = (ms) => new Promise((r) => setTimeout(r, ms)),
    random = Math.random,
  } = options;
  const url = `${checkedBaseUrl(options.baseUrl)}/chat/completions`;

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
      // Also bounds reading the body.
      signal: AbortSignal.timeout(timeoutMs),
      // Never re-send the prompt and the key to wherever a redirect points.
      redirect: "error",
    });
  }

  /** One request, never throwing: errors carry no cause, body, header or URL. */
  async function attempt(messages: ChatMessage[]): Promise<Outcome> {
    let res: Response;
    try {
      res = await post(messages);
    } catch (error) {
      return {
        retryable: isRetryableError(error),
        error: `LLM request failed (${errorName(error)})`,
      };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { retryable: res.status === 429 || res.status >= 500, error: `LLM ${res.status}` };
    }
    if (Number(res.headers.get("content-length") ?? 0) > MAX_REPLY_BYTES) {
      await res.body?.cancel().catch(() => undefined);
      return { retryable: false, error: "LLM reply is too large" };
    }
    let text: string | null;
    try {
      text = await readCapped(res, MAX_REPLY_BYTES);
    } catch (error) {
      // A timeout or a connection reset mid-body: same rule as a failed request.
      return isTimeout(error)
        ? { retryable: true, error: "LLM reply timed out" }
        : { retryable: isRetryableError(error), error: `LLM request failed (${errorName(error)})` };
    }
    if (text === null) return { retryable: false, error: "LLM reply is too large" };
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return { retryable: false, error: "LLM reply is not JSON" };
    }
    const content = contentOf(body);
    return content === null
      ? { retryable: false, error: "LLM reply has no message content" }
      : { content };
  }

  async function complete(messages: ChatMessage[]): Promise<string> {
    const first = await attempt(messages);
    if ("content" in first) return first.content;
    if (!first.retryable) throw new Error(first.error);
    await wait(Math.round(retryDelayMs * (1 + random())));
    const second = await attempt(messages);
    if ("content" in second) return second.content;
    throw new Error(second.error);
  }

  return { complete };
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** https only, except a local server (e.g. a dev proxy on localhost). No trailing slash. */
function checkedBaseUrl(baseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error("LLM_BASE_URL is not a valid URL");
  }
  const local = parsed.protocol === "http:" && LOCAL_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== "https:" && !local)
    throw new Error("LLM_BASE_URL must use https (http only for localhost)");
  return baseUrl.replace(/\/+$/, "");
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

function contentOf(body: unknown): string | null {
  const choices = isObject(body) && Array.isArray(body.choices) ? body.choices : [];
  const message: unknown = isObject(choices[0]) ? choices[0].message : undefined;
  const content = isObject(message) ? message.content : undefined;
  return typeof content === "string" ? content : null;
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

function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

function isRetryableError(error: unknown): boolean {
  return isTimeout(error) || error instanceof TypeError;
}

/** Error class name only: provider messages are not echoed. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown error";
}

/** Reads the body as UTF-8, stopping (and cancelling) once it passes `maxBytes`: null if it did. */
async function readCapped(res: Response, maxBytes: number): Promise<string | null> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
