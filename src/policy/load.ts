/**
 * Reads and validates the members' policy file. Hand-written checks (no schema package): every key
 * is required, unknown keys are rejected so a typo can't silently disable a rule, and each error
 * names the field.
 */
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { parseDecimal } from "../money/index.ts";
import { SOL } from "../treasury/balances.ts";
import type { Policy } from "./types.ts";

type Obj = Record<string, unknown>;

const KEYS: (keyof Policy)[] = [
  "vaults",
  "stablecoins",
  "monthlyBurnUsd",
  "operatingRunwayMonths",
  "operatingVolatileMaxBps",
  "maxTokenShareBps",
  "minGtScore",
  "maxPoolShareBps",
  "blockFreezeAuthority",
  "trustedIssuers",
  "ownTokens",
  "maxDataAgeSeconds",
  "minTimeLockSeconds",
];
const MAX_VAULT_INDEX = 255;
const MAX_BPS = 10_000;

export function loadPolicy(path: string): Policy {
  return parsePolicy(JSON.parse(readFileSync(path, "utf8")));
}

export function parsePolicy(input: unknown): Policy {
  const raw = object(input, "policy");
  if (Object.hasOwn(raw, "minPoolLiquidityUsd"))
    fail(
      "policy.minPoolLiquidityUsd",
      "was replaced by maxPoolShareBps (share of the best pool, bps)",
    );
  checkKeys(raw, KEYS, "policy");
  const vaults = object(raw.vaults, "policy.vaults");
  checkKeys(vaults, ["operating", "reserve"], "policy.vaults");
  const operating = integer(vaults.operating, "policy.vaults.operating", 0, MAX_VAULT_INDEX);
  const reserve = integer(vaults.reserve, "policy.vaults.reserve", 0, MAX_VAULT_INDEX);
  if (operating === reserve) fail("policy.vaults", "operating and reserve must differ");
  return {
    vaults: { operating, reserve },
    stablecoins: stablecoins(raw.stablecoins),
    monthlyBurnUsd: decimal(raw.monthlyBurnUsd, "policy.monthlyBurnUsd"),
    operatingRunwayMonths: integer(raw.operatingRunwayMonths, "policy.operatingRunwayMonths", 1),
    operatingVolatileMaxBps: bps(raw.operatingVolatileMaxBps, "policy.operatingVolatileMaxBps"),
    maxTokenShareBps: bps(raw.maxTokenShareBps, "policy.maxTokenShareBps"),
    minGtScore: decimal(raw.minGtScore, "policy.minGtScore"),
    maxPoolShareBps: positiveBps(raw.maxPoolShareBps, "policy.maxPoolShareBps"),
    blockFreezeAuthority: boolean(raw.blockFreezeAuthority, "policy.blockFreezeAuthority"),
    trustedIssuers: mints(raw.trustedIssuers, "policy.trustedIssuers"),
    ownTokens: ownTokens(raw.ownTokens),
    maxDataAgeSeconds: integer(raw.maxDataAgeSeconds, "policy.maxDataAgeSeconds", 1),
    minTimeLockSeconds: integer(raw.minTimeLockSeconds, "policy.minTimeLockSeconds", 0),
  };
}

/** Unique mainnet mint addresses. */
function mints(value: unknown, path: string): string[] {
  const list = strings(value, path);
  list.forEach((mint, i) => {
    if (!isAddress(mint)) fail(`${path}[${i}]`, "not a mint address");
    if (list.indexOf(mint) !== i) fail(`${path}[${i}]`, `duplicate "${mint}"`);
  });
  return list;
}

/** Wrapped SOL is never a DAO's own token: listing it would silence SOL's alerts. */
function ownTokens(value: unknown): string[] {
  const list = mints(value, "policy.ownTokens");
  list.forEach((mint, i) => {
    if (mint === SOL.priceMint) fail(`policy.ownTokens[${i}]`, "SOL is not a DAO's own token");
  });
  return list;
}

/** Exact check: base58 that decodes to 32 bytes. */
function isAddress(text: string): boolean {
  try {
    return new PublicKey(text).toBase58() === text;
  } catch {
    return false;
  }
}

function fail(path: string, message: string): never {
  throw new Error(`${path}: ${message}`);
}

function object(value: unknown, path: string): Obj {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    fail(path, "must be an object");
  return value as Obj;
}

function checkKeys(raw: Obj, keys: readonly string[], path: string): void {
  for (const key of keys) if (!Object.hasOwn(raw, key)) fail(`${path}.${key}`, "is required");
  for (const key of Object.keys(raw))
    if (!keys.includes(key)) fail(`${path}.${key}`, "is not a known setting");
}

function integer(value: unknown, path: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    fail(path, `must be an integer from ${min} to ${max}`);
  return value;
}

function bps(value: unknown, path: string): bigint {
  return BigInt(integer(value, path, 0, MAX_BPS));
}

/** 1..10000: a zero cap would flag every holding. */
function positiveBps(value: unknown, path: string): bigint {
  return BigInt(integer(value, path, 1, MAX_BPS));
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") fail(path, "must be true or false");
  return value;
}

/** A non-negative decimal string, e.g. "20000" or "0.5" (strings keep exact precision). */
function decimal(value: unknown, path: string): string {
  if (typeof value !== "string") fail(path, 'must be a decimal string, e.g. "20000"');
  try {
    parseDecimal(value);
  } catch {
    fail(path, 'must be a decimal string, e.g. "20000"');
  }
  return value;
}

function strings(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) fail(path, "must be a list");
  return value.map((item, i) =>
    typeof item === "string" ? item : fail(`${path}[${i}]`, "must be a string"),
  );
}

/** At least one; SOL pays fees and is never a stablecoin. */
function stablecoins(value: unknown): string[] {
  const list = strings(value, "policy.stablecoins");
  if (list.length === 0) fail("policy.stablecoins", "must list at least one stablecoin");
  list.forEach((symbol, i) => {
    const path = `policy.stablecoins[${i}]`;
    if (symbol.trim() === "") fail(path, "must not be empty");
    if (symbol === "SOL") fail(path, "SOL is not a stablecoin");
    if (list.indexOf(symbol) !== i) fail(path, `duplicate "${symbol}"`);
  });
  return list;
}
