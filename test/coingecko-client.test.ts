import { describe, expect, it, vi } from "vitest";
import { createCoinGeckoClient, parseJsonExact } from "../src/coingecko/client.ts";

const KEY = "test-key-not-real";

const limited = () => new Response("", { status: 429, headers: { "retry-after": "2" } });

const bare = (header?: string) =>
  new Response("", { status: 429, headers: header ? { "retry-after": header } : {} });

const timeout = () => Promise.reject(Object.assign(new Error("aborted"), { name: "TimeoutError" }));

function fakeFetch(...responses: Response[]) {
  return vi.fn<typeof fetch>(async () => responses.shift() ?? new Response("{}", { status: 500 }));
}

describe("parseJsonExact", () => {
  // Trust boundary: a float must never touch a price, even if CoinGecko sends a JSON number.
  it("keeps JSON numbers as their exact source text", () => {
    const body = parseJsonExact(
      '{"a":0.190545930974919439559446648997365527845254614685978,"b":1e-7,"c":"1.5"}',
    );
    expect(body).toEqual({
      a: "0.190545930974919439559446648997365527845254614685978",
      b: "1e-7",
      c: "1.5",
    });
  });
});

describe("createCoinGeckoClient", () => {
  it("sends the key only in the pro header and cites the endpoint without it", async () => {
    const fetchImpl = fakeFetch(new Response('{"ok":true}'));
    const client = createCoinGeckoClient({ apiKey: KEY, fetchImpl });
    const fetched = await client.get("/onchain/x", { include: "top_pools" });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(String(url)).not.toContain(KEY);
    expect(new Headers(init?.headers).get("x-cg-pro-api-key")).toBe(KEY);
    expect(fetched.endpoint).toBe("/onchain/x?include=top_pools");
    expect(fetched.body).toEqual({ ok: true });
  });

  it("never puts the key in an error", async () => {
    const client = createCoinGeckoClient({
      apiKey: KEY,
      fetchImpl: fakeFetch(new Response("no", { status: 401 })),
    });
    const error = await client.get("/onchain/x").catch((e: unknown) => e);
    expect(String(error)).toContain("401");
    expect(String(error)).not.toContain(KEY);
  });

  it("retries 429 with backoff, then gives up", async () => {
    const wait = vi.fn(async () => {});
    const ok = createCoinGeckoClient({
      apiKey: KEY,
      wait,
      fetchImpl: fakeFetch(limited(), new Response("{}")),
    });
    await expect(ok.get("/x")).resolves.toMatchObject({ body: {} });
    expect(wait).toHaveBeenCalledWith(2000);

    const fails = createCoinGeckoClient({
      apiKey: KEY,
      wait,
      maxRetries: 1,
      fetchImpl: fakeFetch(limited(), limited()),
    });
    await expect(fails.get("/x")).rejects.toThrow(/429/);
  });

  it("falls back to exponential backoff when retry-after is missing or invalid", async () => {
    const wait = vi.fn(async () => {});
    const client = createCoinGeckoClient({
      apiKey: KEY,
      wait,
      fetchImpl: fakeFetch(bare(), bare("soon"), new Response("{}")),
    });
    await client.get("/x");
    expect(wait.mock.calls).toEqual([[500], [1000]]);
  });

  it("retries a timed-out call once, then gives up", async () => {
    const once = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(timeout)
      .mockResolvedValue(new Response("{}"));
    await expect(
      createCoinGeckoClient({ apiKey: KEY, fetchImpl: once }).get("/x"),
    ).resolves.toMatchObject({ body: {} });
    const always = vi.fn<typeof fetch>(timeout);
    await expect(
      createCoinGeckoClient({ apiKey: KEY, fetchImpl: always }).get("/x"),
    ).rejects.toThrow("aborted");
    expect(always).toHaveBeenCalledTimes(2);
  });

  it("refuses to start without a key", () => {
    expect(() => createCoinGeckoClient({ apiKey: "" })).toThrow(/COINGECKO_API_KEY/);
  });
});
