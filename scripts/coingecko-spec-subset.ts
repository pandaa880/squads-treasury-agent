// Downloads CoinGecko's official Pro OpenAPI spec and keeps only the endpoints we call, with every
// $ref resolved, so tests can check our parsers against the published schema.
// Usage: node scripts/coingecko-spec-subset.ts
import { writeFileSync } from "node:fs";

const SPEC_URL = "https://docs.coingecko.com/openapi-specs/pro-api.json";
const PATHS = [
  "/onchain/simple/networks/{network}/token_price/{addresses}",
  "/onchain/networks/{network}/tokens/{address}/info",
  "/onchain/networks/{network}/tokens/{address}",
];
const OUT = "docs/coingecko/openapi-subset.json";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const spec = (await (await fetch(SPEC_URL)).json()) as { [key: string]: Json };

function resolve(node: Json, seen: string[] = []): Json {
  if (Array.isArray(node)) return node.map((n) => resolve(n, seen));
  if (node === null || typeof node !== "object") return node;
  const ref = node.$ref;
  if (typeof ref === "string") {
    if (seen.includes(ref)) return { $ref: ref };
    const target = ref
      .replace(/^#\//, "")
      .split("/")
      .reduce<Json>((acc, key) => (acc as { [k: string]: Json })[key] ?? null, spec);
    return resolve(target, [...seen, ref]);
  }
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, resolve(v, seen)]));
}

const paths = spec.paths as { [key: string]: Json };
const subset = {
  source: SPEC_URL,
  retrieved: new Date().toISOString().slice(0, 10),
  openapi: spec.openapi,
  info: spec.info,
  paths: Object.fromEntries(
    PATHS.map((p) => [p, { get: resolve((paths[p] as { get: Json }).get) }]),
  ),
};
writeFileSync(OUT, `${JSON.stringify(subset, null, 2)}\n`);
console.log(`wrote ${OUT}`);
