import { describe, expect, it } from "vitest";
import { SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import {
  assertDevnet,
  DEVNET_GENESIS_HASH,
  parseClockUnixTimestamp,
  readClusterTime,
} from "../src/solana/cluster.ts";

function clockData(unixTimestamp: bigint): Buffer {
  const data = Buffer.alloc(40);
  data.writeBigUInt64LE(123n, 0); // slot
  data.writeBigInt64LE(unixTimestamp - 1000n, 8); // epoch start
  data.writeBigInt64LE(unixTimestamp, 32);
  return data;
}

describe("assertDevnet", () => {
  it("accepts devnet", async () => {
    const conn = { getGenesisHash: async () => DEVNET_GENESIS_HASH };
    await expect(assertDevnet(conn)).resolves.toBe(DEVNET_GENESIS_HASH);
  });

  it("refuses any other cluster before signing", async () => {
    const conn = { getGenesisHash: async () => "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" };
    await expect(assertDevnet(conn)).rejects.toThrow(/not devnet/);
  });
});

describe("cluster clock", () => {
  it("parses unix_timestamp from the Clock sysvar", () => {
    expect(parseClockUnixTimestamp(clockData(1_800_000_123n))).toBe(1_800_000_123n);
  });

  it("rejects short data", () => {
    expect(() => parseClockUnixTimestamp(Buffer.alloc(39))).toThrow(/short/);
  });

  it("reads the Clock sysvar account, or null when the RPC has none", async () => {
    let asked = "";
    const conn = {
      getAccountInfo: async (key: { toBase58(): string }) => {
        asked = key.toBase58();
        return { data: clockData(42n), owner: SYSVAR_CLOCK_PUBKEY, lamports: 1, executable: false };
      },
    };
    expect(await readClusterTime(conn as never)).toBe(42n);
    expect(asked).toBe(SYSVAR_CLOCK_PUBKEY.toBase58());
    expect(await readClusterTime({ getAccountInfo: async () => null })).toBeNull();
  });
});
