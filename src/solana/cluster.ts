import { type Connection, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";

/** Public devnet genesis hash: scripts refuse to sign on any other cluster. */
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

/** Throws unless the RPC is devnet; returns the genesis hash to record in state. */
export async function assertDevnet(
  connection: Pick<Connection, "getGenesisHash">,
): Promise<string> {
  const hash = await connection.getGenesisHash();
  if (hash !== DEVNET_GENESIS_HASH) {
    throw new Error(`RPC is not devnet (genesis ${hash}): refusing to sign`);
  }
  return hash;
}

/** Clock sysvar layout: slot u64, epoch_start_timestamp i64, epoch u64, leader_schedule_epoch u64, unix_timestamp i64. */
const UNIX_TIMESTAMP_OFFSET = 32;

export function parseClockUnixTimestamp(data: Uint8Array): bigint {
  if (data.length < UNIX_TIMESTAMP_OFFSET + 8) throw new Error("clock sysvar data too short");
  return Buffer.from(data).readBigInt64LE(UNIX_TIMESTAMP_OFFSET);
}

/** The cluster's own clock (what the Squads program sees); null if the RPC does not return it. */
export async function readClusterTime(
  connection: Pick<Connection, "getAccountInfo">,
): Promise<bigint | null> {
  const info = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
  return info ? parseClockUnixTimestamp(info.data) : null;
}
