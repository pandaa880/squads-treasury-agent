import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";
import { decodeTransferCheckedInstruction } from "@solana/spl-token";
import * as multisig from "@sqds/multisig";
import { buildVaultTransfer } from "../src/squads/transfer.ts";
import { proposeVaultTransaction } from "../src/squads/propose.ts";
import { sendInstructions } from "../src/solana/send.ts";
import { explorerUrl, loadKeypair } from "../src/config.ts";

const sendMock = vi.hoisted(() => vi.fn());
vi.mock("../src/solana/send.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/solana/send.ts")>();
  return {
    ...original,
    sendInstructions: (...args: unknown[]) => {
      if (sendMock.getMockImplementation() === undefined) {
        return (original.sendInstructions as (...a: unknown[]) => unknown)(...args);
      }
      return sendMock(...args);
    },
  };
});

const multisigPda = Keypair.generate().publicKey;
const [vault0] = multisig.getVaultPda({ multisigPda, index: 0 });
const [vault1] = multisig.getVaultPda({ multisigPda, index: 1 });
const mint = Keypair.generate().publicKey;

function input(overrides: Partial<Parameters<typeof buildVaultTransfer>[0]> = {}) {
  return {
    vault: vault0,
    mint,
    decimals: 6,
    destinationOwner: vault1,
    amount: 1_000n,
    allowedDestinations: [vault1],
    ...overrides,
  };
}

// Rules below have no coverage in test/transfer.test.ts, test/propose.test.ts, test/config.test.ts.
describe("buildVaultTransfer spec gaps", () => {
  it("refuses the native SOL mint sentinel (SOL is never moved as SPL)", () => {
    expect(() => buildVaultTransfer(input({ mint: PublicKey.default }))).toThrow();
  });

  it("encodes amounts beyond 2^53 exactly", () => {
    const amount = 9007199254740993n;
    const ix = buildVaultTransfer(input({ amount })).instructions[0]!;
    expect(decodeTransferCheckedInstruction(ix).data.amount).toBe(amount);
  });
});

function stubConnection(): Connection {
  return new Proxy(
    {},
    {
      get: (_t, prop) => () => Promise.reject(new Error(`unexpected RPC call: ${String(prop)}`)),
    },
  ) as Connection;
}

describe("proposeVaultTransaction spec", () => {
  const proposer = Keypair.generate();
  let chainIndex = 41n;

  function propose(extra: { vaultIndex?: number; vault?: PublicKey; memo?: string } = {}) {
    return proposeVaultTransaction({
      connection: stubConnection(),
      multisigPda,
      proposer,
      vaultIndex: extra.vaultIndex ?? 0,
      message: buildVaultTransfer(input({ vault: extra.vault ?? vault0 })),
      memo: extra.memo,
    });
  }

  beforeEach(() => {
    chainIndex = 41n;
    sendMock.mockReset();
    sendMock.mockImplementation(async () => "sig-1");
    vi.spyOn(multisig.accounts.Multisig, "fromAccountAddress").mockImplementation(
      async () => ({ transactionIndex: { toString: () => chainIndex.toString() } }) as never,
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    sendMock.mockReset();
  });

  it("creates vault transaction and proposal in ONE send, signed only by the proposer", async () => {
    await propose();
    expect(sendMock).toHaveBeenCalledTimes(1);
    const ixs = sendMock.mock.calls[0]![2] as TransactionInstruction[];
    expect(ixs.length).toBeGreaterThanOrEqual(2);
    expect(ixs.every((ix) => ix.programId.equals(multisig.PROGRAM_ID))).toBe(true);
    const signers = ixs.flatMap((ix) => ix.keys.filter((k) => k.isSigner));
    expect(signers.every((k) => k.pubkey.equals(proposer.publicKey))).toBe(true);
  });

  it("takes the index from chain (+1), derives the proposal PDA from it, and a rerun moves on", async () => {
    const a = await propose();
    const [expected] = multisig.getProposalPda({ multisigPda, transactionIndex: 42n });
    expect(a.transactionIndex).toBe(42n);
    expect(a.proposalPda.equals(expected)).toBe(true);
    chainIndex = 42n;
    expect((await propose()).transactionIndex).toBe(43n);
  });

  it("refuses a wrong-index or foreign-vault message before sending anything", async () => {
    const foreign = multisig.getVaultPda({
      multisigPda: Keypair.generate().publicKey,
      index: 0,
    })[0];
    await expect(propose({ vaultIndex: 1 })).rejects.toThrow();
    await expect(propose({ vault: foreign })).rejects.toThrow();
    expect(sendMock).not.toHaveBeenCalled();
  });
});

describe("sendInstructions spec", () => {
  it("throws when the confirmed transaction carries an error (no silent success)", async () => {
    const payer = Keypair.generate();
    const ix = SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: Keypair.generate().publicKey,
      lamports: 1,
    });
    const err = { InstructionError: [0, { Custom: 6004 }] };
    const status = { slot: 1, confirmations: 1, err, confirmationStatus: "confirmed" };
    const conn = {
      getLatestBlockhash: async () => ({
        blockhash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
        lastValidBlockHeight: 100,
      }),
      sendTransaction: async () => "sig",
      sendRawTransaction: async () => "sig",
      confirmTransaction: async () => ({ context: { slot: 1 }, value: { err } }),
      getSignatureStatuses: async () => ({ context: { slot: 1 }, value: [status] }),
      getSignatureStatus: async () => ({ context: { slot: 1 }, value: status }),
    } as unknown as Connection;
    await expect(sendInstructions(conn, payer, [ix])).rejects.toThrow();
  });
});

describe("config spec", () => {
  let dir = "";
  const saved = { ...process.env };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "spec-keys-"));
    process.env.KEYPAIR_DIR = dir;
  });
  afterEach(() => {
    process.env = { ...saved };
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("loadKeypair prints nothing on success", () => {
    const kp = Keypair.generate();
    writeFileSync(join(dir, "member-1.json"), JSON.stringify(Array.from(kp.secretKey)));
    const out: string[] = [];
    for (const m of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => out.push(a.join(" ")));
    }
    vi.spyOn(process.stdout, "write").mockImplementation((c: unknown) => !!out.push(String(c)));
    expect(loadKeypair("member-1").publicKey.equals(kp.publicKey)).toBe(true);
    expect(out).toEqual([]);
  });

  it.each([
    ["[11,22,33,44,55,66,77,88,99,111,222]", /11,\s*22,\s*33/],
    ["SECRETSECRETSECRET", /SECRETSECRET/],
  ])("a corrupt key file error does not echo the file contents (%s)", (body, leak) => {
    writeFileSync(join(dir, "member-2.json"), body);
    let message = "";
    try {
      loadKeypair("member-2");
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).not.toBe("");
    expect(message).not.toMatch(leak);
  });

  it("Explorer links use the configured cluster (default devnet)", () => {
    const sig = "5".repeat(88);
    expect(explorerUrl("tx", sig)).toContain(`/tx/${sig}`);
    expect(explorerUrl("tx", sig)).toContain("cluster=devnet");
    expect(explorerUrl("address", vault0.toBase58())).toContain("cluster=devnet");
  });
});
