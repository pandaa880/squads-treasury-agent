/**
 * Invariant 5: missing or stale data. Every snapshot problem is a `missing_data` breach, and every
 * source (balances, CoinGecko calls, the multisig read) older than `maxDataAgeSeconds` is
 * `stale_data`. Also `missing_data`, checked here so evaluate() fails safe on its own: an unpriced
 * holding (even without a matching problem), a policy vault absent from the snapshot (it would look
 * like $0), and a policy stablecoin that isn't a tracked token (a typo would make it count as
 * volatile and move out). Any of these blocks all transfers.
 */
import type { Source } from "../coingecko/parse.ts";
import type { Snapshot } from "../treasury/snapshot.ts";
import type { Breach, Policy, TimeLock } from "./types.ts";
import { balancesSource } from "./values.ts";

export function dataBreaches(
  snapshot: Snapshot,
  timeLock: TimeLock,
  policy: Policy,
  now: Date,
): Breach[] {
  const missing: Breach[] = snapshot.problems.map((what) => ({
    kind: "missing_data",
    what,
    sources: [],
  }));
  return [
    ...missing,
    ...unpriced(snapshot),
    ...missingVaults(snapshot, policy),
    ...unknownStablecoins(snapshot, policy),
    ...allSources(snapshot, timeLock).flatMap((s) => ageCheck(s, policy, now)),
  ];
}

function missingData(what: string): Breach {
  return { kind: "missing_data", what, sources: [] };
}

function unpriced(snapshot: Snapshot): Breach[] {
  return snapshot.holdings
    .filter((h) => h.valueMicroUsd === null)
    .map((h) => missingData(`no price for ${h.symbol} in vault ${h.vaultIndex}`));
}

/** Balance reads always emit at least a SOL row per vault, so an absent vault was never read. */
function missingVaults(snapshot: Snapshot, policy: Policy): Breach[] {
  const read = new Set(snapshot.holdings.map((h) => h.vaultIndex));
  return [policy.vaults.operating, policy.vaults.reserve]
    .filter((v) => !read.has(v))
    .map((v) => missingData(`no balances read for policy vault ${v}`));
}

function unknownStablecoins(snapshot: Snapshot, policy: Policy): Breach[] {
  const tracked = new Set(snapshot.holdings.map((h) => h.symbol));
  return policy.stablecoins
    .filter((symbol) => !tracked.has(symbol))
    .map((symbol) => missingData(`policy stablecoin "${symbol}" is not a tracked token`));
}

function allSources(snapshot: Snapshot, timeLock: TimeLock): Source[] {
  const { prices, risk, liquidity } = snapshot.market;
  const sources = [
    balancesSource(snapshot),
    ...(prices ? [prices.source, ...prices.fallbacks.values()] : []),
    ...[...risk.values()].map((r) => r.source),
    ...[...liquidity.values()].map((l) => l.source),
    timeLock.source,
  ];
  const seen = new Set<string>();
  return sources.filter((s) => {
    const key = `${s.endpoint}@${s.fetchedAt}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Too old, or too far in the future (a wrong clock is as untrustworthy as old data). */
function ageCheck(source: Source, policy: Policy, now: Date): Breach[] {
  const fetchedAt = Date.parse(source.fetchedAt);
  if (Number.isNaN(fetchedAt)) return [missingData(`unreadable timestamp for ${source.endpoint}`)];
  const ageMs = now.getTime() - fetchedAt;
  // Compared in milliseconds: exact, and the same limit in the past and the future.
  if (Math.abs(ageMs) <= policy.maxDataAgeSeconds * 1000) return [];
  const ageSeconds = Math.trunc(ageMs / 1000);
  return [
    {
      kind: "stale_data",
      what: source.endpoint,
      ageSeconds,
      maxSeconds: policy.maxDataAgeSeconds,
      sources: [source],
    },
  ];
}
