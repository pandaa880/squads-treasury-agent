// One unattended agent run on devnet: read, evaluate, review, explain, act within limits, write
// site/report.json + site/index.html, notify. Usage: pnpm run:agent [--dry-run]
// --dry-run builds and prints every action and sends nothing on chain (Telegram still notifies).
import * as multisig from "@sqds/multisig";
import { PublicKey, TransactionMessage } from "@solana/web3.js";
import { coinGeckoFromEnv } from "../src/coingecko/client.ts";
import { connect, explorerUrl, loadProposerKeypair } from "../src/config.ts";
import { readState, requireMultisig } from "../src/devnet-state.ts";
import { llmFromEnv } from "../src/llm/client.ts";
import { formatRunMessage } from "../src/notify/message.ts";
import { notify } from "../src/notify/telegram.ts";
import { loadPolicy } from "../src/policy/load.ts";
import type { Transfer } from "../src/policy/types.ts";
import { pricingFromSnapshot } from "../src/review/pricing.ts";
import { rpcReader } from "../src/review/reader.ts";
import { reviewPendingProposals } from "../src/review/review.ts";
import { readOpenTransferKeys } from "../src/runner/idempotency.ts";
import { writeRunReport } from "../src/runner/report.ts";
import { runAgent } from "../src/runner/run.ts";
import { assertDevnet, readClusterTime } from "../src/solana/cluster.ts";
import { proposeVaultTransaction } from "../src/squads/propose.ts";
import { readSpendingLimit, useSpendingLimit } from "../src/squads/spending-limit.ts";
import { readTimeLock } from "../src/squads/read.ts";
import { buildVaultTransfer } from "../src/squads/transfer.ts";
import { MAINNET_PRICE_MINTS } from "../src/treasury/price-mints.ts";
import { takeSnapshot } from "../src/treasury/snapshot.ts";

const dryRun = process.argv.includes("--dry-run");

try {
  process.exitCode = await main();
} catch (error) {
  // Setup failed (policy, state, RPC URL…): still tell the members, then fail the job.
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`run failed: ${message}`);
  await notify(`Squads Treasury Agent run failed before evaluating the policy: ${message}`).catch(
    (notifyError: unknown) => console.error(`notify failed: ${(notifyError as Error).message}`),
  );
  process.exitCode = 1;
}

function llmOrNull() {
  try {
    return llmFromEnv();
  } catch {
    return null; // not configured: the template explains
  }
}

async function main(): Promise<0 | 1> {
  const policy = loadPolicy(process.env.POLICY_PATH || "policy.json");
  const state = readState();
  const multisigPda = new PublicKey(requireMultisig(state));
  const connection = connect();
  const read = rpcReader(connection);
  const vaultIndexes = [policy.vaults.operating, policy.vaults.reserve];
  const vault = (index: number) => multisig.getVaultPda({ multisigPda, index })[0];
  const tokens = state.mints.map((m) => {
    const priceMint = MAINNET_PRICE_MINTS[m.standsFor];
    if (!priceMint) throw new Error(`no mainnet price mint for ${m.standsFor}`);
    return { symbol: m.symbol, mint: m.mint, priceMint };
  });

  /** The agent key, loaded lazily: a dry run without it still works (routes then assume proposals). */
  let agentKey: ReturnType<typeof loadProposerKeypair> | null | undefined;
  function agent() {
    if (agentKey === undefined) {
      try {
        agentKey = loadProposerKeypair();
      } catch (error) {
        if (!dryRun) throw error;
        console.log("No proposer key: the dry run assumes every transfer goes to a proposal.");
        agentKey = null;
      }
    }
    return agentKey;
  }

  function requireAgent() {
    const key = agent();
    if (!key) throw new Error("no proposer key");
    return key;
  }

  async function propose(transfer: Transfer, memo: string) {
    const message: TransactionMessage = buildVaultTransfer({
      vault: vault(transfer.fromVault),
      mint: new PublicKey(transfer.mint),
      decimals: transfer.decimals,
      destinationOwner: vault(transfer.toVault),
      amount: transfer.amount,
      allowedDestinations: vaultIndexes.map(vault),
    });
    const ref = await proposeVaultTransaction({
      connection,
      multisigPda,
      proposer: requireAgent(),
      vaultIndex: transfer.fromVault,
      message,
      memo,
    });
    return { index: ref.transactionIndex, signature: ref.signature };
  }

  const outcome = await runAgent(
    {
      now: () => new Date(),
      policy,
      multisigLabel: "Demo treasury (devnet)",
      standsFor: new Map(state.mints.map((m) => [m.symbol, m.standsFor])),
      readSnapshot: () =>
        takeSnapshot({ connection, client: coinGeckoFromEnv(), multisigPda, vaultIndexes, tokens }),
      readTimeLock: () => readTimeLock(connection, multisigPda),
      review: async (reviewPolicy, snapshot) =>
        (
          await reviewPendingProposals({
            read,
            multisigPda,
            policy: reviewPolicy,
            pricing: pricingFromSnapshot(snapshot),
          })
        ).reviews,
      llm: llmOrNull(),
      readOpenKeys: () => readOpenTransferKeys(read, multisigPda, vaultIndexes),
      readSpendingLimit: async () =>
        state.spendingLimit
          ? readSpendingLimit(connection, new PublicKey(state.spendingLimit.address))
          : null,
      routeContext: async () => {
        // Cluster clock (what the program sees); unavailable → no period reset assumed (strictest).
        const nowSeconds = (await readClusterTime(connection)) ?? 0n;
        return { multisigPda, agent: agent()?.publicKey ?? PublicKey.default, nowSeconds };
      },
      assertCanSend: async () => {
        await assertDevnet(connection);
        requireAgent();
      },
      sender: {
        propose,
        spend: (transfer, limit, memo) =>
          useSpendingLimit({
            connection,
            agentKey: requireAgent(),
            multisigPda,
            limit,
            transfer,
            memo,
          }),
      },
      links: {
        tx: (signature) => explorerUrl("tx", signature),
        proposal: (index) =>
          explorerUrl(
            "address",
            multisig.getProposalPda({ multisigPda, transactionIndex: index })[0].toBase58(),
          ),
      },
      writeReport: (report) => writeRunReport(report),
      sendMessage: async (report, problems) => {
        const reportUrl = process.env.REPORT_URL || undefined;
        await notify(formatRunMessage(report, { problems, reportUrl }));
      },
      log: (line) => console.log(line),
    },
    { dryRun },
  );

  for (const a of outcome.actions) {
    const ref = "index" in a ? ` #${a.index}` : "";
    console.log(`${a.kind}${ref}: ${a.key}${"route" in a ? ` (${a.route})` : ""}`);
  }
  for (const p of outcome.problems) console.log(`problem: ${p}`);
  console.log(
    `wrote site/report.json and site/index.html${dryRun ? " (dry run: nothing sent)" : ""}`,
  );
  return outcome.exitCode;
}
