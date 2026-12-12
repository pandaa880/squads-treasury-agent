import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Public addresses created by scripts/setup-devnet.ts. No secrets. */
export type TestMint = {
  symbol: "tUSDC" | "tJUP" | "tBONK";
  mint: string;
  decimals: number;
  standsFor: string;
};

export type DevnetState = {
  multisigPda?: string;
  mints: TestMint[];
  /** Test symbols already minted into the reserve vault (one-time, so reruns don't mint again). */
  reserveFunded?: string[];
};

const STATE_PATH = ".devnet/state.json";

export function readState(): DevnetState {
  if (!existsSync(STATE_PATH)) return { mints: [] };
  return JSON.parse(readFileSync(STATE_PATH, "utf8")) as DevnetState;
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
