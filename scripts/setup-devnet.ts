// One-shot, idempotent devnet setup: fund keys, create the multisig, test mints and vault balances.
import * as multisig from "@sqds/multisig";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { assertDevnet } from "../src/solana/cluster.ts";
import { connect, explorerUrl, loadKeypair } from "../src/config.ts";
import { readState, writeState, type DevnetState, type TestMint } from "../src/devnet-state.ts";
import { sendInstructions } from "../src/solana/send.ts";
import { memberAll, memberInitiateOnly } from "../src/squads/permissions.ts";

const THRESHOLD = 2;
const TOP_UP_LAMPORTS = 200_000_000n; // 0.2 SOL
const MIN_LAMPORTS = 100_000_000n; // 0.1 SOL

// Test mints stand in for mainnet tokens; CoinGecko prices come from `standsFor`.
const TEST_MINTS: {
  symbol: TestMint["symbol"];
  decimals: number;
  standsFor: string;
  initialWhole: bigint;
  /** Minted into the reserve (vault 1) so the runway remedy has a source. */
  reserveWhole: bigint;
}[] = [
  { symbol: "tUSDC", decimals: 6, standsFor: "USDC", initialWhole: 50_000n, reserveWhole: 40_000n },
  { symbol: "tJUP", decimals: 6, standsFor: "JUP", initialWhole: 400_000n, reserveWhole: 0n },
  {
    symbol: "tBONK",
    decimals: 5,
    standsFor: "BONK",
    initialWhole: 2_000_000_000n,
    reserveWhole: 0n,
  },
];

const connection = connect();
await assertDevnet(connection); // before loading any key
const creator = loadKeypair("creator");
const members = [loadKeypair("member-1"), loadKeypair("member-2"), loadKeypair("member-3")];
const proposer = loadKeypair("proposer");
const state = readState();

await fundSigners();
const multisigPda = await ensureMultisig(state);
await ensureMints(state, multisigPda);
console.log("done. state in .devnet/state.json");

async function fundSigners(): Promise<void> {
  for (const key of [...members, proposer]) {
    const balance = BigInt(await connection.getBalance(key.publicKey));
    if (balance >= MIN_LAMPORTS) continue;
    const ix = SystemProgram.transfer({
      fromPubkey: creator.publicKey,
      toPubkey: key.publicKey,
      lamports: TOP_UP_LAMPORTS,
    });
    await sendInstructions(connection, creator, [ix]);
    console.log(`funded ${key.publicKey.toBase58()}`);
  }
}

async function ensureMultisig(s: DevnetState): Promise<PublicKey> {
  if (s.multisigPda) return new PublicKey(s.multisigPda);
  const createKey = Keypair.generate();
  const [pda] = multisig.getMultisigPda({ createKey: createKey.publicKey });
  const [programConfigPda] = multisig.getProgramConfigPda({});
  const programConfig = await multisig.accounts.ProgramConfig.fromAccountAddress(
    connection,
    programConfigPda,
  );
  const ix = multisig.instructions.multisigCreateV2({
    treasury: programConfig.treasury,
    creator: creator.publicKey,
    multisigPda: pda,
    configAuthority: null,
    threshold: THRESHOLD,
    members: [
      ...members.map((m) => memberAll(m.publicKey)),
      memberInitiateOnly(proposer.publicKey),
    ],
    timeLock: 0,
    createKey: createKey.publicKey,
    // Proposal rent can be reclaimed back to the proposer that paid it (ADR 0001).
    rentCollector: proposer.publicKey,
  });
  const sig = await sendInstructions(connection, creator, [ix], { extraSigners: [createKey] });
  writeState({ ...s, multisigPda: pda.toBase58() });
  s.multisigPda = pda.toBase58();
  console.log(`multisig ${explorerUrl("address", pda.toBase58())}\n  tx ${explorerUrl("tx", sig)}`);
  return pda;
}

async function ensureMints(s: DevnetState, msPda: PublicKey): Promise<void> {
  const [vault0] = multisig.getVaultPda({ multisigPda: msPda, index: 0 });
  const [vault1] = multisig.getVaultPda({ multisigPda: msPda, index: 1 });
  for (const spec of TEST_MINTS) {
    const mint = await ensureMint(s, spec);
    const ata0 = await getOrCreateAssociatedTokenAccount(connection, creator, mint, vault0, true);
    const ata1 = await getOrCreateAssociatedTokenAccount(connection, creator, mint, vault1, true);
    const unit = 10n ** BigInt(spec.decimals);
    // Already funded once (even if everything has since moved to vault 1): don't mint again.
    if (ata0.amount + ata1.amount === 0n) {
      await mintTo(connection, creator, mint, ata0.address, creator, spec.initialWhole * unit);
      console.log(`${spec.symbol} (${spec.standsFor}): ${spec.initialWhole} into vault 0`);
    }
    // Reserve funding happens once: not recorded in the state file (reruns after the reserve was
    // spent don't mint again) AND vault 1 holds none yet (a lost state file doesn't double-mint).
    const recorded = s.reserveFunded?.includes(spec.symbol) ?? false;
    if (spec.reserveWhole > 0n && !recorded && ata1.amount === 0n) {
      await mintTo(connection, creator, mint, ata1.address, creator, spec.reserveWhole * unit);
      s.reserveFunded = [...(s.reserveFunded ?? []), spec.symbol];
      writeState(s);
      console.log(`${spec.symbol} (${spec.standsFor}): ${spec.reserveWhole} into vault 1`);
    }
  }
  console.log(`vault 0 ${vault0.toBase58()}\nvault 1 ${vault1.toBase58()}`);
}

/** Reuses a saved mint, or creates one and saves it at once so a later failure cannot orphan it. */
async function ensureMint(s: DevnetState, spec: (typeof TEST_MINTS)[number]): Promise<PublicKey> {
  const saved = s.mints.find((m) => m.symbol === spec.symbol);
  if (saved) return new PublicKey(saved.mint);
  const mint = await createMint(connection, creator, creator.publicKey, null, spec.decimals);
  s.mints.push({
    symbol: spec.symbol,
    mint: mint.toBase58(),
    decimals: spec.decimals,
    standsFor: spec.standsFor,
  });
  writeState(s);
  console.log(`${spec.symbol} mint ${mint.toBase58()}`);
  return mint;
}
