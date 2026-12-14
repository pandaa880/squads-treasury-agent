/**
 * Minimal CoinGecko client for Pro and Demo keys. The API key is sent only in the plan's header and
 * never appears in errors, logs or returned values. Responses are untrusted: callers parse them with
 * `src/coingecko/parse.ts`. One client serves one run: identical requests are fetched once and
 * shared (per-run cache, invariant 9); failed requests are not cached.
 */

/** Base URL and key header per plan, from the official OpenAPI specs (pro-api.json, demo-api.json). */
export const COINGECKO_PLANS = {
  pro: { baseUrl: "https://pro-api.coingecko.com/api/v3", keyHeader: "x-cg-pro-api-key" },
  demo: { baseUrl: "https://api.coingecko.com/api/v3", keyHeader: "x-cg-demo-api-key" },
} as const;
export type CoinGeckoPlan = keyof typeof COINGECKO_PLANS;

export type Fetched = {
  /** Raw response text (for fixtures). */
  text: string;
  /** JSON body; every JSON number is kept as its exact source text (a string), never a float. */
  body: unknown;
  /** Endpoint path + query, without the key: used for citations. */
  endpoint: string;
  fetchedAt: string;
};

export type CoinGeckoClient = {
  get(path: string, query?: Record<string, string>): Promise<Fetched>;
};

export type ClientOptions = {
  apiKey: string;
  /** Defaults to "pro". */
  plan?: CoinGeckoPlan;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  maxRetries?: number;
  timeoutMs?: number;
  /** Injected for tests; defaults to a real delay. */
  wait?: (ms: number) => Promise<void>;
};

export function createCoinGeckoClient(options: ClientOptions): CoinGeckoClient {
  const apiKey = options.apiKey?.trim();
  if (!apiKey) throw new Error("COINGECKO_API_KEY is not set");
  const plan = COINGECKO_PLANS[options.plan ?? "pro"];
  if (!plan) throw new Error('COINGECKO_API_PLAN must be "pro" or "demo"');
  const {
    baseUrl = plan.baseUrl,
    fetchImpl = fetch,
    maxRetries = 3,
    // Onchain endpoints were seen taking 17–32 s (2026-12-12); a timed-out call is retried once.
    timeoutMs = 30_000,
    wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  } = options;

  const cache = new Map<string, Promise<Fetched>>();

  function get(path: string, query: Record<string, string> = {}): Promise<Fetched> {
    const qs = new URLSearchParams(query).toString();
    const endpoint = qs ? `${path}?${qs}` : path;
    const cached = cache.get(endpoint);
    if (cached) return cached;
    const request = fetchOnce(endpoint);
    cache.set(endpoint, request);
    request.catch(() => cache.delete(endpoint));
    return request;
  }

  async function fetchOnce(endpoint: string): Promise<Fetched> {
    for (let attempt = 0; ; attempt += 1) {
      let res: Response;
      try {
        res = await fetchImpl(`${baseUrl}${endpoint}`, {
          headers: { accept: "application/json", [plan.keyHeader]: apiKey },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        if (isTimeout(error) && attempt === 0 && maxRetries > 0) continue;
        throw error;
      }
      if (res.status === 429 && attempt < maxRetries) {
        await res.body?.cancel();
        await wait(retryDelayMs(res, attempt));
        continue;
      }
      if (!res.ok) throw new Error(`CoinGecko ${res.status} for ${endpoint}`);
      const text = await res.text();
      return { text, body: parseJsonExact(text), endpoint, fetchedAt: new Date().toISOString() };
    }
  }

  return { get };
}

/** JSON.parse that turns every number into its exact source text (Node 24 reviver context). */
export function parseJsonExact(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) =>
    typeof value === "number" && context?.source !== undefined ? context.source : value,
  );
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

function retryDelayMs(res: Response, attempt: number): number {
  const retryAfter = Number(res.headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter, 60) * 1000;
  return Math.min(500 * 2 ** attempt, 60_000);
}

/** Client from `.env`: COINGECKO_API_KEY and COINGECKO_API_PLAN ("pro" default, or "demo"). */
export function coinGeckoFromEnv(env: NodeJS.ProcessEnv = process.env): CoinGeckoClient {
  const plan = env.COINGECKO_API_PLAN || "pro";
  if (plan !== "pro" && plan !== "demo")
    throw new Error('COINGECKO_API_PLAN must be "pro" or "demo"');
  return createCoinGeckoClient({ apiKey: env.COINGECKO_API_KEY ?? "", plan });
}
