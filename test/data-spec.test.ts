// Spec-based adversarial tests for src/coingecko/* and src/treasury/*.
// Written from AGENTS.md (trust model, invariants 4, 5, 7, 8, 9), docs/architecture.md and the
// bodies of PRs #4 and #5, not from the implementation. A failing test here points at either a bug
// or a spec ambiguity; the ambiguous ones say so in a comment.
import { MintLayout, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CoinGeckoClient,
  type Fetched,
  createCoinGeckoClient,
  parseJsonExact,
} from "../src/coingecko/client.ts";
import { fetchMarket, type MarketData } from "../src/coingecko/market.ts";
import { parseTokenInfo, parseTokenLiquidity, parseTokenPrices } from "../src/coingecko/parse.ts";
import { readVaultHoldings, SOL, type Holding } from "../src/treasury/balances.ts";
import { buildSnapshot, totalMicroUsd, type ValuedHolding } from "../src/treasury/snapshot.ts";
// oxlint-disable consistent-function-scoping -- small helpers stay next to the test they serve
import { FETCHED_AT, fetchedFrom, fixtureClient, MINTS } from "./helpers/coingecko.ts";

const KEY = "SECRET-KEY-do-not-leak-0123456789";
const A = MINTS.USDC;
const B = MINTS.JUP;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const priceBody = (token_prices: unknown) => ({ data: { attributes: { token_prices } } });
const pricesOf = (token_prices: unknown, requested: string[] = [A]) =>
  parseTokenPrices(fetchedFrom(priceBody(token_prices)), requested);

// ---------------------------------------------------------------------------------------------
// parseJsonExact
// ---------------------------------------------------------------------------------------------
describe("parseJsonExact (numbers never become floats)", () => {
  it("does not let a __proto__ key pollute Object.prototype", () => {
    parseJsonExact('{"__proto__":{"polluted":"yes"}}');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// parseTokenPrices: untrusted CoinGecko responses
// ---------------------------------------------------------------------------------------------
describe("parseTokenPrices (untrusted input: bad values are missing, never $0)", () => {
  it.each([
    ["NaN"],
    ["0x10"],
    [" 1"],
    ["1 "],
    ["1.2.3"],
    ["0.0"],
    ["-0"],
    ["1" + "0".repeat(60)], // beyond the 10^40 magnitude cap
    ["9".repeat(300)], // beyond the 256 character cap
    ["null"],
    [null],
    [true],
    [[]],
    [{ usd: "1" }],
  ])("treats price %j as missing", (price) => {
    const r = pricesOf({ [A]: price });
    expect(r.prices.has(A)).toBe(false);
    expect(r.missing).toEqual([A]);
  });

  it("never returns a price that differs from the response text", () => {
    // Exponent notation is ambiguous in the spec: accepting it exactly or rejecting it are both
    // fine; guessing a different value is not.
    for (const text of ["1e-7", "1E3", "2.5e0"]) {
      const price = pricesOf({ [A]: text }).prices.get(A);
      expect(price === undefined || price === text).toBe(true);
    }
  });

  it("does not match a price key by case (Solana addresses are case-sensitive)", () => {
    const r = pricesOf({ [A.toLowerCase()]: "1.0", [A.toUpperCase()]: "2.0" });
    expect(r.prices.has(A)).toBe(false);
    expect(r.missing).toEqual([A]);
  });

  it("does not return prices for mints nobody asked for", () => {
    const r = pricesOf({ [A]: "1.0", [B]: "2.0", "attacker-key": "3.0" }, [A]);
    expect([...r.prices.keys()]).toEqual([A]);
    expect(r.missing).toEqual([]);
  });

  it("lists every requested mint exactly once, either priced or missing", () => {
    const r = pricesOf({ [A]: "1.0" }, [A, B, B, A]);
    const covered = [...r.prices.keys(), ...r.missing].toSorted();
    expect(covered).toEqual([A, B].toSorted());
  });

  it.each([[null], ["str"], [[]], [42]])(
    "token_prices = %j: every mint is missing (or the parse throws), never priced",
    (token_prices) => {
      let r;
      try {
        r = pricesOf(token_prices);
      } catch {
        return;
      }
      expect(r.prices.size).toBe(0);
      expect(r.missing).toEqual([A]);
    },
  );

  it("is not fooled by prototype keys", () => {
    const text = `{"data":{"attributes":{"token_prices":{"__proto__":"5","constructor":"6","toString":"7"}}}}`;
    const fetched: Fetched = {
      text,
      body: parseJsonExact(text),
      endpoint: "/x",
      fetchedAt: FETCHED_AT,
    };
    const r = parseTokenPrices(fetched, ["__proto__", "constructor", "toString", "hasOwnProperty"]);
    expect(r.prices.has("hasOwnProperty")).toBe(false);
    expect(({} as Record<string, unknown>)["5"]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// parseTokenInfo
// ---------------------------------------------------------------------------------------------
const infoOf = (attributes: unknown) => parseTokenInfo(fetchedFrom({ data: { attributes } }), A);

describe("parseTokenInfo (untrusted input)", () => {
  it.each([["NaN"], ["-1"], ["abc"], [null], [true], [{}], [[]], ["Infinity"]])(
    "gt_score %j is null (invalid or negative)",
    (score) => {
      expect(infoOf({ gt_score: score }).gtScore).toBeNull();
    },
  );

  it.each([[-5], [1.5], ["abc"], [null], [{}]])("holders.count %j is null", (count) => {
    expect(infoOf({ holders: { count } }).holdersCount).toBeNull();
  });

  it("reports the requested mint and the response source, not values from the body", () => {
    const r = parseTokenInfo(
      {
        ...fetchedFrom({ data: { attributes: { address: B } } }),
        fetchedAt: "2026-02-03T00:00:00.000Z",
        endpoint: "/info",
      },
      A,
    );
    expect(r.mint).toBe(A);
    expect(r.source).toEqual({ endpoint: "/info", fetchedAt: "2026-02-03T00:00:00.000Z" });
  });
});

// ---------------------------------------------------------------------------------------------
// parseTokenLiquidity
// ---------------------------------------------------------------------------------------------
const poolsOf = (reserves: unknown[], total: unknown = "1") =>
  parseTokenLiquidity(
    fetchedFrom({
      data: { attributes: { total_reserve_in_usd: total } },
      included: reserves.map((reserve_in_usd) => ({
        type: "pool",
        attributes: { reserve_in_usd },
      })),
    }),
    A,
  );

describe("parseTokenLiquidity (untrusted input)", () => {
  it("compares reserves exactly beyond float precision", () => {
    expect(
      poolsOf(["9007199254740992", "9007199254740993", "9007199254740991"]).topPoolReserveUsd,
    ).toBe("9007199254740993");
    expect(poolsOf(["9.5", "10.25", "100", "2"]).topPoolReserveUsd).toBe("100");
  });

  it("skips invalid or negative pool reserves instead of using them", () => {
    const r = poolsOf(["NaN", "-5", null, "abc", "3.5"]);
    expect(r.topPoolReserveUsd).toBe("3.5");
    expect(poolsOf(["NaN", "-5", null]).topPoolReserveUsd).toBeNull();
  });

  it.each([["NaN"], ["-1"], [null], ["abc"], [{}]])("total_reserve_in_usd %j is null", (total) => {
    expect(poolsOf(["1"], total).totalReserveUsd).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------------------------
const ok = (body = "{}") => new Response(body);
const seq = (...responses: Response[]) =>
  vi.fn<typeof fetch>(async () => responses.shift() ?? new Response("{}", { status: 500 }));

describe("client: API key handling (invariant 7)", () => {
  it("encodes query values so they cannot add parameters or change the path", async () => {
    const fetchImpl = seq(ok());
    await createCoinGeckoClient({ apiKey: KEY, fetchImpl }).get("/p", { q: "a&b=c#d" });
    const url = new URL(String(fetchImpl.mock.calls[0]?.[0]));
    expect(url.pathname.endsWith("/p")).toBe(true);
    expect([...url.searchParams.keys()]).toEqual(["q"]);
    expect(url.searchParams.get("q")).toBe("a&b=c#d");
    expect(url.hash).toBe("");
  });

  it.each([401, 500])(
    "a %i error does not contain the key, even if the server echoes it",
    async (status) => {
      const client = createCoinGeckoClient({
        apiKey: KEY,
        fetchImpl: seq(new Response(`invalid key ${KEY}`, { status })),
      });
      const error = await client.get("/x").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).toContain(String(status));
      expect(String((error as Error).stack)).not.toContain(KEY);
      expect(String(error)).not.toContain(KEY);
    },
  );

  it("does not put the key in the error when the final 429 is returned", async () => {
    const client = createCoinGeckoClient({
      apiKey: KEY,
      maxRetries: 1,
      wait: async () => {},
      fetchImpl: seq(new Response(KEY, { status: 429 }), new Response(KEY, { status: 429 })),
    });
    const error = await client.get("/x").catch((e: unknown) => e);
    expect(String(error)).toMatch(/429/);
    expect(String(error)).not.toContain(KEY);
  });

  it("does not log the key (console.*) during success, retries or failures", async () => {
    const client = createCoinGeckoClient({
      apiKey: KEY,
      wait: async () => {},
      fetchImpl: seq(new Response("", { status: 429 }), ok(), new Response("e", { status: 500 })),
    });
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    await client.get("/x");
    await client.get("/y").catch(() => {});
    expect(JSON.stringify(spies.map((s) => s.mock.calls))).not.toContain(KEY);
  });

  it("rejects a blank or whitespace-only key", () => {
    // Spec: "refuses to start without a key". A whitespace key is effectively no key.
    expect(() => createCoinGeckoClient({ apiKey: "   " })).toThrow(/COINGECKO_API_KEY/);
  });
});

describe("client: fetchedAt, parse and failures", () => {
  it("records fetchedAt as the ISO time of the response, per request", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T10:00:00.000Z"));
    const client = createCoinGeckoClient({ apiKey: KEY, fetchImpl: seq(ok(), ok()) });
    const first = await client.get("/a");
    vi.setSystemTime(new Date("2026-12-12T10:05:00.000Z"));
    const second = await client.get("/b");
    expect(first.fetchedAt).toBe("2026-12-12T10:00:00.000Z");
    expect(second.fetchedAt).toBe("2026-12-12T10:05:00.000Z");
  });

  it("does not retry a 4xx other than 429", async () => {
    const fetchImpl = seq(new Response("", { status: 400 }), ok());
    await expect(createCoinGeckoClient({ apiKey: KEY, fetchImpl }).get("/x")).rejects.toThrow(
      /400/,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("client: 429 backoff is bounded", () => {
  it.each([["86400"], ["-5"], ["NaN"], ["1e999"], [""]])(
    "retry-after %j never produces a negative, NaN or infinite wait",
    async (header) => {
      const wait = vi.fn(async () => {});
      const client = createCoinGeckoClient({
        apiKey: KEY,
        wait,
        fetchImpl: seq(new Response("", { status: 429, headers: { "retry-after": header } }), ok()),
      });
      await client.get("/x").catch(() => {});
      for (const [ms] of wait.mock.calls as unknown as number[][]) {
        expect(Number.isFinite(ms)).toBe(true);
        expect(ms).toBeGreaterThanOrEqual(0);
        expect(ms).toBeLessThanOrEqual(120_000);
      }
    },
  );
});

describe("client: per-run cache (invariant 9)", () => {
  it("does not leak across clients (a new run fetches again)", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => ok('{"n":1}'));
    const first = await createCoinGeckoClient({ apiKey: KEY, fetchImpl }).get("/x");
    const second = await createCoinGeckoClient({ apiKey: KEY, fetchImpl }).get("/x");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(first).not.toBe(second);
  });

  it("a query value that merely looks like another request does not collide", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => ok());
    const client = createCoinGeckoClient({ apiKey: KEY, fetchImpl });
    await client.get("/x", { a: "1&b=2" });
    await client.get("/x", { a: "1", b: "2" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------------------------
// fetchMarket
// ---------------------------------------------------------------------------------------------
type Call = { path: string; query?: Record<string, string> };
function recordingClient(inner: CoinGeckoClient = fixtureClient) {
  const calls: Call[] = [];
  const client: CoinGeckoClient = {
    async get(path, query) {
      calls.push({ path, query });
      return inner.get(path, query);
    },
  };
  return { client, calls };
}

const addressesInPricePath = (c: Call) => {
  const m = /\/token_price\/([^?]*)/.exec(c.path);
  return m?.[1] ? decodeURIComponent(m[1]).split(",") : [];
};

describe("fetchMarket (untrusted data, invariant 5)", () => {
  it("requests a duplicated mint once", async () => {
    const { client, calls } = recordingClient();
    await fetchMarket(client, [MINTS.USDC, MINTS.USDC]);
    expect(calls.filter((c) => c.path.endsWith("/info"))).toHaveLength(1);
    const price = calls.find((c) => c.path.includes("/token_price/")) as Call;
    expect(addressesInPricePath(price)).toEqual([MINTS.USDC]);
  });

  it("survives a malformed price body: a problem, not a throw and not a price", async () => {
    const client: CoinGeckoClient = {
      async get(path, query) {
        if (path.includes("/token_price/")) return fetchedFrom({ data: null });
        return fixtureClient.get(path, query);
      },
    };
    const market = await fetchMarket(client, [MINTS.USDC]);
    expect(market.prices?.prices.size ?? 0).toBe(0);
    expect(market.problems.length).toBeGreaterThan(0);
  });

  it("one failing risk call does not drop the other tokens, and names the failing mint", async () => {
    const client: CoinGeckoClient = {
      async get(path, query) {
        if (path.includes(MINTS.JUP) && path.endsWith("/info")) throw new Error("CoinGecko 500");
        return fixtureClient.get(path, query);
      },
    };
    const market = await fetchMarket(client, [MINTS.USDC, MINTS.JUP]);
    expect(market.risk.has(MINTS.USDC)).toBe(true);
    expect(market.risk.has(MINTS.JUP)).toBe(false);
    expect(market.problems.some((p) => p.includes(MINTS.JUP) && p.includes("500"))).toBe(true);
    expect(market.liquidity.has(MINTS.JUP)).toBe(true);
  });

  it("keeps the fetchedAt of each call on its own source", async () => {
    const stamp = (path: string) =>
      path.includes("/token_price/")
        ? "2026-12-12T00:00:01.000Z"
        : path.endsWith("/info")
          ? "2026-12-12T00:00:02.000Z"
          : "2026-12-12T00:00:03.000Z";
    const client: CoinGeckoClient = {
      async get(path, query) {
        const f = await fixtureClient.get(path, query);
        return { ...f, fetchedAt: stamp(path) };
      },
    };
    const market = await fetchMarket(client, [MINTS.USDC]);
    expect(market.prices?.source.fetchedAt).toBe("2026-12-12T00:00:01.000Z");
    expect(market.risk.get(MINTS.USDC)?.source.fetchedAt).toBe("2026-12-12T00:00:02.000Z");
    expect(market.liquidity.get(MINTS.USDC)?.source.fetchedAt).toBe("2026-12-12T00:00:03.000Z");
  });

  it("does not let a mint with path characters escape its path segment", async () => {
    // Mints come from config, but a hostile value must not reach another endpoint.
    const evil = "abc/../../simple/price?ids=x#";
    const { client, calls } = recordingClient({
      async get() {
        throw new Error("CoinGecko 404");
      },
    });
    await fetchMarket(client, [evil]);
    for (const c of calls) {
      expect(c.path).not.toContain("/../");
      expect(c.path).not.toContain("#");
    }
  });
});

// ---------------------------------------------------------------------------------------------
// buildSnapshot / totalMicroUsd
// ---------------------------------------------------------------------------------------------
const holding = (priceMint: string, amount: bigint, decimals: number, vaultIndex = 0): Holding => ({
  vaultIndex,
  symbol: "t",
  mint: "m",
  priceMint,
  decimals,
  amount,
});

const marketWith = (
  prices: Record<string, string> | null,
  problems: string[] = [],
): MarketData => ({
  prices: prices
    ? {
        prices: new Map(Object.entries(prices)),
        missing: [],
        source: { endpoint: "/p", fetchedAt: FETCHED_AT },
      }
    : null,
  risk: new Map(),
  liquidity: new Map(),
  problems,
});

/** Independent exact oracle: floor(amount * price / 10^decimals * 10^6), price truncated at 40 digits. */
function oracle(price: string, amount: bigint, decimals: number): bigint {
  const [whole = "0", frac = ""] = price.split(".");
  const f = frac.slice(0, 40);
  const num = BigInt(whole + f) * amount * 10n ** 6n;
  return num / (10n ** BigInt(f.length) * 10n ** BigInt(decimals));
}

describe("buildSnapshot: exact values (invariant 8)", () => {
  const cases: [string, bigint, number][] = [
    ["1.0002071138775376393390205058889424687396272", 1_000_000n, 6],
    ["0.190545930974919439559446648997365527845254614685978170240517664", 123_456_789_012n, 9],
    ["56.969901772741974745418041137", 18_446_744_073_709_551_615n, 9],
    ["1.0", 18_446_744_073_709_551_615n, 0],
    ["0.0000009", 1n, 0],
  ];
  it.each(cases)(
    "price %s x %s (decimals %i) matches the exact oracle",
    (price, amount, decimals) => {
      const snap = buildSnapshot(
        [holding(A, amount, decimals)],
        marketWith({ [A]: price }),
        FETCHED_AT,
      );
      expect(snap.holdings[0]?.valueMicroUsd).toBe(oracle(price, amount, decimals));
      expect(snap.holdings[0]?.priceUsd).toBe(price);
    },
  );

  it("values SOL by its price mint, not by the literal 'native' mint", () => {
    const sol: Holding = {
      ...holding(SOL.priceMint, 1_000_000_000n, 9),
      mint: "native",
      symbol: "SOL",
    };
    const snap = buildSnapshot([sol], marketWith({ [SOL.priceMint]: "50.5" }), FETCHED_AT);
    expect(snap.holdings[0]?.valueMicroUsd).toBe(50_500_000n);
  });
});

it.each([["0"], ["-1"], ["NaN"], [""], ["abc"], ["1e3"], ["0x1"]])(
  "a bad price %j that slipped into the market data is still not valued as $0 or guessed",
  (price) => {
    let snap;
    try {
      snap = buildSnapshot([holding(A, 1_000_000n, 6)], marketWith({ [A]: price }), FETCHED_AT);
    } catch {
      return; // refusing loudly is acceptable
    }
    const v = snap.holdings[0]?.valueMicroUsd;
    expect(v === null || (v as bigint) > 0n).toBe(true);
    expect(v).not.toBe(0n);
  },
);

describe("totalMicroUsd: exact bigint", () => {
  const v = (value: bigint | null, amount = 1n): ValuedHolding => ({
    ...holding(A, amount, 0),
    priceUsd: value === null ? null : "1",
    valueMicroUsd: value,
  });

  it("sums beyond 2^53 without losing the last digit", () => {
    expect(
      totalMicroUsd([v(9_007_199_254_740_993n), v(1n), v(18_446_744_073_709_551_615n)]),
    ).toEqual({
      total: 18_455_751_272_964_292_609n,
      complete: true,
    });
  });
});

// ---------------------------------------------------------------------------------------------
// readVaultHoldings: balances from an untrusted RPC (SOL is always read; `tokens` are SPL only)
// ---------------------------------------------------------------------------------------------
const multisigPda = Keypair.generate().publicKey;
const vaultOf = (index: number) => multisig.getVaultPda({ multisigPda, index })[0];
const mintKey = Keypair.generate().publicKey;
const otherMint = Keypair.generate().publicKey;
const stranger = Keypair.generate().publicKey;

type TokenAcct = { mint: PublicKey; owner: PublicKey; amount: unknown; lying?: boolean };
type FakeRpc = {
  lamports?: Record<string, number>;
  mints?: Record<string, number>; // base58 -> decimals; absent = no such account
  tokenAccounts?: Record<string, TokenAcct[]>; // owner base58 -> accounts the RPC returns
};

function mintData(decimals: number): Buffer {
  const data = Buffer.alloc(MintLayout.span);
  MintLayout.encode(
    {
      mintAuthorityOption: 0,
      mintAuthority: PublicKey.default,
      supply: 1n,
      decimals,
      isInitialized: true,
      freezeAuthorityOption: 0,
      freezeAuthority: PublicKey.default,
    },
    data,
  );
  return data;
}

function fakeConnection(rpc: FakeRpc) {
  const handler: ProxyHandler<object> = {
    get(_t, method: string) {
      return async (...args: unknown[]) => {
        const key = (args[0] as PublicKey | undefined)?.toBase58?.() ?? "";
        const ctx = { context: { slot: 1 } };
        switch (method) {
          case "getBalance":
            return rpc.lamports?.[key] ?? 0;
          case "getAccountInfo": {
            const decimals = rpc.mints?.[key];
            if (decimals === undefined) return null;
            return {
              data: mintData(decimals),
              lamports: 1,
              owner: TOKEN_PROGRAM_ID,
              executable: false,
            };
          }
          case "getParsedTokenAccountsByOwner": {
            const filter = args[1] as { mint?: PublicKey } | undefined;
            const accounts = (rpc.tokenAccounts?.[key] ?? []).filter(
              (a) => !filter?.mint || a.mint.equals(filter.mint) || a.lying === true,
            );
            return {
              ...ctx,
              value: accounts.map((a) => ({
                pubkey: Keypair.generate().publicKey,
                account: {
                  data: {
                    parsed: {
                      info: {
                        mint: a.mint.toBase58(),
                        owner: a.owner.toBase58(),
                        tokenAmount: { amount: a.amount, decimals: 6 },
                      },
                    },
                  },
                },
              })),
            };
          }
          default:
            throw new Error(`fake connection: unsupported method ${method}`);
        }
      };
    },
  };
  return new Proxy({}, handler) as unknown as Connection;
}

const token = (symbol: string, mint: PublicKey) => ({
  symbol,
  mint: mint.toBase58(),
  priceMint: A,
});
const owned = (
  mint: PublicKey,
  vault: number,
  amount: unknown,
  extra: Partial<TokenAcct> = {},
): TokenAcct => ({
  mint,
  owner: vaultOf(vault),
  amount,
  ...extra,
});

describe("readVaultHoldings (RPC is untrusted)", () => {
  it("reads native SOL on its own: 9 decimals, mint 'native', wrapped-SOL price mint", async () => {
    const connection = fakeConnection({ lamports: { [vaultOf(0).toBase58()]: 1_234_567_891 } });
    const holdings = await readVaultHoldings(connection, multisigPda, [0], []);
    expect(holdings).toEqual([
      expect.objectContaining({
        vaultIndex: 0,
        symbol: "SOL",
        mint: "native",
        priceMint: SOL.priceMint,
        decimals: 9,
        amount: 1_234_567_891n,
      }),
    ]);
  });

  it("uses the decimals of the mint account, and derives each vault from multisig + index", async () => {
    const connection = fakeConnection({
      lamports: { [vaultOf(0).toBase58()]: 1, [vaultOf(1).toBase58()]: 2 },
      mints: { [mintKey.toBase58()]: 9 },
      tokenAccounts: {
        [vaultOf(0).toBase58()]: [owned(mintKey, 0, "10")],
        [vaultOf(1).toBase58()]: [owned(mintKey, 1, "20")],
      },
    });
    const hs = await readVaultHoldings(connection, multisigPda, [0, 1], [token("T", mintKey)]);
    const pick = (v: number, sym: string) => hs.find((h) => h.vaultIndex === v && h.symbol === sym);
    expect(hs).toHaveLength(4);
    expect([pick(0, "SOL")?.amount, pick(1, "SOL")?.amount]).toEqual([1n, 2n]);
    expect([pick(0, "T")?.amount, pick(1, "T")?.amount]).toEqual([10n, 20n]);
    expect(pick(0, "T")?.decimals).toBe(9);
  });

  it.each([
    ["another mint", (): TokenAcct => owned(otherMint, 0, "1000", { lying: true })],
    ["another owner", (): TokenAcct => ({ mint: mintKey, owner: stranger, amount: "1000" })],
  ])("excludes a token account of %s even if the RPC returns it", async (_name, bad) => {
    const connection = fakeConnection({
      mints: { [mintKey.toBase58()]: 6 },
      tokenAccounts: { [vaultOf(0).toBase58()]: [owned(mintKey, 0, "10"), bad()] },
    });
    const hs = await readVaultHoldings(connection, multisigPda, [0], [token("T", mintKey)]);
    expect(hs.find((h) => h.symbol === "T")?.amount).toBe(10n);
  });

  it("fails (a problem, not a guess) when the mint account does not exist", async () => {
    const connection = fakeConnection({ mints: {} });
    await expect(
      readVaultHoldings(connection, multisigPda, [0], [token("T", mintKey)]),
    ).rejects.toThrow();
  });
});
