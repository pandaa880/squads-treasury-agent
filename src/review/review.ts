/**
 * Proposal review: reads every pending proposal of a multisig, decodes what it would do and
 * reports findings for members to read before they approve. Read-only: it never votes.
 */
import type { PublicKey } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { decodeVaultInstructions, type VaultAction } from "./decode-vault.ts";
import { short } from "./format.ts";
import { type LookupTables, resolveAccountKeys } from "./keys.ts";
import {
  loadLookupTables,
  loadMultisig,
  loadPendingProposals,
  loadTokenAccounts,
  type MultisigInfo,
  type PendingProposal,
  type TokenAccounts,
} from "./load.ts";
import type { Pricing } from "./pricing.ts";
import type { AccountReader } from "./reader.ts";
import { rpcSource } from "./reader.ts";
import { configFindings } from "./rules-config.ts";
import { type AllowedVault, derivedDestination, vaultFindings } from "./rules-vault.ts";
import {
  type Finding,
  type ProposalReview,
  type ProposalStage,
  type ReviewPolicy,
  SEVERITY_ORDER,
} from "./types.ts";

export type ReviewArgs = {
  read: AccountReader;
  multisigPda: PublicKey;
  policy: ReviewPolicy;
  /** From a treasury snapshot; without it, transfer sizes are reported as unpriced. */
  pricing?: Pricing | null;
};

export type ReviewResult = { multisig: MultisigInfo; reviews: ProposalReview[] };

type DecodedVault = {
  proposal: PendingProposal;
  vaultIndex: number;
  actions: VaultAction[];
  unresolvedTables: string[];
  created: TokenAccounts;
};

export async function reviewPendingProposals(args: ReviewArgs): Promise<ReviewResult> {
  const { read, multisigPda, policy } = args;
  const info = await loadMultisig(read, multisigPda);
  const pending = await loadPendingProposals(read, multisigPda, info);
  const allowedVaults = policy.allowedVaultIndexes.map((index) => ({
    index,
    key: multisig.getVaultPda({ multisigPda, index })[0],
  }));
  const tables = await loadLookupTables(read, lookupTableKeys(pending));
  const decoded = new Map(
    pending.flatMap((p) =>
      p.transaction.kind === "vault" ? [[p.index, decodeVault(p, tables)]] : [],
    ),
  );
  const toFetch = [...decoded.values()].flatMap((d) => destinationsToFetch(d, allowedVaults));
  const tokens = await loadTokenAccounts(read, toFetch);

  const reviews = pending.map((proposal): ProposalReview => {
    const findings = proposalFindings(proposal, decoded.get(proposal.index), info, {
      multisigPda,
      allowedVaults,
      policy,
      pricing: args.pricing ?? null,
      tokens,
    });
    return {
      index: proposal.index,
      transactionKind: proposal.transaction.kind,
      status: proposal.status,
      approvals: proposal.approvals,
      threshold: info.threshold,
      stage: stageOf(proposal, info.threshold),
      findings: sortBySeverity([...findings, ...stageFindings(proposal, info)]),
    };
  });
  return { multisig: info, reviews };
}

function lookupTableKeys(pending: PendingProposal[]): PublicKey[] {
  return pending.flatMap((p) =>
    p.transaction.kind === "vault"
      ? p.transaction.message.addressTableLookups.map((l) => l.accountKey)
      : [],
  );
}

function decodeVault(proposal: PendingProposal, tables: LookupTables): DecodedVault {
  if (proposal.transaction.kind !== "vault") throw new Error("not a vault transaction");
  const { message, vaultIndex } = proposal.transaction;
  const { keys, unresolvedTables } = resolveAccountKeys(message, tables);
  const actions = decodeVaultInstructions(message.instructions, keys);
  return { proposal, vaultIndex, actions, unresolvedTables, created: createdAccounts(actions) };
}

/** Token accounts the message creates itself: owner and mint are in the instruction. */
function createdAccounts(actions: VaultAction[]): TokenAccounts {
  const out: TokenAccounts = new Map();
  for (const a of actions) {
    if (a.kind === "create_ata" && a.ata && a.owner && a.mint) {
      out.set(a.ata.toBase58(), { owner: a.owner, mint: a.mint });
    }
  }
  return out;
}

function destinationsToFetch(d: DecodedVault, allowedVaults: AllowedVault[]): PublicKey[] {
  return d.actions.flatMap((a) =>
    a.kind === "token_transfer" && a.destination && !derivedDestination(a, d.created, allowedVaults)
      ? [a.destination]
      : [],
  );
}

function proposalFindings(
  proposal: PendingProposal,
  decoded: DecodedVault | undefined,
  info: MultisigInfo,
  ctx: {
    multisigPda: PublicKey;
    allowedVaults: AllowedVault[];
    policy: ReviewPolicy;
    pricing: Pricing | null;
    tokens: Awaited<ReturnType<typeof loadTokenAccounts>>;
  },
): Finding[] {
  const { transaction, index } = proposal;
  if (transaction.kind === "config") {
    const txSource = rpcSource("config_transaction", proposal.fetchedAt);
    return configFindings(transaction.actions, { proposalIndex: index, current: info, txSource });
  }
  if (transaction.kind === "unsupported" || !decoded) {
    return [
      {
        proposalIndex: index,
        severity: "medium",
        kind: "unsupported_transaction",
        message:
          "the transaction is not a vault or config transaction (e.g. a batch); review it by hand",
        facts: [],
      },
    ];
  }
  const txSource = rpcSource("vault_transaction", proposal.fetchedAt);
  const unresolved: Finding[] = decoded.unresolvedTables.map((table) => ({
    proposalIndex: index,
    severity: "high",
    kind: "unresolved_accounts",
    message: `address lookup table ${short(table)} could not be read: some accounts are unknown`,
    facts: [
      {
        label: "lookup table",
        value: table,
        source: rpcSource("address_lookup_table", proposal.fetchedAt),
      },
    ],
  }));
  return [
    ...unresolved,
    ...vaultFindings(decoded.actions, {
      proposalIndex: index,
      vault: multisig.getVaultPda({ multisigPda: ctx.multisigPda, index: decoded.vaultIndex })[0],
      allowedVaults: ctx.allowedVaults,
      createdAccounts: decoded.created,
      tokenAccounts: ctx.tokens.accounts,
      pricing: ctx.pricing,
      policy: ctx.policy,
      txSource,
      tokenSource: ctx.tokens.source,
    }),
  ];
}

export function stageOf(
  proposal: { status: string; approvals: number },
  threshold: number,
): ProposalStage {
  if (proposal.status === "Approved") return "approved";
  return proposal.approvals === threshold - 1 ? "one_approval_from_execution" : "needs_approvals";
}

function stageFindings(proposal: PendingProposal, info: MultisigInfo): Finding[] {
  const stage = stageOf(proposal, info.threshold);
  if (stage === "needs_approvals") return [];
  const facts = [
    {
      label: "approvals",
      value: String(proposal.approvals),
      source: rpcSource("proposal", proposal.fetchedAt),
    },
    { label: "threshold", value: String(info.threshold), source: info.source },
  ];
  return [
    stage === "approved"
      ? {
          proposalIndex: proposal.index,
          severity: "info",
          kind: "approved_awaiting_execution",
          message: "approved: any member with Execute can run it now (after the time lock)",
          facts,
        }
      : {
          proposalIndex: proposal.index,
          severity: "info",
          kind: "one_approval_from_execution",
          message: "one approval from execution",
          facts,
        },
  ];
}

function sortBySeverity(findings: Finding[]): Finding[] {
  return findings.toSorted(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
  );
}
