// Members set the multisig time lock to the policy's minTimeLockSeconds (plan d4b): member-1 creates
// a config proposal with one SetTimeLock action, members approve up to the on-chain threshold,
// member-1 executes. Resumable like add-spending-limit: the index is saved before the send, and only
// our own open, non-stale SetTimeLock proposal is ever approved. The agent key is never loaded.
// After it executes, every later proposal waits that long between approval and execution, and every
// proposal open at that moment becomes stale (re-propose it). It only ever raises the lock: the
// policy value is a minimum. With a time lock already above 0, the execute right after the
// approvals fails (TimeLockNotReleased): rerun once the lock has passed and it resumes the same
// proposal.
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
import {
  buildSetTimeLockProposal,
  setTimeLockAction,
  timeLockResumeProblems,
} from "../src/squads/time-lock.ts";
import { approve } from "../src/squads/vote.ts";

const connection = connect();
const genesisHash = await assertDevnet(connection); // before loading any key
const state: DevnetState = { ...readState(), genesisHash };
const multisigPda = new PublicKey(requireMultisig(state));
const seconds = loadPolicy("policy.json").minTimeLockSeconds;
if (seconds === 0) {
  console.log("policy.json sets no minimum time lock (0): nothing to do");
  clearSaved();
  process.exit(0);
}
setTimeLockAction(seconds); // validate before any state write or key load

const current = await readMultisig();
if (current.timeLock >= seconds) {
  console.log(
    `time lock is ${current.timeLock} s, at least the policy's ${seconds} s: nothing to do`,
  );
  clearSaved();
  process.exit(0);
}
await dropSavedFor(state.timeLock);

const members = [loadKeypair("member-1"), loadKeypair("member-2"), loadKeypair("member-3")];
const creator = members[0]!;
const transactionIndex = await ensureProposal();
await collectApprovals(transactionIndex);
const sig = await sendInstructions(connection, creator, [
  executeConfigInstruction({ multisigPda, transactionIndex, member: creator.publicKey }),
]);
console.log(`executed ${explorerUrl("tx", sig)}: time lock is now ${seconds} s`);
clearSaved();

/**
 * A saved proposal for another value: refuse while it is still open (members cancel it first),
 * forget it once it is closed, so an executed or rejected proposal never blocks later runs.
 */
async function dropSavedFor(saved: DevnetState["timeLock"]): Promise<void> {
  if (!saved || saved.seconds === seconds || !saved.transactionIndex) return;
  const index = BigInt(saved.transactionIndex);
  // Open = still our SetTimeLock, not stale, Active or Approved (Squads keeps a stale proposal's
  // status Active, and another proposal may sit at the index after a failed send).
  const open = (await resumeCheck(index, saved.seconds)).length === 0;
  if (open) {
    throw new Error(
      `open time-lock proposal #${index} is for ${saved.seconds} s, not ${seconds} s: ` +
        "members cancel or reject it first",
    );
  }
  clearSaved();
}

function clearSaved(): void {
  if (!state.timeLock) return;
  const { seconds: s, transactionIndex: i } = state.timeLock;
  if (i) console.log(`forgetting saved time-lock proposal #${i} (${s} s)`);
  delete state.timeLock;
  writeState(state);
}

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

async function resumeCheck(index: bigint, forSeconds = seconds): Promise<string[]> {
  const [transactionPda] = multisig.getTransactionPda({ multisigPda, index });
  const [proposalPda] = multisig.getProposalPda({ multisigPda, transactionIndex: index });
  const hasProposal = (await connection.getAccountInfo(proposalPda)) !== null;
  return timeLockResumeProblems({
    index,
    staleTransactionIndex: (await readMultisig()).staleTransactionIndex,
    transaction: await readConfigTransaction(connection, transactionPda),
    status: hasProposal ? await proposalStatus(connection, proposalPda) : null,
    multisigPda,
    seconds: forSeconds,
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
