// Devnet proof of what the agent key (Initiate only) can and cannot do. Each step prints
// "allowed" or "refused"; the script fails if any result differs from ADR 0001.
import * as multisig from "@sqds/multisig";
import { PublicKey } from "@solana/web3.js";
import { assertDevnet } from "../src/solana/cluster.ts";
import { connect, loadKeypair } from "../src/config.ts";
import { findMint, readState, requireMultisig } from "../src/devnet-state.ts";
import { sendInstructions } from "../src/solana/send.ts";
import { nextTransactionIndex, proposeVaultTransaction } from "../src/squads/propose.ts";
import { readTimeLock } from "../src/squads/read.ts";
import { buildVaultTransfer } from "../src/squads/transfer.ts";
import { approve, cancel, closeAccounts, execute, reject } from "../src/squads/vote.ts";

const connection = connect();
await assertDevnet(connection); // before loading any key
const state = readState();
const multisigPda = new PublicKey(requireMultisig(state));
const agent = loadKeypair("proposer");
const [m1, m2] = [loadKeypair("member-1"), loadKeypair("member-2")];
const [vault0] = multisig.getVaultPda({ multisigPda, index: 0 });
const [vault1] = multisig.getVaultPda({ multisigPda, index: 1 });
const token = findMint(state, "tUSDC");
let failures = 0;

/** "refused" only counts when the Squads program says Unauthorized (6004 = 0x1774). */
async function expect(step: string, wanted: "allowed" | "refused", action: () => Promise<unknown>) {
  const got = await action().then(
    () => "allowed",
    (e: Error) =>
      /Unauthorized|0x1774|6004/.test(e.message) ? "refused" : `error: ${e.message.slice(0, 120)}`,
  );
  const ok = got === wanted;
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${step}: ${got} (expected ${wanted})`);
}

const message = buildVaultTransfer({
  vault: vault0,
  mint: new PublicKey(token.mint),
  decimals: token.decimals,
  destinationOwner: vault1,
  amount: 1n * 10n ** BigInt(token.decimals),
  allowedDestinations: [vault1],
});
const { transactionIndex } = await proposeVaultTransaction({
  connection,
  multisigPda,
  proposer: agent,
  vaultIndex: 0,
  message,
  memo: "agent-limits proof",
});
console.log(`proposal #${transactionIndex} created by the agent key`);
const on = (member: typeof agent) => ({ connection, multisigPda, transactionIndex, member });

await expect("agent rejects its proposal", "refused", () => reject(on(agent)));
await expect("agent approves", "refused", () => approve(on(agent)));
await approve(on(m1));
await approve(on(m2));
await expect("agent cancels the approved proposal", "refused", () => cancel(on(agent)));
await expect("agent executes", "refused", () => execute(on(agent)));
// Members can execute only after the multisig's time lock (counted from approval).
const timeLock = (await readTimeLock(connection, multisigPda)).seconds;
if (timeLock > 0) {
  console.log(`waiting ${timeLock} s for the time lock before members execute`);
  await new Promise((done) => setTimeout(done, (timeLock + 3) * 1000));
}
await execute(on(m1));
await expect("agent closes the executed proposal (rent to collector)", "allowed", () =>
  closeAccounts({
    connection,
    multisigPda,
    transactionIndex,
    payer: agent,
    rentCollector: agent.publicKey,
  }),
);

// A config proposal that changes nothing (sets the current time lock). Members reject it anyway.
const configIndex = await nextTransactionIndex(connection, multisigPda);
const createConfig = multisig.instructions.configTransactionCreate({
  multisigPda,
  transactionIndex: configIndex,
  creator: agent.publicKey,
  actions: [{ __kind: "SetTimeLock", newTimeLock: timeLock }],
  memo: "agent-limits proof: config proposal",
});
const createConfigProposal = multisig.instructions.proposalCreate({
  multisigPda,
  transactionIndex: configIndex,
  creator: agent.publicKey,
});
await expect("agent creates a config-change proposal", "allowed", () =>
  sendInstructions(connection, agent, [createConfig, createConfigProposal]),
);
await reject({ connection, multisigPda, transactionIndex: configIndex, member: m1 });
await reject({ connection, multisigPda, transactionIndex: configIndex, member: m2 });
console.log(`config proposal #${configIndex} rejected by members`);

if (failures > 0) {
  console.log(`${failures} result(s) differ from ADR 0001`);
  process.exitCode = 1;
}
