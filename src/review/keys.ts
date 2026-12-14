import type { PublicKey } from "@solana/web3.js";
import type * as multisig from "@sqds/multisig";

type VaultMessage = multisig.generated.VaultTransactionMessage;

/** Addresses of each lookup table the message uses; `null` = the table could not be read. */
export type LookupTables = Map<string, PublicKey[] | null>;

export type ResolvedKeys = {
  /** Index = the compiled instructions' account index; `null` = not resolvable. */
  keys: (PublicKey | null)[];
  /** Lookup tables that could not be read (base58). */
  unresolvedTables: string[];
};

/**
 * Account keys in compiled-message order: static keys, then every table's writable entries, then
 * every table's readonly entries (how `@solana/web3.js` compiles the indexes Squads stores). An
 * entry from a missing table, or an index past a table's end, stays `null`.
 */
export function resolveAccountKeys(message: VaultMessage, tables: LookupTables): ResolvedKeys {
  const unresolvedTables = new Set<string>();
  const lookup = (table: PublicKey, index: number): PublicKey | null => {
    const addresses = tables.get(table.toBase58());
    const key = addresses?.[index] ?? null;
    if (key === null) unresolvedTables.add(table.toBase58());
    return key;
  };
  const writable = message.addressTableLookups.flatMap((l) =>
    [...l.writableIndexes].map((i) => lookup(l.accountKey, i)),
  );
  const readonly = message.addressTableLookups.flatMap((l) =>
    [...l.readonlyIndexes].map((i) => lookup(l.accountKey, i)),
  );
  return {
    keys: [...message.accountKeys, ...writable, ...readonly],
    unresolvedTables: [...unresolvedTables],
  };
}
