import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { loadKeypair, loadProposerKeypair, missingLlmSettings } from "../src/config.ts";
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

describe("keypair byte validation", () => {
  it.each([
    ["strings", JSON.stringify(Array(64).fill("1"))],
    ["floats", JSON.stringify(Array(64).fill(1.5))],
    ["out of range", JSON.stringify(Array(64).fill(256))],
    ["negative", JSON.stringify(Array(64).fill(-1))],
    ["nulls", JSON.stringify(Array(64).fill(null))],
    ["wrong length", JSON.stringify(Array(63).fill(1))],
  ])("rejects %s from PROPOSER_KEYPAIR_JSON", (_name, value) => {
    expect(() => loadProposerKeypair({ PROPOSER_KEYPAIR_JSON: value })).toThrow(/64 bytes/);
  });

  it("validates keypair files the same way", () => {
    const dir = mkdtempSync(join(tmpdir(), "keys-"));
    writeFileSync(join(dir, "proposer.json"), JSON.stringify(Array(64).fill(300)));
    vi.stubEnv("PROPOSER_KEYPAIR_PATH", join(dir, "proposer.json"));
    try {
      expect(() => loadKeypair("proposer")).toThrow(/keypair file proposer\.json must be/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("trims whitespace around the env value", () => {
    const key = Keypair.generate();
    const env = { PROPOSER_KEYPAIR_JSON: `  ${JSON.stringify([...key.secretKey])}\n` };
    expect(loadProposerKeypair(env).publicKey.equals(key.publicKey)).toBe(true);
  });
});

describe("missingLlmSettings", () => {
  it("names unset or blank variables", () => {
    expect(missingLlmSettings({})).toEqual(["LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL"]);
    expect(missingLlmSettings({ LLM_BASE_URL: "u", LLM_API_KEY: " ", LLM_MODEL: "m" })).toEqual([
      "LLM_API_KEY",
    ]);
  });
});
