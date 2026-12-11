// Prints a treasury snapshot: vault balances (devnet) valued with live CoinGecko prices, plus the
// risk and liquidity data the policy will read. Usage: pnpm snapshot
import { PublicKey } from "@solana/web3.js";
import { createCoinGeckoClient } from "../src/coingecko/client.ts";
import { connect } from "../src/config.ts";
import { readState, requireMultisig } from "../src/devnet-state.ts";
import { formatMicroUsd, formatUnits, parseUsdToMicro } from "../src/money/index.ts";
import { MAINNET_PRICE_MINTS } from "../src/treasury/price-mints.ts";
import { takeSnapshot, totalMicroUsd } from "../src/treasury/snapshot.ts";

const state = readState();
const tokens = state.mints.map((m) => {
  const priceMint = MAINNET_PRICE_MINTS[m.standsFor];
  if (!priceMint) throw new Error(`no mainnet price mint for ${m.standsFor}`);
  return { symbol: m.symbol, mint: m.mint, priceMint };
});

const snap = await takeSnapshot({
  connection: connect(),
  client: createCoinGeckoClient({ apiKey: process.env.COINGECKO_API_KEY ?? "" }),
  multisigPda: new PublicKey(requireMultisig(state)),
  vaultIndexes: [0, 1],
  tokens,
});

for (const vaultIndex of [0, 1]) {
  const rows = snap.holdings.filter((h) => h.vaultIndex === vaultIndex);
  const { total, complete } = totalMicroUsd(rows);
  console.log(
    `\nVault ${vaultIndex}: ${formatMicroUsd(total)}${complete ? "" : " (incomplete: some prices missing)"}`,
  );
  for (const h of rows) {
    const value = h.valueMicroUsd === null ? "no price" : formatMicroUsd(h.valueMicroUsd);
    console.log(
      `  ${h.symbol.padEnd(6)} ${formatUnits(h.amount, h.decimals).padStart(18)}  ${value}`,
    );
  }
}
console.log("\nRisk and liquidity (by mainnet token):");
const marketMints = new Set([...snap.market.risk.keys(), ...snap.market.liquidity.keys()]);
for (const mint of marketMints) {
  const risk = snap.market.risk.get(mint);
  const reserve = snap.market.liquidity.get(mint)?.topPoolReserveUsd;
  console.log(
    `  ${mint.slice(0, 6)}…  gt_score ${risk?.gtScore ?? "?"}  mint ${risk?.mintAuthority ?? "?"}  freeze ${risk?.freezeAuthority ?? "?"}  top pool ${reserve ? formatMicroUsd(parseUsdToMicro(reserve)) : "?"}`,
  );
}
if (snap.problems.length > 0) console.log("\nProblems:", snap.problems);
console.log(`\nPrices and token data: CoinGecko (onchain API), fetched ${snap.takenAt}`);
