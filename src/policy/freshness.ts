/**
 * Invariant 5: missing or stale data. Every snapshot problem is a `missing_data` breach, and every
 * source (balances, CoinGecko calls, the multisig read) older than `maxDataAgeSeconds` is
 * `stale_data`. A policy stablecoin that isn't a tracked token is `missing_data` too: a typo would
 * otherwise make the stablecoin count as volatile and move out. Any of these blocks all transfers.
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
    ...unknownStablecoins(snapshot, policy),
    ...allSources(snapshot, timeLock).flatMap((s) => ageCheck(s, policy, now)),
  ];
}

function unknownStablecoins(snapshot: Snapshot, policy: Policy): Breach[] {
  const tracked = new Set(snapshot.holdings.map((h) => h.symbol));
  return policy.stablecoins
    .filter((symbol) => !tracked.has(symbol))
    .map((symbol) => ({
      kind: "missing_data",
      what: `policy stablecoin "${symbol}" is not a tracked token`,
      sources: [],
    }));
}

function allSources(snapshot: Snapshot, timeLock: TimeLock): Source[] {
  const { prices, risk, liquidity } = snapshot.market;
  const sources = [
    balancesSource(snapshot),
    ...(prices ? [prices.source] : []),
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
  if (Number.isNaN(fetchedAt))
    return [
      { kind: "missing_data", what: `unreadable timestamp for ${source.endpoint}`, sources: [] },
    ];
  const ageSeconds = Math.floor((now.getTime() - fetchedAt) / 1000);
  if (Math.abs(ageSeconds) <= policy.maxDataAgeSeconds) return [];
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
