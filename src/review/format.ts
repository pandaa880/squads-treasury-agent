import type { PublicKey } from "@solana/web3.js";

/** "AbCd…WxYz": enough to tell accounts apart in a message; facts carry the full address. */
export function short(key: PublicKey | string | null): string {
  if (key === null) return "an unresolved account";
  const text = typeof key === "string" ? key : key.toBase58();
  return `${text.slice(0, 4)}…${text.slice(-4)}`;
}
