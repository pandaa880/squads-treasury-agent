/**
 * Devnet test tokens have no market, so each is priced by the mainnet token it stands for.
 * Public mainnet mint addresses, as returned by CoinGecko `/coins/{id}` (`platforms.solana`).
 */
export const MAINNET_PRICE_MINTS: Record<string, string> = {
  USDC: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  JUP: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  BONK: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
};
