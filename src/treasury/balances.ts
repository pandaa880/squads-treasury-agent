/**
 * Reads what each vault holds, straight from the chain: SOL plus the tracked SPL tokens. Decimals
 * come from the mint account (invariant 8), not from config or CoinGecko. Every token account the
 * vault owns for a mint is counted, not only its associated token account.
 */
import * as multisig from "@sqds/multisig";
import { getMint } from "@solana/spl-token";
import { type Connection, PublicKey } from "@solana/web3.js";

/** A token we track: its mint on this cluster and the mainnet mint CoinGecko prices it by. */
export type TrackedToken = { symbol: string; mint: string; priceMint: string };

export type Holding = {
  vaultIndex: number;
  symbol: string;
  mint: string;
  priceMint: string;
  decimals: number;
  /** Base units. */
  amount: bigint;
};

/** Native SOL, priced through the wrapped SOL mint. */
export const SOL: TrackedToken = {
  symbol: "SOL",
  mint: "native",
  priceMint: "So11111111111111111111111111111111111111112",
};
const SOL_DECIMALS = 9;

/** The RPC is untrusted: `BigInt(null)` would read a missing balance as 0 lamports. */
function solBalance(raw: unknown, vaultIndex: number): bigint {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0) {
    throw new Error(`bad SOL balance from RPC for vault ${vaultIndex}`);
  }
  return BigInt(raw);
}

export async function readVaultHoldings(
  connection: Connection,
  multisigPda: PublicKey,
  vaultIndexes: number[],
  tokens: TrackedToken[],
): Promise<Holding[]> {
  const decimals = new Map<string, number>();
  for (const token of tokens) {
    if (decimals.has(token.mint)) throw new Error(`token ${token.mint} listed twice`);
    decimals.set(token.mint, (await getMint(connection, new PublicKey(token.mint))).decimals);
  }
  const holdings: Holding[] = [];
  for (const vaultIndex of vaultIndexes) {
    const [vault] = multisig.getVaultPda({ multisigPda, index: vaultIndex });
    const lamports = solBalance(await connection.getBalance(vault), vaultIndex);
    holdings.push({ vaultIndex, ...SOL, decimals: SOL_DECIMALS, amount: lamports });
    for (const token of tokens) {
      const amount = await tokenBalance(connection, new PublicKey(token.mint), vault);
      holdings.push({ vaultIndex, ...token, decimals: decimals.get(token.mint) ?? 0, amount });
    }
  }
  return holdings;
}

async function tokenBalance(
  connection: Connection,
  mint: PublicKey,
  owner: PublicKey,
): Promise<bigint> {
  const { value } = await connection.getParsedTokenAccountsByOwner(owner, { mint });
  // RPC is untrusted: an account that is not ours (or unparsed) means the read is wrong. Fail the
  // run (alert, no proposal) rather than drop it and under-count the vault.
  const seen = new Set<string>();
  for (const a of value) {
    // The same account twice would be counted twice.
    const key = a.pubkey.toBase58();
    if (seen.has(key))
      throw new Error(
        `duplicate token account from RPC (vault ${owner.toBase58()}, mint ${mint.toBase58()})`,
      );
    seen.add(key);
    const info = (a.account.data as { parsed?: { info?: { mint?: unknown; owner?: unknown } } })
      .parsed?.info;
    if (info?.mint !== mint.toBase58() || info?.owner !== owner.toBase58())
      throw new Error(
        `unexpected token account data from RPC (vault ${owner.toBase58()}, mint ${mint.toBase58()})`,
      );
  }
  return sumTokenAmounts(value.map((a) => a.account.data));
}

/** Sums `parsed.info.tokenAmount.amount` (a base-unit integer string) over parsed token accounts. */
export function sumTokenAmounts(accounts: unknown[]): bigint {
  let total = 0n;
  for (const data of accounts) {
    const amount = (data as { parsed?: { info?: { tokenAmount?: { amount?: unknown } } } }).parsed
      ?.info?.tokenAmount?.amount;
    if (typeof amount !== "string" || !/^\d+$/.test(amount))
      throw new Error("unexpected token account data from RPC");
    total += BigInt(amount);
  }
  return total;
}
