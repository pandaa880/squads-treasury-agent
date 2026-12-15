import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Connection, Keypair } from "@solana/web3.js";

const DEFAULT_RPC_URL = "https://api.devnet.solana.com";

/** The Squads app's transactions list (devnet backup app); override with SQUADS_APP_URL. */
export function squadsAppUrl(): string {
  return process.env.SQUADS_APP_URL || "https://backup.app.squads.so/#/transactions/";
}

export type KeyName = "creator" | "member-1" | "member-2" | "member-3" | "proposer";

/** Expands a leading `~` (Node's --env-file does not). */
export function expandHome(path: string): string {
  return path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
}

/** Empty env values (e.g. a copied `.env.example`) fall back to the default. */
export function keypairDir(): string {
  return expandHome(process.env.KEYPAIR_DIR || join(homedir(), ".config", "treasury-agent"));
}

export function keypairPath(name: KeyName): string {
  const proposerPath = process.env.PROPOSER_KEYPAIR_PATH;
  if (name === "proposer" && proposerPath) return expandHome(proposerPath);
  return join(keypairDir(), `${name}.json`);
}

/** Loads a Solana CLI keypair file. Never logs key material. */
export function loadKeypair(name: KeyName): Keypair {
  return keypairFromJson(readFileSync(keypairPath(name), "utf8"), `keypair file ${name}.json`);
}

/**
 * A Solana CLI keypair (JSON array of 64 bytes). Every element must be an integer 0..255:
 * `Uint8Array.from` would otherwise coerce strings, nulls, floats or 256+ silently. The error names
 * `what`, never the content.
 */
export function keypairFromJson(text: string, what: string): Keypair {
  let bytes: unknown;
  try {
    bytes = JSON.parse(text);
  } catch {
    bytes = null;
  }
  const valid =
    Array.isArray(bytes) &&
    bytes.length === 64 &&
    bytes.every((b) => Number.isInteger(b) && (b as number) >= 0 && (b as number) <= 255);
  if (!valid) throw new Error(`${what} must be a JSON array of 64 bytes (a Solana keypair file)`);
  return Keypair.fromSecretKey(Uint8Array.from(bytes as number[]));
}

/**
 * The agent's proposer key: `PROPOSER_KEYPAIR_JSON` (CI secret, the keypair file's JSON array) is
 * parsed in memory, never written to disk; otherwise the keypair file. Never logs key material:
 * a parse error names the variable, not its content.
 */
export function loadProposerKeypair(env: NodeJS.ProcessEnv = process.env): Keypair {
  const inline = (env.PROPOSER_KEYPAIR_JSON ?? "").trim();
  if (!inline) return loadKeypair("proposer");
  return keypairFromJson(inline, "PROPOSER_KEYPAIR_JSON");
}

export function connect(): Connection {
  return new Connection(process.env.SOLANA_RPC_URL || DEFAULT_RPC_URL, "confirmed");
}

export function explorerUrl(kind: "address" | "tx", value: string): string {
  // Addresses and signatures are base58: anything else (".", "/", "?") could change the link.
  if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) throw new Error(`not a base58 ${kind}`);
  return `https://explorer.solana.com/${kind}/${value}?cluster=devnet`;
}

export type LlmSettings = { baseUrl: string; apiKey: string; model: string };

/** LLM_BASE_URL, LLM_API_KEY, LLM_MODEL (OpenAI-compatible). Throws naming what is missing, never the key. */
/** Names of the LLM_* variables that are unset or blank. */
export function missingLlmSettings(env: NodeJS.ProcessEnv = process.env): string[] {
  return ["LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL"].filter((name) => !(env[name] ?? "").trim());
}

export function llmSettings(env: NodeJS.ProcessEnv = process.env): LlmSettings {
  const settings = {
    baseUrl: (env.LLM_BASE_URL ?? "").trim(),
    apiKey: (env.LLM_API_KEY ?? "").trim(),
    model: (env.LLM_MODEL ?? "").trim(),
  };
  const missing = Object.entries({
    LLM_BASE_URL: settings.baseUrl,
    LLM_API_KEY: settings.apiKey,
    LLM_MODEL: settings.model,
  }).flatMap(([name, value]) => (value ? [] : [name]));
  if (missing.length > 0) throw new Error(`${missing.join(", ")} not set`);
  return settings;
}
