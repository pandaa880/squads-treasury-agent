import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseTokenInfo, parseTokenLiquidity, parseTokenPrices } from "../src/coingecko/parse.ts";
import { fetchedFrom, fixture, MINTS, UNKNOWN_MINT } from "./helpers/coingecko.ts";

describe("parseTokenPrices (captured response)", () => {
  const all = [MINTS.USDC, MINTS.JUP, MINTS.BONK, MINTS.SOL, UNKNOWN_MINT];
  const result = parseTokenPrices(fixture("token-price"), all);

  it("returns an exact price per known mint and reports the unknown one missing", () => {
    expect([...result.prices.keys()].toSorted()).toEqual(
      [MINTS.USDC, MINTS.JUP, MINTS.BONK, MINTS.SOL].toSorted(),
    );
    expect(result.prices.get(MINTS.JUP)?.length).toBeGreaterThan(60); // full precision kept
    expect(result.missing).toEqual([UNKNOWN_MINT]);
  });

  // Invariant 5: a zero, negative or malformed price is missing data, never a $0 valuation.
  it.each([["0"], ["-1"], ["abc"], [""], [null], [{}]])("treats price %j as missing", (price) => {
    const body = { data: { attributes: { token_prices: { [MINTS.JUP]: price } } } };
    expect(parseTokenPrices(fetchedFrom(body), [MINTS.JUP]).missing).toEqual([MINTS.JUP]);
  });

  it("rejects a body without data.attributes", () => {
    expect(() => parseTokenPrices(fetchedFrom({ error: "x" }), [MINTS.JUP])).toThrow(/attributes/);
  });
});

describe("parseTokenInfo (captured responses)", () => {
  it("reads authorities as yes/no: USDC has both, JUP has neither", () => {
    const usdc = parseTokenInfo(fixture("token-info-USDC"), MINTS.USDC);
    const jup = parseTokenInfo(fixture("token-info-JUP"), MINTS.JUP);
    expect([usdc.mintAuthority, usdc.freezeAuthority]).toEqual(["yes", "yes"]);
    expect([jup.mintAuthority, jup.freezeAuthority]).toEqual(["no", "no"]);
    expect(Number(jup.gtScore)).toBeGreaterThan(0);
  });

  it("maps null or unexpected authority values to unknown", () => {
    const body = {
      data: { attributes: { mint_authority: null, freeze_authority: "maybe", gt_score: "x" } },
    };
    const risk = parseTokenInfo(fetchedFrom(body), MINTS.JUP);
    expect([risk.mintAuthority, risk.freezeAuthority, risk.gtScore]).toEqual([
      "unknown",
      "unknown",
      null,
    ]);
  });
});

describe("parseTokenLiquidity (captured responses)", () => {
  it("takes the largest top-pool reserve, compared exactly", () => {
    const bonk = parseTokenLiquidity(fixture("token-top-pools-BONK"), MINTS.BONK);
    const body = JSON.parse(
      readFileSync("test/fixtures/coingecko/token-top-pools-BONK.json", "utf8"),
    ) as {
      included: { attributes: { reserve_in_usd: string } }[];
    };
    const max = Math.max(...body.included.map((p) => Number(p.attributes.reserve_in_usd)));
    expect(Number(bonk.topPoolReserveUsd)).toBe(max);
    expect(bonk.totalReserveUsd?.length).toBeGreaterThan(128); // long real value still parses
  });

  it("returns null reserve when no pools are included", () => {
    const body = { data: { attributes: {} } };
    expect(parseTokenLiquidity(fetchedFrom(body), MINTS.JUP).topPoolReserveUsd).toBeNull();
  });
});

describe("OpenAPI spec agrees with what the parsers read", () => {
  // Drift guard: rerun `pnpm coingecko:spec`; if CoinGecko changes a field we read, this fails.
  type Schema = {
    type?: string;
    nullable?: boolean;
    properties?: Record<string, Schema>;
    items?: Schema;
    additionalProperties?: Schema;
  };
  const spec = JSON.parse(readFileSync("docs/coingecko/openapi-subset.json", "utf8")) as {
    paths: Record<
      string,
      { get: { responses: { 200: { content: { "application/json": { schema: Schema } } } } } }
    >;
  };
  const schema = (path: string) =>
    spec.paths[path]?.get.responses[200].content["application/json"].schema;
  const at = (s: Schema | undefined, ...keys: string[]) =>
    keys.reduce((n, k) => (k === "[]" ? n?.items : n?.properties?.[k]), s);

  it("token_price: prices are strings keyed by address", () => {
    const attrs = at(
      schema("/onchain/simple/networks/{network}/token_price/{addresses}"),
      "data",
      "attributes",
    );
    expect(at(attrs, "token_prices")?.additionalProperties?.type).toBe("string");
  });

  it("token info: gt_score number, authorities nullable strings, holders.count integer", () => {
    const attrs = at(
      schema("/onchain/networks/{network}/tokens/{address}/info"),
      "data",
      "attributes",
    );
    expect(at(attrs, "gt_score")?.type).toBe("number");
    expect(at(attrs, "mint_authority")).toMatchObject({ type: "string", nullable: true });
    expect(at(attrs, "freeze_authority")).toMatchObject({ type: "string", nullable: true });
    expect(at(attrs, "holders", "count")?.type).toBe("integer");
  });

  it("token data: reserves are strings", () => {
    const s = schema("/onchain/networks/{network}/tokens/{address}");
    expect(at(s, "data", "attributes", "total_reserve_in_usd")?.type).toBe("string");
    expect(at(s, "included", "[]", "attributes", "reserve_in_usd")?.type).toBe("string");
  });
});
