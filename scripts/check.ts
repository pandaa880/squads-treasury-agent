// Evaluates the live devnet treasury against policy.json and prints breaches and the remedy plan.
// Creates nothing on chain (proposals come in D4). Usage: pnpm devnet:check [path/to/policy.json]
import { PublicKey } from "@solana/web3.js";
import { coinGeckoFromEnv } from "../src/coingecko/client.ts";
import { connect } from "../src/config.ts";
import { readState, requireMultisig } from "../src/devnet-state.ts";
import { evaluate } from "../src/policy/evaluate.ts";
import { loadPolicy } from "../src/policy/load.ts";
import { describeBreach, describeRemedy } from "../src/runner/describe.ts";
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
for (const b of plan.breaches) console.log(`  - ${describeBreach(b, policy)}`);
console.log(`\nPlan${plan.transfersBlocked ? " (transfers BLOCKED: missing or stale data)" : ""}:`);
if (plan.remedies.length === 0) console.log("  nothing to do");
for (const r of plan.remedies) console.log(`  - ${describeRemedy(r, policy)}`);
const fetchedAt = snapshot.market.prices?.source.fetchedAt ?? snapshot.takenAt;
console.log(`\nPrices and token data: CoinGecko (onchain API), fetched ${fetchedAt}`);
