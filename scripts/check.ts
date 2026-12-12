// Evaluates the live devnet treasury against policy.json and prints breaches and the remedy plan.
// Creates nothing on chain (proposals come in D4). Usage: pnpm devnet:check [path/to/policy.json]
import { PublicKey } from "@solana/web3.js";
import { coinGeckoFromEnv } from "../src/coingecko/client.ts";
import { connect } from "../src/config.ts";
import { readState, requireMultisig } from "../src/devnet-state.ts";
import { formatMicroUsd, formatUnits } from "../src/money/index.ts";
import { evaluate } from "../src/policy/evaluate.ts";
import { loadPolicy } from "../src/policy/load.ts";
import type { Breach, Remedy } from "../src/policy/types.ts";
import { readTimeLock } from "../src/squads/read.ts";
import { MAINNET_PRICE_MINTS } from "../src/treasury/price-mints.ts";
import { takeSnapshot } from "../src/treasury/snapshot.ts";

const policy = loadPolicy(process.argv[2] ?? "policy.json");
const state = readState();
const multisigPda = new PublicKey(requireMultisig(state));
const tokens = state.mints.map((m) => {
  const priceMint = MAINNET_PRICE_MINTS[m.standsFor];
  if (!priceMint) throw new Error(`no mainnet price mint for ${m.standsFor}`);
  return { symbol: m.symbol, mint: m.mint, priceMint };
});

const connection = connect();
const [snapshot, timeLock] = await Promise.all([
  takeSnapshot({
    connection,
    client: coinGeckoFromEnv(),
    multisigPda,
    vaultIndexes: [policy.vaults.operating, policy.vaults.reserve],
    tokens,
  }),
  readTimeLock(connection, multisigPda),
]);
const plan = evaluate({ snapshot, policy, timeLock, now: new Date() });

console.log(`Breaches (${plan.breaches.length}):`);
for (const b of plan.breaches) console.log(`  - ${describeBreach(b)}`);
console.log(`\nPlan${plan.transfersBlocked ? " (transfers BLOCKED: missing or stale data)" : ""}:`);
if (plan.remedies.length === 0) console.log("  nothing to do");
for (const r of plan.remedies) console.log(`  - ${describeRemedy(r)}`);
const fetchedAt = snapshot.market.prices?.source.fetchedAt ?? snapshot.takenAt;
console.log(`\nPrices and token data: CoinGecko (onchain API), fetched ${fetchedAt}`);

function bps(value: bigint): string {
  return `${value / 100n}.${(value % 100n).toString().padStart(2, "0")}%`;
}

function describeBreach(b: Breach): string {
  switch (b.kind) {
    case "operating_runway":
      return `runway: vault ${policy.vaults.operating} has ${formatMicroUsd(b.haveMicroUsd)} in stablecoins, needs ${formatMicroUsd(b.needMicroUsd)}`;
    case "operating_volatility":
      return `volatility: ${bps(b.shareBps)} of vault ${policy.vaults.operating} is non-stable (max ${bps(b.maxBps)})`;
    case "concentration":
      return `concentration: ${b.symbol} is ${bps(b.shareBps)} of the treasury (max ${bps(b.maxBps)})`;
    case "risky_token":
      return `risky token: ${b.symbol} (${b.reason})`;
    case "thin_liquidity":
      return `thin liquidity: ${b.symbol} top pool ${formatMicroUsd(b.liquidityMicroUsd)} (min ${formatMicroUsd(b.minMicroUsd)})`;
    case "missing_data":
      return `missing data: ${b.what}`;
    case "stale_data":
      return `stale data: ${b.what} is ${b.ageSeconds}s old (max ${b.maxSeconds}s)`;
    case "weak_time_lock":
      return `weak time lock: ${b.seconds}s (min ${b.minSeconds}s)`;
  }
}

function describeRemedy(r: Remedy): string {
  if (r.kind === "alert") return `alert: ${r.breach}`;
  return `transfer ${formatUnits(r.amount, r.decimals)} ${r.symbol} (${formatMicroUsd(r.valueMicroUsd)}) vault ${r.fromVault} → vault ${r.toVault} [${r.breach}]`;
}
