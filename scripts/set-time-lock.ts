// Members set the multisig time lock to the policy's minTimeLockSeconds (plan d4b): member-1 creates
// a config proposal with one SetTimeLock action, members approve up to the on-chain threshold,
// member-1 executes. Resumable like add-spending-limit: the index is saved before the send, and only
// our own open, non-stale SetTimeLock proposal is ever approved. The agent key is never loaded.
// After it executes, every later proposal waits that long between approval and execution.
// Usage: node scripts/set-time-lock.ts
import * as multisig from "@sqds/multisig";
import { PublicKey } from "@solana/web3.js";
import { connect, explorerUrl, loadKeypair } from "../src/config.ts";
import { readState, requireMultisig, writeState, type DevnetState } from "../src/devnet-state.ts";
import { loadPolicy } from "../src/policy/load.ts";
import { assertDevnet } from "../src/solana/cluster.ts";
import { sendInstructions } from "../src/solana/send.ts";
import { nextTransactionIndex, proposalStatus } from "../src/squads/propose.ts";
import {
  approversNeeded,
  executeConfigInstruction,
  readConfigTransaction,
} from "../src/squads/spending-limit.ts";
import { buildSetTimeLockProposal, timeLockResumeProblems } from "../src/squads/time-lock.ts";
import { approve } from "../src/squads/vote.ts";

const connection = connect();
const genesisHash = await assertDevnet(connection); // before loading any key
const state: DevnetState = { ...readState(), genesisHash };
const multisigPda = new PublicKey(requireMultisig(state));
const seconds = loadPolicy("policy.json").minTimeLockSeconds;

const current = await readMultisig();
if (current.timeLock === seconds) {
  console.log(`time lock already ${seconds} s`);
  process.exit(0);
}
if (state.timeLock && state.timeLock.seconds !== seconds) {
  throw new Error(
    `a saved time-lock proposal is for ${state.timeLock.seconds} s, not ${seconds} s: ` +
      "cancel it with the members, then clear timeLock in .devnet/state.json",
  );
}

const members = [loadKeypair("member-1"), loadKeypair("member-2"), loadKeypair("member-3")];
const creator = members[0]!;
const transactionIndex = await ensureProposal();
await collectApprovals(transactionIndex);
const sig = await sendInstructions(connection, creator, [
  executeConfigInstruction({ multisigPda, transactionIndex, member: creator.publicKey }),
]);
console.log(`executed ${explorerUrl("tx", sig)}: time lock is now ${seconds} s`);

async function readMultisig() {
  const account = await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda);
  return {
    timeLock: account.timeLock,
    threshold: account.threshold,
    staleTransactionIndex: BigInt(account.staleTransactionIndex.toString()),
  };
}

/** The saved proposal if it is still ours and open; otherwise a new one (index saved first). */
async function ensureProposal(): Promise<bigint> {
  const saved = state.timeLock?.transactionIndex;
  if (saved) {
    const index = BigInt(saved);
    const problems = await resumeCheck(index);
    if (problems.length === 0) return index;
    console.log(`not resuming proposal #${index}: ${problems.join("; ")}`);
  }
  const index = await nextTransactionIndex(connection, multisigPda);
  save({ seconds, transactionIndex: index.toString() });
  const instructions = buildSetTimeLockProposal({
    multisigPda,
    transactionIndex: index,
    creator: creator.publicKey,
    seconds,
    memo: `treasury-agent: members set the time lock to ${seconds} s`,
  });
  const signature = await sendInstructions(connection, creator, instructions);
  console.log(`config proposal #${index} ${explorerUrl("tx", signature)}`);
  return index;
}

async function resumeCheck(index: bigint): Promise<string[]> {
  const [transactionPda] = multisig.getTransactionPda({ multisigPda, index });
  const [proposalPda] = multisig.getProposalPda({ multisigPda, transactionIndex: index });
  const hasProposal = (await connection.getAccountInfo(proposalPda)) !== null;
  return timeLockResumeProblems({
    index,
    staleTransactionIndex: (await readMultisig()).staleTransactionIndex,
    transaction: await readConfigTransaction(connection, transactionPda),
    status: hasProposal ? await proposalStatus(connection, proposalPda) : null,
    multisigPda,
    seconds,
  });
}

/** Approves with as many member keys as the on-chain threshold still needs. */
async function collectApprovals(index: bigint): Promise<void> {
  const [proposalPda] = multisig.getProposalPda({ multisigPda, transactionIndex: index });
  const proposal = await multisig.accounts.Proposal.fromAccountAddress(connection, proposalPda);
  const needed = approversNeeded(
    (await readMultisig()).threshold,
    members.map((m) => m.publicKey),
    proposal.approved,
  );
  for (const key of needed) {
    const member = members.find((m) => m.publicKey.equals(key))!;
    await approve({ connection, multisigPda, transactionIndex: index, member });
  }
}

function save(next: NonNullable<DevnetState["timeLock"]>): void {
  state.timeLock = next;
  writeState(state);
}
