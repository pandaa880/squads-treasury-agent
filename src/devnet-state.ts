import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Public addresses created by scripts/setup-devnet.ts. No secrets. */
export type TestMint = {
  symbol: "tUSDC" | "tJUP" | "tBONK";
  mint: string;
  decimals: number;
  standsFor: string;
};

/** The spending limit added by scripts/add-spending-limit.ts (public addresses only). */
export type SpendingLimitRef = {
  /** Saved before anything is sent, so a rerun reuses it and can never create a second limit. */
  createKey: string;
  address: string;
  symbol: string;
  vaultIndex: number;
  destinationVaultIndex: number;
  /** Cap per day in base units (decimal string). */
  cap: string;
  /** Config proposal index (decimal string), saved before the proposal is sent. */
  transactionIndex?: string;
};

export type DevnetState = {
  multisigPda?: string;
  /** Genesis hash of the cluster the state belongs to (devnet). */
  genesisHash?: string;
  spendingLimit?: SpendingLimitRef;
  /** The members' SetTimeLock config proposal (index saved before it is sent, so reruns resume it). */
  timeLock?: { seconds: number; transactionIndex?: string };
  mints: TestMint[];
  /** Test symbols already minted into the reserve vault (one-time, so reruns don't mint again). */
  reserveFunded?: string[];
};

const STATE_PATH = ".devnet/state.json";

/**
 * `DEVNET_STATE_JSON` (CI: the same public addresses as a secret, since `.devnet/` is git-ignored)
 * wins over `.devnet/state.json`.
 */
export function readState(env: NodeJS.ProcessEnv = process.env): DevnetState {
  const inline = env.DEVNET_STATE_JSON;
  if (inline) return parseState(inline, "DEVNET_STATE_JSON");
  if (!existsSync(STATE_PATH)) return { mints: [] };
  return parseState(readFileSync(STATE_PATH, "utf8"), STATE_PATH);
}

function parseState(text: string, from: string): DevnetState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${from} is not valid JSON`);
  }
  const state = parsed as DevnetState;
  if (typeof parsed !== "object" || parsed === null || !Array.isArray(state.mints)) {
    throw new Error(`${from} must be an object with a "mints" array`);
  }
  return state;
}

export function writeState(state: DevnetState): void {
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`);
}

export function requireMultisig(state: DevnetState): string {
  if (!state.multisigPda) throw new Error("no multisig yet: run `pnpm devnet:setup` first");
  return state.multisigPda;
}

export function findMint(state: DevnetState, symbol: string): TestMint {
  const mint = state.mints.find((m) => m.symbol === symbol);
  if (!mint) throw new Error(`unknown test mint ${symbol}: run \`pnpm devnet:setup\` first`);
  return mint;
}
