// Demo fallback for the Squads app: a key approves or executes a proposal.
// Usage: node scripts/vote.ts <approve|execute> <transactionIndex> <member-1|member-2|member-3|proposer>
import { PublicKey } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { connect, explorerUrl, loadKeypair, type KeyName } from "../src/config.ts";
import { readState, requireMultisig } from "../src/devnet-state.ts";
import { proposalStatus } from "../src/squads/propose.ts";
import { approve, execute } from "../src/squads/vote.ts";

const KEYS: readonly KeyName[] = ["member-1", "member-2", "member-3", "proposer"];
const [action, indexArg, keyArg] = process.argv.slice(2);
if (
  (action !== "approve" && action !== "execute") ||
  !indexArg ||
  !KEYS.includes(keyArg as KeyName)
) {
  throw new Error(
    "usage: vote.ts <approve|execute> <transactionIndex> <member-1|member-2|member-3|proposer>",
  );
}

const connection = connect();
const multisigPda = new PublicKey(requireMultisig(readState()));
const transactionIndex = BigInt(indexArg);
const args = { connection, multisigPda, transactionIndex, member: loadKeypair(keyArg as KeyName) };

try {
  const sig = action === "approve" ? await approve(args) : await execute(args);
  console.log(`${keyArg} ${action}d #${transactionIndex}: ${explorerUrl("tx", sig)}`);
} catch (err) {
  console.log(`${keyArg} could not ${action} #${transactionIndex}: ${(err as Error).message}`);
  process.exitCode = 1;
}
const [proposalPda] = multisig.getProposalPda({ multisigPda, transactionIndex });
console.log(`status: ${await proposalStatus(connection, proposalPda)}`);
