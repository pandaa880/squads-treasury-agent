// Members add the agent's spending limit (ADR 0001, option B): member-1 proposes a config
// transaction, members approve up to the on-chain threshold, member-1 executes. The agent key only
// spends later. Resumable: the createKey and proposal index are saved before anything is sent, so a
// rerun finishes the same proposal and can never create a second limit.
// With a time lock above 0, execution right after the approvals fails (TimeLockNotReleased): rerun
// once the lock has passed and it resumes and executes the same proposal.
// Usage: node scripts/add-spending-limit.ts [capWholeTokens]   (tUSDC, reserve vault 1 → operating vault 0)
import * as multisig from "@sqds/multisig";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getMint } from "@solana/spl-token";
import { connect, explorerUrl, loadKeypair } from "../src/config.ts";
import {
  findMint,
  readState,
  requireMultisig,
  writeState,
  type DevnetState,
  type SpendingLimitRef,
} from "../src/devnet-state.ts";
import { formatUnits, parseUnits } from "../src/money/index.ts";
import { assertDevnet } from "../src/solana/cluster.ts";
import { sendInstructions } from "../src/solana/send.ts";
import { nextTransactionIndex, proposalStatus } from "../src/squads/propose.ts";
import {
  approversNeeded,
  buildAddSpendingLimitProposal,
  executeConfigInstruction,
  limitMismatches,
  readConfigTransaction,
  readSpendingLimit,
  resumeProblems,
  type SpendingLimitConfig,
} from "../src/squads/spending-limit.ts";
import { approve } from "../src/squads/vote.ts";

// The routine move the limit covers: runway top-ups, stablecoin from the reserve to operating.
const SYMBOL = "tUSDC";
const FROM_VAULT = 1; // reserve
const TO_VAULT = 0; // operating
// TODO(user): confirm the default daily cap (2,000 tUSDC per day).
const DEFAULT_CAP_WHOLE = "2000";

const connection = connect();
const genesisHash = await assertDevnet(connection); // before loading or using any key
const state: DevnetState = { ...readState(), genesisHash };
const multisigPda = new PublicKey(requireMultisig(state));
const mint = new PublicKey(findMint(state, SYMBOL).mint);
const { decimals } = await getMint(connection, mint); // decimals from the chain (invariant 8)
const cap = parseUnits(process.argv[2] ?? DEFAULT_CAP_WHOLE, decimals);
const members = [loadKeypair("member-1"), loadKeypair("member-2"), loadKeypair("member-3")];
const creator = members[0]!;
const agent = loadKeypair("proposer").publicKey;

const ref = savedOrNewRef(state.spendingLimit);
const config: SpendingLimitConfig = {
  multisigPda,
  createKey: new PublicKey(ref.createKey),
  vaultIndex: FROM_VAULT,
  destinationVaultIndex: TO_VAULT,
  mint,
  amount: cap,
  agent,
};
const spendingLimitPda = new PublicKey(ref.address);

const existing = await readSpendingLimit(connection, spendingLimitPda);
if (existing) {
  const mismatches = limitMismatches(existing, config);
  if (mismatches.length > 0) {
    throw new Error(
      `on-chain limit differs (${mismatches.join(", ")}): change it through a members' vote`,
    );
  }
  console.log(`spending limit already set: ${explorerUrl("address", ref.address)}`);
  process.exit(0);
}

const transactionIndex = await ensureProposal();
await collectApprovals(transactionIndex);
const sig = await sendInstructions(connection, creator, [
  executeConfigInstruction({
    multisigPda,
    transactionIndex,
    member: creator.publicKey,
    spendingLimitPda,
  }),
]);
console.log(`executed ${explorerUrl("tx", sig)}`);
console.log(
  `spending limit ${explorerUrl("address", ref.address)}: ` +
    `${formatUnits(cap, decimals)} ${SYMBOL}/day, vault ${FROM_VAULT} -> vault ${TO_VAULT}`,
);

/** Reuses the saved createKey (same limit address) or saves a fresh one before any send. */
function savedOrNewRef(saved: SpendingLimitRef | undefined): SpendingLimitRef {
  if (saved) {
    if (saved.cap !== cap.toString()) {
      throw new Error(
        `the saved limit has cap ${saved.cap} base units, not ${cap}: ` +
          "a different cap needs a members' vote on the existing limit",
      );
    }
    return saved;
  }
  const createKey = Keypair.generate().publicKey;
  const [address] = multisig.getSpendingLimitPda({ multisigPda, createKey });
  const fresh: SpendingLimitRef = {
    createKey: createKey.toBase58(),
    address: address.toBase58(),
    symbol: SYMBOL,
    vaultIndex: FROM_VAULT,
    destinationVaultIndex: TO_VAULT,
    cap: cap.toString(),
  };
  save(fresh);
  return fresh;
}

/** The saved config proposal if it exists on-chain; otherwise a new one (index saved first). */
async function ensureProposal(): Promise<bigint> {
  if (ref.transactionIndex) {
    const index = BigInt(ref.transactionIndex);
    const problems = await resumeCheck(index);
    if (problems.length === 0) return index;
    console.log(`not resuming proposal #${index}: ${problems.join("; ")}`);
  }
  const index = await nextTransactionIndex(connection, multisigPda);
  ref.transactionIndex = index.toString();
  save(ref);
  const { instructions } = buildAddSpendingLimitProposal({
    multisigPda,
    transactionIndex: index,
    creator: creator.publicKey,
    limit: config,
    memo: `treasury-agent: agent may move up to ${formatUnits(cap, decimals)} ${SYMBOL}/day vault ${FROM_VAULT} -> vault ${TO_VAULT}`,
  });
  const signature = await sendInstructions(connection, creator, instructions);
  console.log(`config proposal #${index} ${explorerUrl("tx", signature)}`);
  return index;
}

/**
 * Problems with resuming the saved proposal (empty = resume). The index is saved before the send,
 * so if that send failed another proposal (e.g. an agent vault transfer) may now sit at it: members
 * must only ever approve our own AddSpendingLimit config transaction, not stale, still open.
 */
async function resumeCheck(index: bigint): Promise<string[]> {
  const account = await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda);
  const [transactionPda] = multisig.getTransactionPda({ multisigPda, index });
  const [proposalPda] = multisig.getProposalPda({ multisigPda, transactionIndex: index });
  const hasProposal = (await connection.getAccountInfo(proposalPda)) !== null;
  return resumeProblems({
    index,
    staleTransactionIndex: BigInt(account.staleTransactionIndex.toString()),
    transaction: await readConfigTransaction(connection, transactionPda),
    status: hasProposal ? await proposalStatus(connection, proposalPda) : null,
    expected: config,
  });
}

/** Approves with as many member keys as the on-chain threshold still needs. */
async function collectApprovals(index: bigint): Promise<void> {
  const account = await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda);
  const [proposalPda] = multisig.getProposalPda({ multisigPda, transactionIndex: index });
  const proposal = await multisig.accounts.Proposal.fromAccountAddress(connection, proposalPda);
  const needed = approversNeeded(
    account.threshold,
    members.map((m) => m.publicKey),
    proposal.approved,
  );
  for (const key of needed) {
    const member = members.find((m) => m.publicKey.equals(key))!;
    await approve({ connection, multisigPda, transactionIndex: index, member });
  }
}

function save(next: SpendingLimitRef): void {
  state.spendingLimit = next;
  writeState(state);
}
