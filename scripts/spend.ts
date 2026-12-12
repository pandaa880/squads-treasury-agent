// The agent key moves a small amount through the spending limit (no member signatures).
// Anything the limit does not cover is refused here and must go through `pnpm devnet:propose`.
// Usage: node scripts/spend.ts <wholeTokens>
import * as multisig from "@sqds/multisig";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, getMint } from "@solana/spl-token";
import { connect, explorerUrl, loadKeypair } from "../src/config.ts";
import { readState, requireMultisig } from "../src/devnet-state.ts";
import { formatUnits, parseUnits } from "../src/money/index.ts";
import {
  availableNow,
  chooseRoute,
  readSpendingLimit,
  useSpendingLimit,
} from "../src/squads/spending-limit.ts";

const amountArg = process.argv[2];
if (!amountArg) throw new Error("usage: spend.ts <wholeTokens>");

const connection = connect();
const state = readState();
const multisigPda = new PublicKey(requireMultisig(state));
const ref = state.spendingLimit;
if (!ref) throw new Error("no spending limit yet: run `pnpm devnet:spending-limit` first");
const limit = await readSpendingLimit(connection, new PublicKey(ref.address));
if (!limit) throw new Error("spending limit account not found (removed by the members?)");

const agentKey = loadKeypair("proposer");
const { decimals } = await getMint(connection, limit.mint); // decimals from the chain
const transfer = {
  mint: limit.mint.toBase58(),
  decimals,
  amount: parseUnits(amountArg, decimals),
  fromVault: ref.vaultIndex,
  toVault: ref.destinationVaultIndex,
};
// Cluster time, so the period reset is judged like the program judges it.
const nowSeconds = BigInt((await connection.getBlockTime(await connection.getSlot())) ?? 0);
// No policy run here (manual demo): data freshness is the agent run's job.
const decision = chooseRoute(transfer, limit, {
  multisigPda,
  agent: agentKey.publicKey,
  nowSeconds,
  transfersBlocked: false,
});
const left = formatUnits(availableNow(limit, nowSeconds), decimals);
if (decision.route !== "spending_limit") {
  console.log(
    `not covered by the spending limit (${decision.reason}; ${left} ${ref.symbol} left today)`,
  );
  console.log("this move needs a proposal: pnpm devnet:propose");
  process.exit(1);
}

const [destinationVault] = multisig.getVaultPda({ multisigPda, index: transfer.toVault });
const destinationAta = getAssociatedTokenAddressSync(limit.mint, destinationVault, true);
if (!(await connection.getAccountInfo(destinationAta))) {
  throw new Error(
    `vault ${transfer.toVault} has no ${ref.symbol} token account: run pnpm devnet:setup`,
  );
}

const sig = await useSpendingLimit({
  connection,
  agentKey,
  multisigPda,
  limit,
  transfer,
  nowSeconds,
  memo: `treasury-agent: runway top-up ${amountArg} ${ref.symbol} vault ${transfer.fromVault} -> vault ${transfer.toVault}`,
});
const after = await readSpendingLimit(connection, limit.address);
console.log(`moved ${amountArg} ${ref.symbol}: ${explorerUrl("tx", sig)}`);
if (after)
  console.log(`left this period: ${formatUnits(after.remainingAmount, decimals)} ${ref.symbol}`);
