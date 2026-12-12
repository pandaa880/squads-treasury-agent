/** Reads multisig settings the policy checks. */
import * as multisig from "@sqds/multisig";
import type { Connection, PublicKey } from "@solana/web3.js";
import type { TimeLock } from "../policy/types.ts";

/** The multisig's time lock (seconds between approval and execution), read from the chain. */
export async function readTimeLock(
  connection: Connection,
  multisigPda: PublicKey,
): Promise<TimeLock> {
  const account = await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda);
  return {
    seconds: account.timeLock,
    source: { endpoint: "solana-rpc:multisig-account", fetchedAt: new Date().toISOString() },
  };
}
