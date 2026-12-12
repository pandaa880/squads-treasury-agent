/**
 * Capped autonomy (ADR 0001, option B): members add a Squads spending limit by threshold vote; the
 * agent key may then move up to the cap per period between the multisig's own vaults, alone.
 * Everything else stays a proposal. The cap is enforced by the Squads program, not by this code.
 */
import * as multisig from "@sqds/multisig";
import type { Connection, Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { sendInstructions } from "../solana/send.ts";

const { Period } = multisig.types;
type ConfigAction = multisig.types.ConfigAction;
type SpendingLimitAccount = multisig.accounts.SpendingLimit;

/** The SDK takes amounts as JS numbers (beet `bignum`): only integers it holds exactly pass. */
const MAX_SDK_AMOUNT = BigInt(Number.MAX_SAFE_INTEGER);
const DAY_SECONDS = 86_400n;

function isU8(n: number): boolean {
  return Number.isInteger(n) && n >= 0 && n <= 255;
}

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
  | "invalid_decimals"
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
  if (!isU8(config.vaultIndex) || !isU8(config.destinationVaultIndex)) {
    throw new Error("vault indexes must be integers 0..255");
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

/**
 * Reads the SpendingLimit account; null if it does not exist (not added, or removed). Throws if the
 * account is not owned by the Squads program (never trust bytes from another program).
 */
export async function readSpendingLimit(
  connection: Pick<Connection, "getAccountInfo">,
  address: PublicKey,
): Promise<SpendingLimitState | null> {
  const info = await connection.getAccountInfo(address);
  if (!info) return null;
  if (!info.owner.equals(multisig.PROGRAM_ID)) {
    throw new Error(`account ${address.toBase58()} is not owned by the Squads program`);
  }
  const [account] = multisig.accounts.SpendingLimit.fromAccountInfo(info);
  return toSpendingLimitState(address, account);
}

/**
 * Differences between an on-chain limit and the one the members meant to add (empty = match):
 * used before trusting an existing limit, so a rerun never silently accepts a different cap.
 */
export function limitMismatches(
  limit: SpendingLimitState,
  expected: SpendingLimitConfig,
): string[] {
  const destination = vaultPda(expected.multisigPda, expected.destinationVaultIndex);
  const checks: [string, boolean][] = [
    ["multisig", limit.multisig.equals(expected.multisigPda)],
    ["mint", limit.mint.equals(expected.mint)],
    ["source vault", limit.vaultIndex === expected.vaultIndex],
    ["destinations", limit.destinations.length === 1 && limit.destinations[0]!.equals(destination)],
    ["members", limit.members.length === 1 && limit.members[0]!.equals(expected.agent)],
    ["period", limit.period === "Day"],
    [`cap (on-chain ${limit.amount}, wanted ${expected.amount})`, limit.amount === expected.amount],
  ];
  return checks.filter(([, ok]) => !ok).map(([name]) => name);
}

/** Members (in order) who still need to approve for the proposal to reach `threshold`. */
export function approversNeeded(
  threshold: number,
  members: readonly PublicKey[],
  approved: readonly PublicKey[],
): PublicKey[] {
  const missing = Math.max(0, threshold - approved.length);
  const candidates = members.filter((m) => !approved.some((a) => a.equals(m)));
  if (candidates.length < missing) {
    throw new Error(
      `threshold ${threshold} needs ${missing} more approvals; only ${candidates.length} member keys available`,
    );
  }
  return candidates.slice(0, missing);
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
  if (!isU8(t.decimals)) return "invalid_decimals";
  if (!limit.multisig.equals(ctx.multisigPda)) return "wrong_multisig";
  if (!limit.members.some((m) => m.equals(ctx.agent))) return "agent_not_member";
  if (limit.mint.toBase58() !== t.mint) return "wrong_mint";
  if (!isU8(t.toVault) || limit.vaultIndex !== t.fromVault || t.fromVault === t.toVault) {
    return "wrong_vault";
  }
  const destination = vaultPda(ctx.multisigPda, t.toVault);
  if (!limit.destinations.some((d) => d.equals(destination))) return "destination_not_allowed";
  if (t.amount > availableNow(limit, ctx.nowSeconds)) return "over_cap";
  return null;
}

/**
 * The agent's `spendingLimitUse`: vault → allowlisted vault, signed by the agent alone.
 *
 * Callers must first run `chooseRoute` with the policy plan's real `transfersBlocked` flag: this
 * builder re-checks the limit's rules but passes `transfersBlocked: false`, because it has no plan.
 * It refuses anything else `chooseRoute` would send to a proposal; the program re-checks the cap.
 * `transfer.decimals` must come from the mint account.
 */
export function buildSpendingLimitUse(args: {
  multisigPda: PublicKey;
  agent: PublicKey;
  limit: SpendingLimitState;
  transfer: TransferIntent;
  /** Cluster time (unix seconds); defaults to `lastReset`, i.e. no reset assumed (strictest). */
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
