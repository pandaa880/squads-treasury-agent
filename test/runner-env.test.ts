import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { loadProposerKeypair } from "../src/config.ts";
import { readState } from "../src/devnet-state.ts";

describe("readState from DEVNET_STATE_JSON", () => {
  it("prefers the env value over the file", () => {
    const state = { multisigPda: "MS", mints: [] };
    expect(readState({ DEVNET_STATE_JSON: JSON.stringify(state) })).toEqual(state);
  });

  it("rejects bad JSON or a missing mints array, naming the variable only", () => {
    expect(() => readState({ DEVNET_STATE_JSON: "{oops" })).toThrow(
      /DEVNET_STATE_JSON is not valid JSON/,
    );
    expect(() => readState({ DEVNET_STATE_JSON: "{}" })).toThrow(/"mints" array/);
  });
});

describe("loadProposerKeypair from PROPOSER_KEYPAIR_JSON", () => {
  it("loads the key in memory", () => {
    const key = Keypair.generate();
    const env = { PROPOSER_KEYPAIR_JSON: JSON.stringify([...key.secretKey]) };
    expect(loadProposerKeypair(env).publicKey.equals(key.publicKey)).toBe(true);
  });

  it("never echoes the value in its error", () => {
    const secret = "[1,2,3,999999]";
    let message = "";
    try {
      loadProposerKeypair({ PROPOSER_KEYPAIR_JSON: secret });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/PROPOSER_KEYPAIR_JSON must be/);
    expect(message).not.toContain("999999");
  });
});
