/**
 * Rules for a vault (or batch) message's decoded actions. Pure: every chain read happened before,
 * and every finding carries the facts it rests on. Owners always come from the chain (or from a
 * validated create in the same message), never from address derivation alone.
 */
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { ComputeBudgetProgram, type PublicKey, SystemProgram } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import type { Source } from "../coingecko/parse.ts";
import { formatMicroUsd, formatPrice, formatUnits, valueMicroUsd } from "../money/index.ts";
import type { VaultAction } from "./decode-vault.ts";
import { short } from "./format.ts";
import { type ChainAccounts, type TokenAccountInfo, tokenAccountOf } from "./load.ts";
import { NATIVE_MINT_KEY, type Pricing } from "./pricing.ts";
import type { Fact, Finding, FindingKind, ReviewPolicy, Severity } from "./types.ts";

const SOL_DECIMALS = 9;
export const BPS = 10_000n;
const KNOWN_PROGRAMS = [
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  SystemProgram.programId,
  ComputeBudgetProgram.programId,
  multisig.PROGRAM_ID,
];

export type AllowedVault = { index: number; key: PublicKey };
type Key = PublicKey | null;
type Owned = { owner: PublicKey; mint: PublicKey };

export type VaultContext = {
  proposalIndex: bigint;
  /** Which message of the proposal ("vault transaction", "batch transaction 2"). */
  label: string;
  /** The vault PDA that signs this message. */
  vault: PublicKey;
  /** Allowlisted destination vaults (invariant 3). */
  allowedVaults: AllowedVault[];
  /** Token accounts this message creates through a validated associated-token-account create. */
  createdAccounts: Map<string, Owned>;
  chain: ChainAccounts;
  pricing: Pricing | null;
  policy: ReviewPolicy;
  txSource: Source;
};

/** A priced transfer leaving the allowlisted vaults, with the source of its price; `null` = unpriced. */
export type Outflow = { value: bigint; source: Source } | null;

/** Findings, plus each outside transfer's value for the total check. */
export type VaultReview = { findings: Finding[]; outflows: Outflow[] };

export function vaultFindings(actions: VaultAction[], ctx: VaultContext): VaultReview {
  const findings: Finding[] = [];
  const outflows: Outflow[] = [];
  for (const action of actions) {
    const result = actionFindings(action, ctx);
    findings.push(...result.findings);
    outflows.push(...result.outflows);
  }
  return { findings, outflows };
}

const only = (...findings: Finding[]): VaultReview => ({ findings, outflows: [] });

function actionFindings(action: VaultAction, ctx: VaultContext): VaultReview {
  const make = finder(ctx);
  const tx = (label: string, value: string): Fact => ({ label, value, source: ctx.txSource });
  switch (action.kind) {
    case "token_transfer":
      return transferFindings(tokenTransfer(action, ctx), ctx, hookFindings(action, ctx));
    case "sol_transfer": {
      const sent = transferFindings(
        {
          destination: action.to,
          owned: action.to ? { owner: action.to, delegate: null, closeAuthority: null } : null,
          mint: NATIVE_MINT_KEY,
          decimals: SOL_DECIMALS,
          amount: action.lamports,
          ownerSource: ctx.txSource,
          via: action.via,
        },
        ctx,
        [],
      );
      // createAccount on a vault address hands the vault to `newOwner`: same as assign.
      const takesOver =
        action.newOwner !== undefined &&
        isVault(ctx, action.to) &&
        !action.newOwner?.equals(SystemProgram.programId);
      if (!takesOver) return sent;
      const takeover = make(
        "critical",
        "account_reassigned",
        `${action.via} assigns a vault to program ${short(action.newOwner ?? null)}`,
        [
          tx("account", keyText(action.to)),
          tx("new owner program", action.newOwner?.toBase58() ?? "unknown"),
        ],
      );
      return { ...sent, findings: [takeover, ...sent.findings] };
    }
    case "token_set_authority":
      return only(
        controlFinding(
          ctx,
          action.account,
          action.authority,
          "token_authority_change",
          "changes an authority",
          [
            tx(
              "authority type",
              action.authorityType === null ? "unknown" : String(action.authorityType),
            ),
            tx("new authority", action.newAuthority?.toBase58() ?? "none"),
          ],
        ),
      );
    case "token_approve":
      return only(
        controlFinding(
          ctx,
          action.account,
          action.authority,
          "token_delegate_approved",
          `lets ${short(action.delegate)} spend`,
          [
            tx("delegate", keyText(action.delegate)),
            tx("delegated amount (base units)", action.amount.toString()),
          ],
        ),
      );
    case "token_close":
      return only(
        controlFinding(
          ctx,
          action.account,
          action.authority,
          "token_account_closed",
          `closes a token account, rent to ${short(action.destination)}`,
          [tx("rent destination", keyText(action.destination))],
        ),
      );
    case "token_burn": {
      const byVault = isVault(ctx, action.authority) || isVaultOwned(ctx, action.account);
      return only(
        make(
          byVault ? "critical" : "high",
          "token_burn",
          `burns ${action.amount} base units${byVault ? " from a vault account" : ""}`,
          [
            tx("account", keyText(action.account)),
            tx("authority", keyText(action.authority)),
            tx("amount (base units)", action.amount.toString()),
          ],
        ),
      );
    }
    case "token_mint": {
      const byVault = isVault(ctx, action.authority);
      return only(
        make(
          byVault ? "critical" : "high",
          "token_mint",
          `mints ${action.amount} base units to ${short(action.destination)}${byVault ? " with the vault as mint authority" : ""}`,
          [
            tx("mint", keyText(action.mint)),
            tx("destination", keyText(action.destination)),
            tx("authority", keyText(action.authority)),
            tx("amount (base units)", action.amount.toString()),
          ],
        ),
      );
    }
    case "confidential_transfer":
      return only(
        make(
          touchesVault(ctx, action.accounts) ? "critical" : "high",
          "confidential_transfer",
          "uses a Token-2022 confidential-transfer instruction: amounts and destinations cannot be checked",
          accountFacts(ctx, action.accounts),
        ),
      );
    case "account_assign": {
      const onVault = isVault(ctx, action.account);
      return only(
        make(
          onVault ? "critical" : "medium",
          "account_reassigned",
          `assigns ${onVault ? "a vault" : short(action.account)} to program ${short(action.newOwner)}`,
          [
            tx("account", keyText(action.account)),
            tx("new owner program", action.newOwner?.toBase58() ?? "unknown"),
          ],
        ),
      );
    }
    case "create_ata":
      return only(...createFindings(action, ctx));
    case "harmless":
      return only();
    case "other_instruction": {
      const vaultInvolved = touchesVault(ctx, action.accounts);
      return only(
        make(
          vaultInvolved ? "critical" : "high",
          "unreviewed_instruction",
          `instruction ${action.tag ?? "?"} of ${short(action.programId)} is not decoded by the review${vaultInvolved ? " and uses vault accounts" : ""}`,
          [
            tx("program", action.programId.toBase58()),
            tx("instruction tag", action.tag === null ? "none" : String(action.tag)),
            ...accountFacts(ctx, action.accounts),
          ],
        ),
      );
    }
    case "unknown_program": {
      const vaultInvolved = touchesVault(ctx, action.accounts);
      return only(
        make(
          vaultInvolved ? "critical" : "high",
          "unknown_program",
          `calls an unknown program ${short(action.programId)}${vaultInvolved ? " with vault accounts (the vault's signature carries into it)" : ""}`,
          [tx("program", action.programId.toBase58()), ...accountFacts(ctx, action.accounts)],
        ),
      );
    }
    case "unresolved_program": {
      const vaultInvolved = touchesVault(ctx, action.accounts);
      return only(
        make(
          vaultInvolved ? "critical" : "high",
          "unresolved_accounts",
          `an instruction's program could not be resolved${vaultInvolved ? " and it uses vault accounts" : ""}`,
          accountFacts(ctx, action.accounts),
        ),
      );
    }
  }
}

function finder(ctx: VaultContext) {
  return (severity: Severity, kind: FindingKind, message: string, facts: Fact[]): Finding => ({
    proposalIndex: ctx.proposalIndex,
    severity,
    kind,
    message: ctx.label === "vault transaction" ? message : `${ctx.label}: ${message}`,
    facts,
  });
}

/** A vault key or a vault-owned token account: the vault's signature or funds are involved. */
function touchesVault(ctx: VaultContext, keys: Key[]): boolean {
  return keys.some((k) => isVault(ctx, k) || isVaultOwned(ctx, k));
}

function accountFacts(ctx: VaultContext, keys: Key[]): Fact[] {
  return keys.map((k, i) => ({ label: `account ${i}`, value: keyText(k), source: ctx.txSource }));
}

const keyText = (key: Key): string => key?.toBase58() ?? "unresolved";

function isVault(ctx: VaultContext, key: Key): boolean {
  if (key === null) return false;
  return key.equals(ctx.vault) || ctx.allowedVaults.some((v) => v.key.equals(key));
}

function tokenInfo(ctx: VaultContext, key: Key): TokenAccountInfo | null {
  return key === null ? null : tokenAccountOf(key, ctx.chain.infos.get(key.toBase58()));
}

function isVaultOwned(ctx: VaultContext, key: Key): boolean {
  const info = tokenInfo(ctx, key);
  return info !== null && isVault(ctx, info.owner);
}

/**
 * Authority, delegate and close on a token account: critical when the account belongs to a vault
 * (whoever the authority is) or the vault signs it; info for someone else's account.
 */
function controlFinding(
  ctx: VaultContext,
  account: Key,
  authority: Key,
  kind: FindingKind,
  what: string,
  extra: Fact[],
): Finding {
  const facts = [
    { label: "account", value: keyText(account), source: ctx.txSource },
    { label: "authority", value: keyText(authority), source: ctx.txSource },
    ...extra,
  ];
  const make = finder(ctx);
  if (isVaultOwned(ctx, account)) {
    return make("critical", kind, `${what} on a vault token account`, [
      ...facts,
      {
        label: "account owner",
        value: tokenInfo(ctx, account)!.owner.toBase58(),
        source: ctx.chain.source,
      },
    ]);
  }
  if (isVault(ctx, authority))
    return make("critical", kind, `${what} (signed by the vault)`, facts);
  if (tokenInfo(ctx, account) === null) {
    return make("medium", kind, `${what} on an account that could not be read`, facts);
  }
  return make("info", kind, `${what} on an account the vaults don't own`, facts);
}

function createFindings(
  action: Extract<VaultAction, { kind: "create_ata" }>,
  ctx: VaultContext,
): Finding[] {
  const outside =
    action.owner !== null && !ctx.allowedVaults.some((v) => v.key.equals(action.owner!));
  if (!isVault(ctx, action.payer) || !outside) return [];
  return [
    finder(ctx)(
      "medium",
      "vault_funds_outside_account",
      `the vault pays rent for a token account of ${short(action.owner)}, outside the allowlisted vaults`,
      [
        { label: "account owner", value: keyText(action.owner), source: ctx.txSource },
        { label: "token account", value: keyText(action.ata), source: ctx.txSource },
      ],
    ),
  ];
}

/** Token-2022 transfers that pass an executable account the review doesn't know (a transfer hook). */
function hookFindings(
  action: Extract<VaultAction, { kind: "token_transfer" }>,
  ctx: VaultContext,
): Finding[] {
  if (action.program !== "token-2022") return [];
  return action.extraAccounts.flatMap((key) => {
    const info = key ? ctx.chain.infos.get(key.toBase58()) : null;
    if (!key || !info?.executable || KNOWN_PROGRAMS.some((p) => p.equals(key))) return [];
    return [
      finder(ctx)(
        "high",
        "transfer_hook_program",
        `the transfer runs hook program ${short(key)}, which the review cannot check`,
        [{ label: "hook program", value: key.toBase58(), source: ctx.chain.source }],
      ),
    ];
  });
}

type Transfer = {
  destination: Key;
  /** Owner of the destination plus its delegate / close authority; `null` = not verified. */
  owned: { owner: PublicKey; delegate: PublicKey | null; closeAuthority: PublicKey | null } | null;
  /** base58 mint, "native" for SOL, null when unknown. */
  mint: string | null;
  decimals: number | null;
  amount: bigint;
  ownerSource: Source;
  via: string;
};

function tokenTransfer(
  action: Extract<VaultAction, { kind: "token_transfer" }>,
  ctx: VaultContext,
): Transfer {
  const base = {
    destination: action.destination,
    amount: action.amount,
    via: `${action.program} transfer`,
  };
  const onChain = tokenInfo(ctx, action.destination);
  const created = action.destination
    ? ctx.createdAccounts.get(action.destination.toBase58())
    : undefined;
  const owned = onChain ?? (created ? { ...created, delegate: null, closeAuthority: null } : null);
  const mint = action.mint ?? owned?.mint ?? null;
  return {
    ...base,
    owned,
    mint: mint?.toBase58() ?? null,
    decimals:
      action.decimals ??
      (mint ? (ctx.pricing?.byMint.get(mint.toBase58())?.decimals ?? null) : null),
    ownerSource: onChain ? ctx.chain.source : ctx.txSource,
  };
}

function transferFindings(t: Transfer, ctx: VaultContext, extra: Finding[]): VaultReview {
  const symbol = symbolOf(t.mint, ctx.pricing);
  const amountFact: Fact = {
    label: t.decimals === null ? `amount (${symbol}, base units)` : `amount (${symbol})`,
    value: t.decimals === null ? t.amount.toString() : formatUnits(t.amount, t.decimals),
    source: ctx.txSource,
  };
  const what = `${amountFact.value}${t.decimals === null ? " base units" : ""} ${symbol}`;
  const toOwnVault =
    t.owned !== null && ctx.allowedVaults.some((v) => v.key.equals(t.owned!.owner));
  const size = sizeFinding(t, ctx, symbol, amountFact, toOwnVault);
  const findings = [
    ...destinationFindings(t, ctx, what, amountFact, toOwnVault),
    ...(size.finding ? [size.finding] : []),
    ...extra,
  ];
  if (toOwnVault) return { findings, outflows: [] };
  const source = priceSourceOf(t, ctx);
  return {
    findings,
    outflows: [size.value === null || !source ? null : { value: size.value, source }],
  };
}

function destinationFindings(
  t: Transfer,
  ctx: VaultContext,
  what: string,
  amountFact: Fact,
  toOwnVault: boolean,
): Finding[] {
  const make = finder(ctx);
  const destinationFact: Fact = {
    label: "destination account",
    value: keyText(t.destination),
    source: ctx.txSource,
  };
  if (t.owned === null) {
    return [
      make(
        "high",
        "unverified_destination",
        `sends ${what} (${t.via}) to an account whose owner could not be read`,
        [destinationFact, amountFact],
      ),
    ];
  }
  const ownerFact: Fact = {
    label: "destination owner",
    value: t.owned.owner.toBase58(),
    source: t.ownerSource,
  };
  if (!toOwnVault) {
    return [
      make(
        "high",
        "outside_destination",
        `sends ${what} (${t.via}) to ${short(t.owned.owner)}, which is not one of this multisig's allowlisted vaults`,
        [ownerFact, destinationFact, amountFact],
      ),
    ];
  }
  const outsiders = [
    ["delegate", t.owned.delegate],
    ["close authority", t.owned.closeAuthority],
  ].filter(
    (entry): entry is [string, PublicKey] =>
      entry[1] !== null && !isVault(ctx, entry[1] as PublicKey),
  );
  if (outsiders.length === 0) return [];
  return [
    make(
      "high",
      "destination_has_outside_control",
      `sends ${what} to a vault token account whose ${outsiders.map(([l]) => l).join(" and ")} is outside the vaults`,
      [
        ownerFact,
        destinationFact,
        ...outsiders.map(([label, key]) => ({
          label: `destination ${label}`,
          value: key.toBase58(),
          source: ctx.chain.source,
        })),
        amountFact,
      ],
    ),
  ];
}

/** Where this transfer's token price came from (batch call or token-endpoint fallback). */
function priceSourceOf(t: Transfer, ctx: VaultContext): Source | null {
  return t.mint === null ? null : (ctx.pricing?.byMint.get(t.mint)?.priceSource ?? null);
}

function sizeFinding(
  t: Transfer,
  ctx: VaultContext,
  symbol: string,
  amountFact: Fact,
  toOwnVault: boolean,
): { finding: Finding | null; value: bigint | null } {
  const make = finder(ctx);
  const pricing = ctx.pricing;
  const price = t.mint === null ? null : (pricing?.byMint.get(t.mint)?.priceUsd ?? null);
  if (
    !pricing ||
    !pricing.complete ||
    pricing.totalMicroUsd === 0n ||
    price === null ||
    t.decimals === null
  ) {
    const reason = unpricedReason(pricing, price, t.decimals);
    return {
      finding: make(
        "info",
        "unpriced_transfer",
        `could not compare this ${symbol} transfer with the treasury value: ${reason}`,
        [amountFact],
      ),
      value: null,
    };
  }
  const value = valueMicroUsd(t.amount, t.decimals, price);
  // Exact comparison; the displayed share is rounded down to a tenth of a bps.
  if (value * BPS <= ctx.policy.maxSingleTransferBps * pricing.totalMicroUsd)
    return { finding: null, value };
  const priceSource = priceSourceOf(t, ctx) ?? pricing.totalSource;
  const share = formatBps(value, pricing.totalMicroUsd);
  const where = toOwnVault ? " between own vaults" : "";
  return {
    value,
    finding: make(
      toOwnVault ? "info" : "high",
      "large_transfer",
      `moves ${formatMicroUsd(value)}${where}, ${share} bps of the treasury (limit ${ctx.policy.maxSingleTransferBps} bps)`,
      [
        amountFact,
        { label: `price (${symbol}, USD)`, value: formatPrice(price), source: priceSource },
        { label: "transfer value (USD)", value: formatMicroUsd(value), source: priceSource },
        {
          label: "treasury value (USD)",
          value: formatMicroUsd(pricing.totalMicroUsd),
          source: pricing.totalSource,
        },
        { label: "share of treasury (bps)", value: share, source: pricing.totalSource },
        {
          label: "limit (bps)",
          value: String(ctx.policy.maxSingleTransferBps),
          source: { endpoint: "policy.json", fetchedAt: ctx.txSource.fetchedAt },
        },
      ],
    ),
  };
}

/** Basis points rounded down to one decimal: "1000.4". */
export function formatBps(part: bigint, total: bigint): string {
  const tenths = (part * BPS * 10n) / total;
  return `${tenths / 10n}.${tenths % 10n}`;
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
