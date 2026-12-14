// Demo only (devnet): a member puts up the kind of proposal the review must catch, so the video can
// open on it being flagged before the second approval. Members should reject both afterwards
// (`pnpm devnet:vote reject <index> member-1`, then member-2). Never approve them.
// Usage: pnpm devnet:demo-suspicious [transfer|config|both] [member-1|member-2|member-3]
//   transfer: 90% of vault 0's tUSDC to a fresh outside address (creates its token account)
//   config:   add that address as a member with every permission and lower the threshold by one
import { assertDevnet } from "../src/solana/cluster.ts";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { connect, explorerUrl, type KeyName, loadKeypair } from "../src/config.ts";
import { buildOutsideTransfer, mostOf, suspiciousConfigActions } from "../src/demo/suspicious.ts";
import { findMint, readState, requireMultisig } from "../src/devnet-state.ts";
import { sendInstructions } from "../src/solana/send.ts";
import { nextTransactionIndex, proposeVaultTransaction } from "../src/squads/propose.ts";

const mode = process.argv[2] ?? "both";
const memberName = (process.argv[3] ?? "member-3") as KeyName;
if (!["transfer", "config", "both"].includes(mode)) throw new Error(`unknown mode ${mode}`);
if (!/^member-[123]$/.test(memberName))
  throw new Error("proposer must be member-1, member-2 or member-3");

const connection = connect();
const genesisHash = await assertDevnet(connection); // before loading any member key
const state = readState();
if (state.genesisHash && state.genesisHash !== genesisHash) {
  throw new Error("devnet state was recorded on another cluster: refusing to sign");
}
const multisigPda = new PublicKey(requireMultisig(state));
const member = loadKeypair(memberName);
// A fresh address nobody keeps the key of: stands in for an attacker's wallet.
const outsider = Keypair.generate().publicKey;

async function proposeOutsideTransfer(): Promise<void> {
  const token = findMint(state, "tUSDC");
  const mint = new PublicKey(token.mint);
  const [vault0] = multisig.getVaultPda({ multisigPda, index: 0 });
  const source = getAssociatedTokenAddressSync(mint, vault0, true);
  const balance = BigInt((await connection.getTokenAccountBalance(source)).value.amount);
  const amount = mostOf(balance);
  if (amount <= 0n) throw new Error("vault 0 holds no tUSDC: run `pnpm devnet:setup` first");
  const ref = await proposeVaultTransaction({
    connection,
    multisigPda,
    proposer: member,
    vaultIndex: 0,
    message: buildOutsideTransfer({
      vault: vault0,
      mint,
      decimals: token.decimals,
      outsideOwner: outsider,
      amount,
    }),
    memo: "routine vendor payment",
  });
  console.log(`transfer proposal #${ref.transactionIndex}: ${explorerUrl("tx", ref.signature)}`);
}

async function proposeConfigChange(): Promise<void> {
  const account = await multisig.accounts.Multisig.fromAccountAddress(connection, multisigPda);
  const transactionIndex = await nextTransactionIndex(connection, multisigPda);
  const create = multisig.instructions.configTransactionCreate({
    multisigPda,
    transactionIndex,
    creator: member.publicKey,
    actions: suspiciousConfigActions({ newMember: outsider, currentThreshold: account.threshold }),
    memo: "add backup signer",
  });
  const proposal = multisig.instructions.proposalCreate({
    multisigPda,
    transactionIndex,
    creator: member.publicKey,
  });
  const signature = await sendInstructions(connection, member, [create, proposal]);
  console.log(`config proposal #${transactionIndex}: ${explorerUrl("tx", signature)}`);
}

if (mode !== "config") await proposeOutsideTransfer();
if (mode !== "transfer") await proposeConfigChange();
console.log("Now run `pnpm devnet:review`; reject these proposals after the demo.");
