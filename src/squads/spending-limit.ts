/**
 * Capped autonomy (ADR 0001, option B): members add a Squads spending limit by threshold vote; the
 * agent key may then move up to the cap per period between the multisig's own vaults, alone.
 * Everything else stays a proposal. The cap is enforced by the Squads program, not by this code.
 */
import * as multisig from "@sqds/multisig";
import type { Connection, Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { sendInstructions } from "../solana/send.ts";
import { nextTransactionIndex, type ProposalRef } from "./propose.ts";

const { Period } = multisig.types;
type ConfigAction = multisig.types.ConfigAction;
type SpendingLimitAccount = multisig.accounts.SpendingLimit;

/** The SDK takes amounts as JS numbers (beet `bignum`): only integers it holds exactly pass. */
const MAX_SDK_AMOUNT = BigInt(Number.MAX_SAFE_INTEGER);
const DAY_SECONDS = 86_400n;

/** Reset length per period, as in the Squads v4 program (`Period::to_seconds`); null = never. */
const PERIOD_SECONDS = {
  OneTime: null,
  Day: DAY_SECONDS,
  Week: 7n * DAY_SECONDS,
  Month: 30n * DAY_SECONDS,
} as const;

export type PeriodName = keyof typeof PERIOD_SECONDS;

/** The minimal transfer the router needs; the policy engine's transfer remedy satisfies it. */
export type TransferIntent = {
  mint: string;
  decimals: number;
  /** Base units. */
  amount: bigint;
  fromVault: number;
  toVault: number;
};

/** What the members vote to allow: one mint, one source vault, one destination vault, per day. */
export type SpendingLimitConfig = {
  multisigPda: PublicKey;
  /** Any fresh public key; it only seeds the spending limit's address. */
  createKey: PublicKey;
  vaultIndex: number;
  destinationVaultIndex: number;
  mint: PublicKey;
  /** Cap per day, base units. */
  amount: bigint;
  agent: PublicKey;
};

/** The on-chain SpendingLimit account, with amounts as `bigint`. */
export type SpendingLimitState = {
  address: PublicKey;
  multisig: PublicKey;
  vaultIndex: number;
  mint: PublicKey;
  /** Cap per period, base units. */
  amount: bigint;
  /** Left in the current period as last written on-chain (before any pending reset). */
  remainingAmount: bigint;
  /** Unix seconds. */
  lastReset: bigint;
  period: PeriodName;
  members: PublicKey[];
  /** Owners of allowed destination token accounts; empty = any destination (we never use that). */
  destinations: PublicKey[];
};

export type ProposalReason =
  | "no_limit"
  | "transfers_blocked"
  | "invalid_amount"
  | "wrong_multisig"
  | "agent_not_member"
  | "wrong_mint"
  | "wrong_vault"
  | "destination_not_allowed"
  | "over_cap";

export type RouteDecision =
  | { route: "spending_limit" }
  | { route: "proposal"; reason: ProposalReason };

export type RouteContext = {
  multisigPda: PublicKey;
  agent: PublicKey;
  /** Cluster time (unix seconds), to apply the period reset like the program does. */
  nowSeconds: bigint;
  /** The policy plan's flag for missing or stale data (invariant 5). */
  transfersBlocked: boolean;
};

function vaultPda(multisigPda: PublicKey, index: number): PublicKey {
  return multisig.getVaultPda({ multisigPda, index })[0];
}

/** The `AddSpendingLimit` config action. Pure. */
export function addSpendingLimitAction(config: SpendingLimitConfig): ConfigAction {
  if (config.amount <= 0n || config.amount > MAX_SDK_AMOUNT) {
    throw new Error("cap must be 1..Number.MAX_SAFE_INTEGER base units");
  }
  if (config.vaultIndex === config.destinationVaultIndex) {
    throw new Error("destination vault must differ from the source vault");
  }
  return {
    __kind: "AddSpendingLimit",
    createKey: config.createKey,
    vaultIndex: config.vaultIndex,
    mint: config.mint,
    amount: Number(config.amount), // exact: checked above
    period: Period.Day,
    members: [config.agent],
    destinations: [vaultPda(config.multisigPda, config.destinationVaultIndex)],
  };
}

/**
 * Config transaction + proposal in one transaction (as for vault transfers, never one without the
 * other). Pure: the caller supplies the next transaction index.
 */
export function buildAddSpendingLimitProposal(args: {
  multisigPda: PublicKey;
  transactionIndex: bigint;
  creator: PublicKey;
  limit: SpendingLimitConfig;
  memo?: string;
}): { instructions: TransactionInstruction[]; spendingLimitPda: PublicKey } {
  const { multisigPda, transactionIndex, creator } = args;
  const create = multisig.instructions.configTransactionCreate({
    multisigPda,
    transactionIndex,
    creator,
    actions: [addSpendingLimitAction(args.limit)],
    memo: args.memo,
  });
  const proposal = multisig.instructions.proposalCreate({ multisigPda, transactionIndex, creator });
  const [spendingLimitPda] = multisig.getSpendingLimitPda({
    multisigPda,
    createKey: args.limit.createKey,
  });
  return { instructions: [create, proposal], spendingLimitPda };
}

/** Proposes the spending limit; the creator is a member with at least Initiate permission. */
export async function proposeAddSpendingLimit(args: {
  connection: Connection;
  creator: Keypair;
  limit: SpendingLimitConfig;
  memo?: string;
}): Promise<ProposalRef & { spendingLimitPda: PublicKey }> {
  const { connection, creator, limit } = args;
  const multisigPda = limit.multisigPda;
  const transactionIndex = await nextTransactionIndex(connection, multisigPda);
  const { instructions, spendingLimitPda } = buildAddSpendingLimitProposal({
    multisigPda,
    transactionIndex,
    creator: creator.publicKey,
    limit,
    memo: args.memo,
  });
  const signature = await sendInstructions(connection, creator, instructions);
  const [proposalPda] = multisig.getProposalPda({ multisigPda, transactionIndex });
  return { multisigPda, transactionIndex, proposalPda, signature, spendingLimitPda };
}

/**
 * Executes an approved config transaction that adds a spending limit. Needs a member with Execute
 * permission (a human); that member also pays the new account's rent.
 */
export function executeConfigInstruction(args: {
  multisigPda: PublicKey;
  transactionIndex: bigint;
  member: PublicKey;
  spendingLimitPda: PublicKey;
}): TransactionInstruction {
  return multisig.instructions.configTransactionExecute({
    multisigPda: args.multisigPda,
    transactionIndex: args.transactionIndex,
    member: args.member,
    rentPayer: args.member,
    spendingLimits: [args.spendingLimitPda],
  });
}

export function toSpendingLimitState(
  address: PublicKey,
  account: SpendingLimitAccount,
): SpendingLimitState {
  return {
    address,
    multisig: account.multisig,
    vaultIndex: account.vaultIndex,
    mint: account.mint,
    amount: BigInt(account.amount.toString()),
    remainingAmount: BigInt(account.remainingAmount.toString()),
    lastReset: BigInt(account.lastReset.toString()),
    period: Period[account.period] as PeriodName,
    members: account.members,
    destinations: account.destinations,
  };
}

/** Reads the SpendingLimit account; null if it does not exist (not added, or removed). */
export async function readSpendingLimit(
  connection: Connection,
  address: PublicKey,
): Promise<SpendingLimitState | null> {
  const info = await connection.getAccountInfo(address);
  if (!info) return null;
  const [account] = multisig.accounts.SpendingLimit.fromAccountInfo(info);
  return toSpendingLimitState(address, account);
}

/**
 * What the agent may spend at `nowSeconds`. Mirrors the program: once strictly more than one
 * period has passed since `lastReset`, the remaining amount is back to the full cap.
 */
export function availableNow(limit: SpendingLimitState, nowSeconds: bigint): bigint {
  const period = PERIOD_SECONDS[limit.period];
  if (period !== null && nowSeconds - limit.lastReset > period) return limit.amount;
  return limit.remainingAmount;
}

/**
 * Pure routing: the spending limit only when the Squads program would accept the move; otherwise a
 * proposal for the human threshold. The on-chain limit defines the routine flow (mint, direction,
 * destination), so a move it doesn't cover is never routed to it.
 */
export function chooseRoute(
  transfer: TransferIntent,
  limit: SpendingLimitState | null,
  ctx: RouteContext,
): RouteDecision {
  const reason = proposalReason(transfer, limit, ctx);
  return reason ? { route: "proposal", reason } : { route: "spending_limit" };
}

function proposalReason(
  t: TransferIntent,
  limit: SpendingLimitState | null,
  ctx: RouteContext,
): ProposalReason | null {
  if (!limit) return "no_limit";
  if (ctx.transfersBlocked) return "transfers_blocked";
  // The SDK passes `amount` as a JS number: refuse anything it cannot represent exactly.
  if (t.amount <= 0n || t.amount > MAX_SDK_AMOUNT) return "invalid_amount";
  if (!limit.multisig.equals(ctx.multisigPda)) return "wrong_multisig";
  if (!limit.members.some((m) => m.equals(ctx.agent))) return "agent_not_member";
  if (limit.mint.toBase58() !== t.mint) return "wrong_mint";
  if (limit.vaultIndex !== t.fromVault || t.fromVault === t.toVault) return "wrong_vault";
  const destination = vaultPda(ctx.multisigPda, t.toVault);
  if (!limit.destinations.some((d) => d.equals(destination))) return "destination_not_allowed";
  if (t.amount > availableNow(limit, ctx.nowSeconds)) return "over_cap";
  return null;
}

/**
 * The agent's `spendingLimitUse`: vault → allowlisted vault, signed by the agent alone. Refuses
 * anything `chooseRoute` would send to a proposal (apart from the period reset, the cap and data
 * checks are re-applied by the program). `transfer.decimals` must come from the mint account.
 */
export function buildSpendingLimitUse(args: {
  multisigPda: PublicKey;
  agent: PublicKey;
  limit: SpendingLimitState;
  transfer: TransferIntent;
  /** Unix seconds; defaults to `lastReset`, i.e. no reset assumed (the strictest check). */
  nowSeconds?: bigint;
  memo?: string;
}): TransactionInstruction {
  const { multisigPda, agent, limit, transfer } = args;
  const decision = chooseRoute(transfer, limit, {
    multisigPda,
    agent,
    nowSeconds: args.nowSeconds ?? limit.lastReset,
    transfersBlocked: false,
  });
  if (decision.route !== "spending_limit") {
    throw new Error(`transfer cannot use the spending limit: ${decision.reason}`);
  }
  return multisig.instructions.spendingLimitUse({
    multisigPda,
    member: agent,
    spendingLimit: limit.address,
    mint: limit.mint,
    vaultIndex: limit.vaultIndex,
    amount: Number(transfer.amount), // exact: checked ≤ MAX_SAFE_INTEGER by chooseRoute
    decimals: transfer.decimals,
    destination: vaultPda(multisigPda, transfer.toVault),
    memo: args.memo,
  });
}

/** Sends the agent's spending-limit transfer. */
export function useSpendingLimit(
  args: Omit<Parameters<typeof buildSpendingLimitUse>[0], "agent"> & {
    connection: Connection;
    agentKey: Keypair;
  },
): Promise<string> {
  const ix = buildSpendingLimitUse({ ...args, agent: args.agentKey.publicKey });
  return sendInstructions(args.connection, args.agentKey, [ix]);
}
