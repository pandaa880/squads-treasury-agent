import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Connection, Keypair } from "@solana/web3.js";

const DEFAULT_RPC_URL = "https://api.devnet.solana.com";

export type KeyName = "creator" | "member-1" | "member-2" | "member-3" | "proposer";

export function keypairDir(): string {
  return process.env.KEYPAIR_DIR ?? join(homedir(), ".config", "treasury-agent");
}

/** Loads a Solana CLI keypair file. Never logs key material. */
export function loadKeypair(name: KeyName): Keypair {
  const raw = readFileSync(join(keypairDir(), `${name}.json`), "utf8");
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw) as number[]));
}

export function connect(): Connection {
  return new Connection(process.env.SOLANA_RPC_URL || DEFAULT_RPC_URL, "confirmed");
}

export function explorerUrl(kind: "address" | "tx", value: string): string {
  return `https://explorer.solana.com/${kind}/${value}?cluster=devnet`;
}
