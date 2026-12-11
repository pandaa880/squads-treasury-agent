import { afterEach, describe, expect, it } from "vitest";
import { homedir } from "node:os";
import { join } from "node:path";
import { expandHome, keypairDir, keypairPath } from "../src/config.ts";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

describe("keypair paths", () => {
  it("expands a leading ~ only", () => {
    expect(expandHome("~/x/y.json")).toBe(join(homedir(), "x/y.json"));
    expect(expandHome("/abs/~/y.json")).toBe("/abs/~/y.json");
  });

  it("falls back to the default dir when KEYPAIR_DIR is empty", () => {
    process.env.KEYPAIR_DIR = "";
    expect(keypairDir()).toBe(join(homedir(), ".config", "treasury-agent"));
  });

  it("uses PROPOSER_KEYPAIR_PATH for the proposer, with ~ expanded", () => {
    process.env.PROPOSER_KEYPAIR_PATH = "~/keys/agent.json";
    expect(keypairPath("proposer")).toBe(join(homedir(), "keys/agent.json"));
    expect(keypairPath("member-1")).toBe(join(keypairDir(), "member-1.json"));
  });
});
