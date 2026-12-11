// Captures real CoinGecko responses for the tokens our test mints stand for, as test fixtures.
// Needs COINGECKO_API_KEY in .env (never printed or saved). Usage: pnpm coingecko:capture
import { mkdirSync, writeFileSync } from "node:fs";
import { createCoinGeckoClient, type Fetched } from "../src/coingecko/client.ts";
import { SOL } from "../src/treasury/balances.ts";

const DIR = "test/fixtures/coingecko";
const COIN_IDS = { USDC: "usd-coin", JUP: "jupiter-exchange-solana", BONK: "bonk" } as const;
// A devnet-only mint CoinGecko cannot know: shows how unknown tokens come back.
const UNKNOWN_MINT = "So11111111111111111111111111111111111111111";

const client = createCoinGeckoClient({ apiKey: process.env.COINGECKO_API_KEY ?? "" });
mkdirSync(DIR, { recursive: true });

function save(name: string, fetched: Fetched): void {
  writeFileSync(`${DIR}/${name}.json`, fetched.text);
  console.log(`saved ${name}.json  (${fetched.endpoint})`);
}

const mints: Record<string, string> = {};
for (const [symbol, id] of Object.entries(COIN_IDS)) {
  const coin = await client.get(`/coins/${id}`, {
    localization: "false",
    tickers: "false",
    market_data: "false",
    community_data: "false",
    developer_data: "false",
  });
  const platforms = (coin.body as { platforms?: Record<string, string> }).platforms ?? {};
  if (!platforms.solana) throw new Error(`no solana address for ${id}`);
  mints[symbol] = platforms.solana;
}
mints.SOL = SOL.priceMint;
writeFileSync(`${DIR}/mainnet-mints.json`, `${JSON.stringify(mints, null, 2)}\n`);
console.log("mainnet mints:", mints);

const addresses = [...Object.values(mints), UNKNOWN_MINT].join(",");
save(
  "token-price",
  await client.get(`/onchain/simple/networks/solana/token_price/${addresses}`, {
    include_total_reserve_in_usd: "true",
  }),
);
for (const [symbol, mint] of Object.entries(mints)) {
  save(`token-info-${symbol}`, await client.get(`/onchain/networks/solana/tokens/${mint}/info`));
  save(
    `token-top-pools-${symbol}`,
    await client.get(`/onchain/networks/solana/tokens/${mint}`, { include: "top_pools" }),
  );
}
