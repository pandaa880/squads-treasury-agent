import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { memberAll, memberInitiateOnly } from "../src/squads/permissions.ts";

const { Permission, Permissions } = multisig.types;
const key = Keypair.generate().publicKey;

describe("member permissions (invariant 1)", () => {
  it("agent member can initiate but never vote or execute", () => {
    const agent = memberInitiateOnly(key);
    expect(agent.key.equals(key)).toBe(true);
    expect(Permissions.has(agent.permissions, Permission.Initiate)).toBe(true);
    expect(Permissions.has(agent.permissions, Permission.Vote)).toBe(false);
    expect(Permissions.has(agent.permissions, Permission.Execute)).toBe(false);
    expect(agent.permissions.mask).toBe(1);
  });

  it("human member has initiate, vote and execute", () => {
    const human = memberAll(key);
    for (const p of [Permission.Initiate, Permission.Vote, Permission.Execute]) {
      expect(Permissions.has(human.permissions, p)).toBe(true);
    }
  });
});
