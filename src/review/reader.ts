import type { AccountInfo, Connection, PublicKey } from "@solana/web3.js";
import type { Source } from "../coingecko/parse.ts";

/** Batched account reads. RPC is untrusted: callers check owners and discriminators. */
export type AccountReader = (keys: PublicKey[]) => Promise<(AccountInfo<Buffer> | null)[]>;

/** `getMultipleAccountsInfo` accepts at most 100 keys per call. */
const RPC_BATCH = 100;

export function rpcReader(connection: Connection): AccountReader {
  return async (keys) => {
    const out: (AccountInfo<Buffer> | null)[] = [];
    for (let i = 0; i < keys.length; i += RPC_BATCH) {
      out.push(...(await connection.getMultipleAccountsInfo(keys.slice(i, i + RPC_BATCH))));
    }
    return out;
  };
}

/** Where a review fact came from: `rpc:<account kind>` and when it was read. */
export function rpcSource(accountKind: string, fetchedAt: string): Source {
  return { endpoint: `rpc:${accountKind}`, fetchedAt };
}
