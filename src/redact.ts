/**
 * One redaction pass for anything the run prints, sends or publishes (problems, send errors, log
 * lines, the Telegram text, every report string). Error messages from RPC, HTTP and SDK calls can
 * carry a URL with an API key in it, and the report is public on GitHub Pages.
 */

/** Environment variables whose values are secret (an RPC or LLM URL often embeds a key). */
export const SECRET_ENV = [
  "SOLANA_RPC_URL",
  "COINGECKO_API_KEY",
  "LLM_API_KEY",
  "LLM_BASE_URL",
  "TELEGRAM_BOT_TOKEN",
  "PROPOSER_KEYPAIR_JSON",
] as const;

const MARK = "[redacted]";
/** Values shorter than this are not treated as secrets (they would redact ordinary words). */
const MIN_SECRET_LENGTH = 6;
/** `scheme://user:pass@` → credentials. */
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi;
/** A URL's query string, unless it only says which cluster (Explorer links). */
const URL_QUERY = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#]+)\?([^\s#]*)/gi;
const SAFE_QUERY = /^cluster=(?:devnet|testnet|mainnet-beta)$/;

export function redactSecrets(text: string, env: NodeJS.ProcessEnv = process.env): string {
  let out = text;
  for (const value of secretValues(env)) {
    for (const form of new Set([
      value,
      encodeURIComponent(value),
      compact(value),
      ...urlParts(value),
    ])) {
      out = out.replaceAll(form, MARK);
    }
  }
  return out
    .replace(URL_CREDENTIALS, `$1${MARK}@`)
    .replace(URL_QUERY, (whole, base: string, query: string) =>
      SAFE_QUERY.test(query) ? whole : `${base}?${MARK}`,
    );
}

/** Applies `redactSecrets` to every string inside a JSON-like value (the run report). */
export function redactDeep<T>(value: T, env: NodeJS.ProcessEnv = process.env): T {
  if (typeof value === "string") return redactSecrets(value, env) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, env)) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v, env)])) as T;
  }
  return value;
}

function secretValues(env: NodeJS.ProcessEnv): string[] {
  return SECRET_ENV.map((name) => (env[name] ?? "").trim())
    .filter((v) => v.length >= MIN_SECRET_LENGTH)
    .toSorted((a, b) => b.length - a.length); // longest first: a URL before a key inside it
}

/** The keypair JSON may appear without its whitespace. */
function compact(value: string): string {
  return value.replaceAll(/\s+/g, "");
}

/**
 * A URL-valued secret (an RPC URL with the token in its path) may be quoted with or without a
 * trailing slash: also redact the value without it and each long path segment.
 */
function urlParts(value: string): string[] {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return [];
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return [];
  }
  // Only token-like segments (long, with a digit): words such as "openai" or "solana" stay.
  const segments = url.pathname.split("/").filter((s) => s.length >= 16 && /\d/.test(s));
  // Keys in the query ("?api-key=…") or the user info are echoed alone by some SDK errors.
  // Token-like only (12+ chars with a digit): "?cluster=devnet" must not redact the word "devnet".
  const extra = [...url.searchParams.values(), decodeURIComponent(url.password)].filter(
    (s) => s.length >= 12 && /\d/.test(s),
  );
  return [value.replace(/\/+$/, ""), ...segments, ...extra].filter(
    (s) => s.length >= MIN_SECRET_LENGTH,
  );
}
