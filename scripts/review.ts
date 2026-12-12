// Reviews every pending proposal of the devnet multisig and prints the findings. Read-only: it
// never votes or sends a transaction. Usage: pnpm devnet:review
// With COINGECKO_API_KEY set, transfer sizes are compared with the treasury value (CoinGecko prices).
import { existsSync, readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { coinGeckoFromEnv } from "../src/coingecko/client.ts";
import { connect } from "../src/config.ts";
import { readState, requireMultisig } from "../src/devnet-state.ts";
import { reviewPolicyFrom, validateReviewPolicy } from "../src/review/policy.ts";
import { type Pricing, pricingFromSnapshot } from "../src/review/pricing.ts";
import { rpcReader } from "../src/review/reader.ts";
import { reviewPendingProposals } from "../src/review/review.ts";
import { MAINNET_PRICE_MINTS } from "../src/treasury/price-mints.ts";
import { takeSnapshot } from "../src/treasury/snapshot.ts";

const connection = connect();
const state = readState();
const multisigPda = new PublicKey(requireMultisig(state));
// TODO(orchestrator): fold review fields into policy.json after PR #7 merges.
const policy = existsSync("policy.json")
  ? validateReviewPolicy(JSON.parse(readFileSync("policy.json", "utf8")))
  : reviewPolicyFrom({ vaults: { operating: 0, reserve: 1 } });

async function loadPricing(): Promise<Pricing | null> {
  if (!process.env.COINGECKO_API_KEY) {
    console.log("No COINGECKO_API_KEY: transfer sizes are reported as unpriced.");
    return null;
  }
  try {
    const tokens = state.mints.map((m) => {
      const priceMint = MAINNET_PRICE_MINTS[m.standsFor];
      if (!priceMint) throw new Error(`no mainnet price mint for ${m.standsFor}`);
      return { symbol: m.symbol, mint: m.mint, priceMint };
    });
    const snapshot = await takeSnapshot({
      connection,
      client: coinGeckoFromEnv(),
      multisigPda,
      vaultIndexes: policy.allowedVaultIndexes,
      tokens,
    });
    return pricingFromSnapshot(snapshot);
  } catch (error) {
    console.log(`Snapshot failed (${(error as Error).message}): transfer sizes are unpriced.`);
    return null;
  }
}

const pricing = await loadPricing();
const { multisig, reviews } = await reviewPendingProposals({
  read: rpcReader(connection),
  multisigPda,
  policy,
  pricing,
});

console.log(
  `\nThreshold ${multisig.threshold}, time lock ${multisig.timeLock} s, ${reviews.length} pending proposal(s)`,
);
for (const r of reviews) {
  console.log(
    `\n#${r.index} ${r.transactionKind} · ${r.status} · ${r.approvals}/${r.threshold} approvals · ${r.stage}`,
  );
  if (r.findings.length === 0) console.log("  no findings");
  for (const f of r.findings) {
    console.log(`  [${f.severity.toUpperCase()}] ${f.kind}: ${f.message}`);
    for (const fact of f.facts) {
      console.log(
        `      ${fact.label}: ${fact.value}  (${fact.source.endpoint} @ ${fact.source.fetchedAt})`,
      );
    }
  }
}
if (pricing) console.log("\nPrices: CoinGecko (onchain API).");
