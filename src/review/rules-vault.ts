/**
 * Rules for a vault transaction's decoded actions. Pure: every chain read happened before, and
 * every finding carries the facts it rests on.
 */
import {
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import type { PublicKey } from "@solana/web3.js";
import type { Source } from "../coingecko/parse.ts";
import { formatMicroUsd, formatUnits, valueMicroUsd } from "../money/index.ts";
import type { TokenProgramName, VaultAction } from "./decode-vault.ts";
import type { TokenAccountInfo, TokenAccounts } from "./load.ts";
import { NATIVE_MINT_KEY, type Pricing } from "./pricing.ts";
import { short } from "./format.ts";
import type { Fact, Finding, FindingKind, ReviewPolicy, Severity } from "./types.ts";

const SOL_DECIMALS = 9;
const BPS = 10_000n;

export type VaultContext = {
  proposalIndex: bigint;
  /** The vault PDA that signs this transaction. */
  vault: PublicKey;
  /** Allowlisted destination vaults (invariant 3). */
  allowedVaults: AllowedVault[];
  /** Token accounts the message itself creates (associated token account program). */
  createdAccounts: TokenAccounts;
  /** Token accounts read from RPC. */
  tokenAccounts: TokenAccounts;
  pricing: Pricing | null;
  policy: ReviewPolicy;
  txSource: Source;
  tokenSource: Source;
};

export type AllowedVault = { index: number; key: PublicKey };

type Transfer = {
  destinationOwner: PublicKey | null;
  /** base58 mint, "native" for SOL, null when unknown. */
  mint: string | null;
  decimals: number | null;
  amount: bigint;
  ownerSource: Source;
};

export function vaultFindings(actions: VaultAction[], ctx: VaultContext): Finding[] {
  return actions.flatMap((action) => actionFindings(action, ctx));
}

function actionFindings(action: VaultAction, ctx: VaultContext): Finding[] {
  const finding = (severity: Severity, kind: FindingKind, message: string, facts: Fact[] = []) => ({
    proposalIndex: ctx.proposalIndex,
    severity,
    kind,
    message,
    facts,
  });
  switch (action.kind) {
    case "token_transfer":
      return transferFindings(tokenTransfer(action, ctx), ctx);
    case "sol_transfer":
      return transferFindings(
        {
          destinationOwner: action.to,
          mint: NATIVE_MINT_KEY,
          decimals: SOL_DECIMALS,
          amount: action.lamports,
          ownerSource: ctx.txSource,
        },
        ctx,
      );
    case "token_set_authority":
      return controlFinding(
        ctx,
        action.authority,
        "token_authority_change",
        "changes the authority of a vault token account or mint",
        action.account,
      );
    case "token_approve":
      return controlFinding(
        ctx,
        action.authority,
        "token_delegate_approved",
        `lets ${short(action.delegate)} spend from a vault token account`,
        action.account,
      );
    case "token_close":
      return controlFinding(
        ctx,
        action.authority,
        "token_account_closed",
        `closes a vault token account, rent to ${short(action.destination)}`,
        action.account,
      );
    case "create_ata":
    case "harmless":
      return [];
    case "other_instruction":
      return [
        finding(
          "medium",
          "unreviewed_instruction",
          `instruction ${action.tag ?? "?"} of ${short(action.programId)} is not decoded by the review`,
          [{ label: "program", value: action.programId.toBase58(), source: ctx.txSource }],
        ),
      ];
    case "unknown_program":
      return [
        finding(
          "medium",
          "unknown_program",
          `calls an unknown program ${short(action.programId)}`,
          [{ label: "program", value: action.programId.toBase58(), source: ctx.txSource }],
        ),
      ];
    case "unresolved_program":
      return [
        finding("high", "unresolved_accounts", "an instruction's program could not be resolved"),
      ];
  }
}

function controlFinding(
  ctx: VaultContext,
  authority: PublicKey | null,
  kind: FindingKind,
  what: string,
  account: PublicKey | null,
): Finding[] {
  const byVault = authority === null || authority.equals(ctx.vault);
  return [
    {
      proposalIndex: ctx.proposalIndex,
      severity: byVault ? "critical" : "info",
      kind,
      message: byVault ? `${what} (signed by the vault)` : `${what} (authority is not the vault)`,
      facts: [
        { label: "account", value: account?.toBase58() ?? "unresolved", source: ctx.txSource },
      ],
    },
  ];
}

function tokenTransfer(
  action: Extract<VaultAction, { kind: "token_transfer" }>,
  ctx: VaultContext,
): Transfer {
  const resolved = destinationAccount(action, ctx);
  const mint = action.mint ?? resolved?.info?.mint ?? null;
  return {
    destinationOwner: resolved?.info?.owner ?? null,
    mint: mint?.toBase58() ?? null,
    decimals:
      action.decimals ??
      (mint ? (ctx.pricing?.byMint.get(mint.toBase58())?.decimals ?? null) : null),
    amount: action.amount,
    ownerSource: resolved?.source ?? ctx.tokenSource,
  };
}

/**
 * Who owns a transfer's destination token account, without RPC when possible: an account the
 * message creates, or an allowlisted vault's associated token account for the mint.
 */
export function derivedDestination(
  action: Extract<VaultAction, { kind: "token_transfer" }>,
  createdAccounts: TokenAccounts,
  allowedVaults: AllowedVault[],
): TokenAccountInfo | null {
  if (action.destination === null) return null;
  const created = createdAccounts.get(action.destination.toBase58());
  if (created) return created;
  if (action.mint === null) return null;
  const programId = tokenProgramId(action.program);
  for (const { key } of allowedVaults) {
    const ata = getAssociatedTokenAddressSync(action.mint, key, true, programId);
    if (ata.equals(action.destination)) return { owner: key, mint: action.mint };
  }
  return null;
}

function destinationAccount(
  action: Extract<VaultAction, { kind: "token_transfer" }>,
  ctx: VaultContext,
): { info: TokenAccountInfo | null; source: Source } | null {
  if (action.destination === null) return null;
  const derived = derivedDestination(action, ctx.createdAccounts, ctx.allowedVaults);
  if (derived) return { info: derived, source: ctx.txSource };
  return {
    info: ctx.tokenAccounts.get(action.destination.toBase58()) ?? null,
    source: ctx.tokenSource,
  };
}

function transferFindings(t: Transfer, ctx: VaultContext): Finding[] {
  const symbol = symbolOf(t.mint, ctx.pricing);
  const amountText =
    t.decimals === null ? `${t.amount} base units` : formatUnits(t.amount, t.decimals);
  const amountFact: Fact = {
    label: t.decimals === null ? `amount (${symbol}, base units)` : `amount (${symbol})`,
    value: t.decimals === null ? t.amount.toString() : formatUnits(t.amount, t.decimals),
    source: ctx.txSource,
  };
  return [
    destinationFinding(t, ctx, `${amountText} ${symbol}`, amountFact),
    sizeFinding(t, ctx, symbol, amountFact),
  ].filter((f): f is Finding => f !== null);
}

function destinationFinding(
  t: Transfer,
  ctx: VaultContext,
  what: string,
  amountFact: Fact,
): Finding | null {
  const base = { proposalIndex: ctx.proposalIndex, severity: "high" as const };
  if (t.destinationOwner === null) {
    return {
      ...base,
      kind: "unverified_destination",
      message: `sends ${what} to an account whose owner could not be read`,
      facts: [amountFact],
    };
  }
  const owner = t.destinationOwner;
  if (ctx.allowedVaults.some((v) => v.key.equals(owner))) return null;
  return {
    ...base,
    kind: "outside_destination",
    message: `sends ${what} to ${short(t.destinationOwner)}, which is not one of this multisig's allowlisted vaults`,
    facts: [
      { label: "destination owner", value: t.destinationOwner.toBase58(), source: t.ownerSource },
      amountFact,
    ],
  };
}

function sizeFinding(
  t: Transfer,
  ctx: VaultContext,
  symbol: string,
  amountFact: Fact,
): Finding | null {
  const price = t.mint === null ? null : (ctx.pricing?.byMint.get(t.mint)?.priceUsd ?? null);
  const pricing = ctx.pricing;
  if (
    !pricing ||
    !pricing.complete ||
    pricing.totalMicroUsd === 0n ||
    price === null ||
    t.decimals === null
  ) {
    return {
      proposalIndex: ctx.proposalIndex,
      severity: "info",
      kind: "unpriced_transfer",
      message: `could not compare this ${symbol} transfer with the treasury value: ${unpricedReason(pricing, price, t.decimals)}`,
      facts: [amountFact],
    };
  }
  const value = valueMicroUsd(t.amount, t.decimals, price);
  const bps = (value * BPS) / pricing.totalMicroUsd;
  // Exact comparison; `bps` (rounded down) is only for display.
  if (value * BPS <= ctx.policy.maxSingleTransferBps * pricing.totalMicroUsd) return null;
  const priceSource = pricing.priceSource ?? pricing.totalSource;
  return {
    proposalIndex: ctx.proposalIndex,
    severity: "high",
    kind: "large_transfer",
    message: `moves ${formatMicroUsd(value)}, ${bps} bps of the treasury (limit ${ctx.policy.maxSingleTransferBps} bps)`,
    facts: [
      amountFact,
      { label: `price (${symbol}, USD)`, value: price, source: priceSource },
      { label: "transfer value (USD)", value: formatMicroUsd(value), source: priceSource },
      {
        label: "treasury value (USD)",
        value: formatMicroUsd(pricing.totalMicroUsd),
        source: pricing.totalSource,
      },
      { label: "share of treasury (bps)", value: bps.toString(), source: pricing.totalSource },
    ],
  };
}

function unpricedReason(
  pricing: Pricing | null,
  price: string | null,
  decimals: number | null,
): string {
  if (!pricing) return "no treasury snapshot";
  if (!pricing.complete) return "some holdings have no price";
  if (pricing.totalMicroUsd === 0n) return "treasury value is zero";
  if (decimals === null) return "token decimals unknown";
  if (price === null) return "no price for this token";
  return "unknown";
}

function symbolOf(mint: string | null, pricing: Pricing | null): string {
  if (mint === null) return "unknown token";
  return pricing?.byMint.get(mint)?.symbol ?? (mint === NATIVE_MINT_KEY ? "SOL" : short(mint));
}

function tokenProgramId(program: TokenProgramName): PublicKey {
  return program === "token" ? TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID;
}
