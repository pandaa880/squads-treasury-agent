// Members add the agent's spending limit (ADR 0001, option B): member-1 proposes a config
// transaction, member-1 and member-2 approve, member-1 executes. The agent key only spends later.
// Usage: node scripts/add-spending-limit.ts [capWholeTokens]   (tUSDC, reserve vault 1 → operating vault 0)
import * as multisig from "@sqds/multisig";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getMint } from "@solana/spl-token";
import { connect, explorerUrl, loadKeypair } from "../src/config.ts";
import { findMint, readState, requireMultisig, writeState } from "../src/devnet-state.ts";
import { formatUnits, parseUnits } from "../src/money/index.ts";
import { sendInstructions } from "../src/solana/send.ts";
import {
  executeConfigInstruction,
  proposeAddSpendingLimit,
  readSpendingLimit,
} from "../src/squads/spending-limit.ts";
import { approve } from "../src/squads/vote.ts";

// The routine move the limit covers: runway top-ups, stablecoin from the reserve to operating.
const SYMBOL = "tUSDC";
const FROM_VAULT = 1; // reserve
const TO_VAULT = 0; // operating
// TODO(user): confirm the default daily cap (2,000 tUSDC per day).
const DEFAULT_CAP_WHOLE = "2000";

const connection = connect();
const state = readState();
const multisigPda = new PublicKey(requireMultisig(state));

if (state.spendingLimit) {
  const existing = await readSpendingLimit(connection, new PublicKey(state.spendingLimit.address));
  if (existing) {
    console.log(
      `spending limit already set: ${explorerUrl("address", existing.address.toBase58())}`,
    );
    process.exit(0);
  }
}

const token = findMint(state, SYMBOL);
const mint = new PublicKey(token.mint);
const { decimals } = await getMint(connection, mint); // decimals from the chain (invariant 8)
const cap = parseUnits(process.argv[2] ?? DEFAULT_CAP_WHOLE, decimals);
const [member1, member2] = [loadKeypair("member-1"), loadKeypair("member-2")];
const agent = loadKeypair("proposer").publicKey;

const ref = await proposeAddSpendingLimit({
  connection,
  creator: member1,
  limit: {
    multisigPda,
    createKey: Keypair.generate().publicKey,
    vaultIndex: FROM_VAULT,
    destinationVaultIndex: TO_VAULT,
    mint,
    amount: cap,
    agent,
  },
  memo: `treasury-agent: agent may move up to ${formatUnits(cap, decimals)} ${SYMBOL}/day vault ${FROM_VAULT} -> vault ${TO_VAULT}`,
});
console.log(`config proposal #${ref.transactionIndex} ${explorerUrl("tx", ref.signature)}`);

const vote = { connection, multisigPda, transactionIndex: ref.transactionIndex };
await approve({ ...vote, member: member1 });
await approve({ ...vote, member: member2 });
const executeIx = executeConfigInstruction({
  multisigPda,
  transactionIndex: ref.transactionIndex,
  member: member1.publicKey,
  spendingLimitPda: ref.spendingLimitPda,
});
const sig = await sendInstructions(connection, member1, [executeIx]);
console.log(`executed ${explorerUrl("tx", sig)}`);

writeState({
  ...state,
  spendingLimit: {
    address: ref.spendingLimitPda.toBase58(),
    symbol: SYMBOL,
    vaultIndex: FROM_VAULT,
    destinationVaultIndex: TO_VAULT,
  },
});
const [vault] = multisig.getVaultPda({ multisigPda, index: FROM_VAULT });
console.log(
  `spending limit ${explorerUrl("address", ref.spendingLimitPda.toBase58())}: ` +
    `${formatUnits(cap, decimals)} ${SYMBOL}/day from vault ${FROM_VAULT} (${vault.toBase58()})`,
);
