import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Connection, Keypair } from "@solana/web3.js";

const DEFAULT_RPC_URL = "https://api.devnet.solana.com";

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
  const raw = readFileSync(keypairPath(name), "utf8");
  try {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw) as number[]));
  } catch {
    // Never echo the parse error: it can quote the file, i.e. the secret key.
    throw new Error(`keypair file for ${name} is not a valid secret key array`);
  }
}

export function connect(): Connection {
  return new Connection(process.env.SOLANA_RPC_URL || DEFAULT_RPC_URL, "confirmed");
}

export function explorerUrl(kind: "address" | "tx", value: string): string {
  // Addresses and signatures are base58: anything else (".", "/", "?") could change the link.
  if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) throw new Error(`not a base58 ${kind}`);
  return `https://explorer.solana.com/${kind}/${value}?cluster=devnet`;
}
