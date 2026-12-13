// Spike: the proposer (Initiate-only) drafts a vault 0 → vault 1 transfer proposal.
// Usage: node scripts/propose-transfer.ts [tUSDC|tJUP|tBONK]
import * as multisig from "@sqds/multisig";
import { PublicKey } from "@solana/web3.js";
import { assertDevnet } from "../src/solana/cluster.ts";
import { connect, explorerUrl, loadKeypair } from "../src/config.ts";
import { findMint, readState, requireMultisig } from "../src/devnet-state.ts";
import { buildVaultTransfer } from "../src/squads/transfer.ts";
import { proposalStatus, proposeVaultTransaction } from "../src/squads/propose.ts";

// Fixed spike amount in whole tokens; from D2 the policy engine computes it.
const SPIKE_WHOLE_AMOUNT = 1_000n;

const connection = connect();
await assertDevnet(connection); // before loading any key
const state = readState();
const multisigPda = new PublicKey(requireMultisig(state));
const token = findMint(state, process.argv[2] ?? "tJUP");
const [vault0] = multisig.getVaultPda({ multisigPda, index: 0 });
const [vault1] = multisig.getVaultPda({ multisigPda, index: 1 });

const message = buildVaultTransfer({
  vault: vault0,
  mint: new PublicKey(token.mint),
  decimals: token.decimals,
  destinationOwner: vault1,
  amount: SPIKE_WHOLE_AMOUNT * 10n ** BigInt(token.decimals),
  allowedDestinations: [vault1],
});

const ref = await proposeVaultTransaction({
  connection,
  multisigPda,
  proposer: loadKeypair("proposer"),
  vaultIndex: 0,
  message,
  memo: `treasury-agent spike: move ${SPIKE_WHOLE_AMOUNT} ${token.symbol} vault 0 -> vault 1`,
});

console.log(
  `proposal #${ref.transactionIndex}: ${await proposalStatus(connection, ref.proposalPda)}`,
);
console.log(`  proposal ${explorerUrl("address", ref.proposalPda.toBase58())}`);
console.log(`  tx       ${explorerUrl("tx", ref.signature)}`);
