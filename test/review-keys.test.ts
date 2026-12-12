import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { resolveAccountKeys } from "../src/review/keys.ts";

const key = () => Keypair.generate().publicKey;

describe("resolveAccountKeys", () => {
  const [s0, s1, a0, a1, b0, b1] = [key(), key(), key(), key(), key(), key()];
  const tableA = key();
  const tableB = key();
  const message = {
    numSigners: 1,
    numWritableSigners: 1,
    numWritableNonSigners: 0,
    accountKeys: [s0, s1],
    instructions: [],
    addressTableLookups: [
      {
        accountKey: tableA,
        writableIndexes: Uint8Array.from([0]),
        readonlyIndexes: Uint8Array.from([1]),
      },
      {
        accountKey: tableB,
        writableIndexes: Uint8Array.from([1]),
        readonlyIndexes: Uint8Array.from([0]),
      },
    ],
  };

  it("orders static keys, then all writable lookups, then all readonly lookups", () => {
    const tables = new Map([
      [tableA.toBase58(), [a0, a1]],
      [tableB.toBase58(), [b0, b1]],
    ]);
    const { keys, unresolvedTables } = resolveAccountKeys(message, tables);
    expect(keys).toEqual([s0, s1, a0, b1, a1, b0]);
    expect(unresolvedTables).toEqual([]);
  });

  it("leaves entries of a missing table, or past a table's end, unresolved", () => {
    const tables = new Map([
      [tableA.toBase58(), [a0]],
      [tableB.toBase58(), null],
    ]);
    const { keys, unresolvedTables } = resolveAccountKeys(message, tables);
    expect(keys).toEqual([s0, s1, a0, null, null, null]);
    expect(unresolvedTables.toSorted()).toEqual([tableA.toBase58(), tableB.toBase58()].toSorted());
  });
});
