// Demo fallback for the Squads app: a key approves, rejects, executes or closes (reclaims rent) a
// proposal. Usage: node scripts/vote.ts <approve|reject|execute|close> <transactionIndex> <member-1|member-2|member-3|proposer>
import { PublicKey } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { assertDevnet } from "../src/solana/cluster.ts";
import { connect, explorerUrl, loadKeypair, type KeyName } from "../src/config.ts";
import { readState, requireMultisig } from "../src/devnet-state.ts";
import { proposalStatus } from "../src/squads/propose.ts";
import { approve, closeAccounts, execute, reject } from "../src/squads/vote.ts";

const KEYS: readonly KeyName[] = ["member-1", "member-2", "member-3", "proposer"];
const ACTIONS = ["approve", "reject", "execute", "close"] as const;
type Action = (typeof ACTIONS)[number];

const [action, indexArg, keyArg] = process.argv.slice(2);
if (
  !ACTIONS.includes(action as Action) ||
  !/^[1-9]\d*$/.test(indexArg ?? "") ||
  !KEYS.includes(keyArg as KeyName)
) {
  throw new Error(
    "usage: vote.ts <approve|reject|execute|close> <transactionIndex> <member-1|member-2|member-3|proposer>",
  );
}

const connection = connect();
await assertDevnet(connection); // before loading any key
const multisigPda = new PublicKey(requireMultisig(readState()));
const transactionIndex = BigInt(indexArg as string);
const args = { connection, multisigPda, transactionIndex, member: loadKeypair(keyArg as KeyName) };

try {
  const sig = await run(action as Action);
  console.log(`${keyArg} ${action}: #${transactionIndex} ${explorerUrl("tx", sig)}`);
} catch (err) {
  console.log(`${keyArg} could not ${action} #${transactionIndex}: ${(err as Error).message}`);
  process.exitCode = 1;
}
const [proposalPda] = multisig.getProposalPda({ multisigPda, transactionIndex });
console.log(
  `status: ${await proposalStatus(connection, proposalPda).catch((e: Error) => `unavailable (${e.message})`)}`,
);

async function run(a: Action): Promise<string> {
  if (a === "approve") return approve(args);
  if (a === "reject") return reject(args);
  if (a === "execute") return execute(args);
  const account = await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda);
  if (!account.rentCollector) throw new Error("rent reclamation is disabled for this multisig");
  return closeAccounts({ ...args, payer: args.member, rentCollector: account.rentCollector });
}
