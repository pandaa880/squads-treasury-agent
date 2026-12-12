import * as multisig from "@sqds/multisig";
import type { PublicKey } from "@solana/web3.js";

type Member = multisig.types.Member;
const { Permission, Permissions } = multisig.types;

/** Human member: Initiate, Vote and Execute. */
export function memberAll(key: PublicKey): Member {
  return { key, permissions: Permissions.all() };
}

/** Agent member: can propose, cannot vote or execute (invariant 1). */
export function memberInitiateOnly(key: PublicKey): Member {
  return { key, permissions: Permissions.fromPermissions([Permission.Initiate]) };
}
