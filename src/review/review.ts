/**
 * Proposal review: reads every open proposal of a multisig, decodes what it would do and reports
 * findings for members to read before they approve. Read-only: it never votes.
 */
import {
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import type { PublicKey } from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
import { joinSources } from "../coingecko/parse.ts";
import { formatMicroUsd } from "../money/index.ts";
import { decodeVaultInstructions, type VaultAction } from "./decode-vault.ts";
import { short } from "./format.ts";
import { type LookupTables, resolveAccountKeys } from "./keys.ts";
import {
  type ChainAccounts,
  loadAccounts,
  loadLookupTables,
  loadMultisig,
  loadPendingProposals,
  type MultisigInfo,
  type PendingProposal,
  type VaultMessageRef,
} from "./load.ts";
import type { Pricing } from "./pricing.ts";
import { type AccountReader, rpcSource } from "./reader.ts";
import { configFindings } from "./rules-config.ts";
import { type AllowedVault, BPS, formatBps, type Outflow, vaultFindings } from "./rules-vault.ts";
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

type DecodedMessage = {
  ref: VaultMessageRef;
  actions: VaultAction[];
  unresolvedTables: string[];
};

type Shared = {
  multisigPda: PublicKey;
  allowedVaults: AllowedVault[];
  policy: ReviewPolicy;
  pricing: Pricing | null;
  chain: ChainAccounts;
  info: MultisigInfo;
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
  const decoded = new Map(pending.map((p) => [p.index, decodeMessages(p, tables)]));
  const chain = await loadAccounts(read, [...decoded.values()].flat().flatMap(accountsToRead));
  const shared: Shared = {
    multisigPda,
    allowedVaults,
    policy,
    pricing: args.pricing ?? null,
    chain,
    info,
  };

  const reviews = pending.map((proposal): ProposalReview => {
    const findings = proposalFindings(proposal, decoded.get(proposal.index) ?? [], shared);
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

function messagesOf(p: PendingProposal): VaultMessageRef[] {
  return p.transaction.kind === "vault" || p.transaction.kind === "batch"
    ? p.transaction.messages
    : [];
}

function lookupTableKeys(pending: PendingProposal[]): PublicKey[] {
  return pending
    .flatMap(messagesOf)
    .flatMap((m) => m.message.addressTableLookups.map((l) => l.accountKey));
}

function decodeMessages(proposal: PendingProposal, tables: LookupTables): DecodedMessage[] {
  return messagesOf(proposal).map((ref) => {
    const { keys, unresolvedTables } = resolveAccountKeys(ref.message, tables);
    return {
      ref,
      actions: decodeVaultInstructions(ref.message.instructions, keys),
      unresolvedTables,
    };
  });
}

/** Accounts whose on-chain state a rule needs: destinations, targets, hook and unknown-program accounts. */
function accountsToRead(d: DecodedMessage): PublicKey[] {
  return d.actions
    .flatMap((a): (PublicKey | null)[] => {
      switch (a.kind) {
        case "token_transfer":
          return [a.destination, ...a.extraAccounts];
        case "token_set_authority":
        case "token_approve":
        case "token_close":
        case "token_burn":
          return [a.account];
        case "unknown_program":
        case "other_instruction":
        case "unresolved_program":
        case "confidential_transfer":
          return a.accounts;
        default:
          return [];
      }
    })
    .filter((k): k is PublicKey => k !== null);
}

/**
 * Token accounts the message creates with a valid associated-token-account create: a token program
 * id and an address that matches the derivation. Only these are trusted without an on-chain read.
 */
function createdAccounts(
  actions: VaultAction[],
): Map<string, { owner: PublicKey; mint: PublicKey }> {
  const out = new Map<string, { owner: PublicKey; mint: PublicKey }>();
  for (const a of actions) {
    if (a.kind !== "create_ata" || !a.ata || !a.owner || !a.mint || !a.tokenProgram) continue;
    const program = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].find((p) =>
      p.equals(a.tokenProgram!),
    );
    if (!program) continue;
    if (!getAssociatedTokenAddressSync(a.mint, a.owner, true, program).equals(a.ata)) continue;
    out.set(a.ata.toBase58(), { owner: a.owner, mint: a.mint });
  }
  return out;
}

function proposalFindings(
  proposal: PendingProposal,
  decoded: DecodedMessage[],
  shared: Shared,
): Finding[] {
  const { index } = proposal;
  const finding = (
    severity: Finding["severity"],
    kind: Finding["kind"],
    message: string,
    facts: Finding["facts"],
  ): Finding => ({
    proposalIndex: index,
    severity,
    kind,
    message,
    facts,
  });
  const proposalFact = {
    label: "proposal account",
    value: proposal.proposalAccount.toBase58(),
    source: rpcSource("proposal", proposal.fetchedAt),
  };
  // An unreadable proposal is flagged, and its transaction is still reviewed below.
  const head =
    proposal.status === "Unreadable"
      ? [
          finding(
            "high",
            "unreadable_account",
            "the proposal account failed to decode; review it by hand",
            [proposalFact],
          ),
        ]
      : [];
  return [...head, ...transactionFindings(proposal, decoded, shared, finding, proposalFact)];
}

function transactionFindings(
  proposal: PendingProposal,
  decoded: DecodedMessage[],
  shared: Shared,
  finding: (
    severity: Finding["severity"],
    kind: Finding["kind"],
    message: string,
    facts: Finding["facts"],
  ) => Finding,
  proposalFact: Finding["facts"][number],
): Finding[] {
  const { transaction, index } = proposal;
  if (transaction.kind === "config") {
    const txSource = rpcSource("config_transaction", proposal.fetchedAt);
    return configFindings(transaction.actions, {
      proposalIndex: index,
      current: shared.info,
      txSource,
    });
  }
  if (transaction.kind === "unreadable") {
    return [
      finding("high", "unsupported_transaction", `${transaction.reason}; review it by hand`, [
        proposalFact,
        {
          label: "transaction account",
          value: transaction.account.toBase58(),
          source: rpcSource("transaction", proposal.fetchedAt),
        },
      ]),
    ];
  }
  const vault = multisig.getVaultPda({
    multisigPda: shared.multisigPda,
    index: transaction.vaultIndex,
  })[0];
  const batchSource = rpcSource("batch_transaction", proposal.fetchedAt);
  const unreadable = transaction.unreadable.map((u) =>
    finding(
      "high",
      "unreadable_account",
      `${u.label} is missing or failed to decode; review it by hand`,
      [{ label: "transaction account", value: u.account.toBase58(), source: batchSource }],
    ),
  );
  const perMessage = decoded.map((d) => messageFindings(proposal, d, vault, shared));
  const findings = [...unreadable, ...perMessage.flatMap((m) => m.findings)];
  return [
    ...findings,
    ...totalOutflowFinding(
      index,
      perMessage.flatMap((m) => m.outflows),
      shared,
      rpcSource(
        proposal.transaction.kind === "batch" ? "batch_transaction" : "vault_transaction",
        proposal.fetchedAt,
      ),
    ),
  ];
}

function messageFindings(
  proposal: PendingProposal,
  d: DecodedMessage,
  vault: PublicKey,
  shared: Shared,
) {
  const kind = proposal.transaction.kind === "batch" ? "batch_transaction" : "vault_transaction";
  const tableSource = rpcSource("address_lookup_table", proposal.fetchedAt);
  const prefix = d.ref.label === "vault transaction" ? "" : `${d.ref.label}: `;
  const unresolved: Finding[] = d.unresolvedTables.map((table) => ({
    proposalIndex: proposal.index,
    severity: "high",
    kind: "unresolved_accounts",
    message: `${prefix}address lookup table ${short(table)} could not be read: some accounts are unknown`,
    facts: [{ label: "lookup table", value: table, source: tableSource }],
  }));
  const result = vaultFindings(d.actions, {
    proposalIndex: proposal.index,
    label: d.ref.label,
    vault,
    allowedVaults: shared.allowedVaults,
    createdAccounts: createdAccounts(d.actions),
    chain: shared.chain,
    pricing: shared.pricing,
    policy: shared.policy,
    txSource: rpcSource(kind, proposal.fetchedAt),
  });
  return { findings: [...unresolved, ...result.findings], outflows: result.outflows };
}

/** Several outside transfers that each stay under the limit but together exceed it. */
function totalOutflowFinding(
  index: bigint,
  outflows: Outflow[],
  shared: Shared,
  txSource: Finding["facts"][number]["source"],
): Finding[] {
  const pricing = shared.pricing;
  if (outflows.length < 2 || !pricing || pricing.totalMicroUsd === 0n) return [];
  // Unpriced transfers can't be valued: judge the priced ones alone and say how many were left out.
  const priced = outflows.filter((o) => o !== null);
  const unpriced = outflows.length - priced.length;
  if (priced.length < 2) return []; // one transfer alone is judged by large_transfer
  const total = priced.reduce((sum, o) => sum + o.value, 0n);
  if (total * BPS <= shared.policy.maxSingleTransferBps * pricing.totalMicroUsd) return [];
  const share = formatBps(total, pricing.totalMicroUsd);
  // The total mixes the transfers' prices: cite every source they came from.
  const source = joinSources(priced.map((o) => o.source));
  return [
    {
      proposalIndex: index,
      severity: "high",
      kind: "large_outflow_total",
      message: `${priced.length} priced transfers leave the vaults for ${formatMicroUsd(total)} in total, ${share} bps of the treasury (limit ${shared.policy.maxSingleTransferBps} bps)${unpriced > 0 ? `; ${unpriced} more could not be priced` : ""}`,
      facts: [
        { label: "outside transfers", value: String(outflows.length), source: txSource },
        { label: "priced outside transfers", value: String(priced.length), source: txSource },
        { label: "total value (USD)", value: formatMicroUsd(total), source },
        {
          label: "treasury value (USD)",
          value: formatMicroUsd(pricing.totalMicroUsd),
          source: pricing.totalSource,
        },
        { label: "share of treasury (bps)", value: share, source: pricing.totalSource },
        {
          label: "limit (bps)",
          value: String(shared.policy.maxSingleTransferBps),
          source: { endpoint: "policy.json", fetchedAt: txSource.fetchedAt },
        },
        ...(unpriced > 0
          ? [
              {
                label: "outside transfers left out (no price)",
                value: String(unpriced),
                source: txSource,
              },
            ]
          : []),
      ],
    },
  ];
}

export function stageOf(
  proposal: { status: string; approvals: number },
  threshold: number,
): ProposalStage {
  if (proposal.status === "Approved" || proposal.status === "Executing") return "approved";
  return proposal.approvals >= Math.max(0, threshold - 1)
    ? "one_approval_from_execution"
    : "needs_approvals";
}

function stageFindings(proposal: PendingProposal, info: MultisigInfo): Finding[] {
  const stage = stageOf(proposal, info.threshold);
  if (stage === "needs_approvals" || proposal.status === "Unreadable") return [];
  const facts = [
    {
      label: "approvals",
      value: String(proposal.approvals),
      source: rpcSource("proposal", proposal.fetchedAt),
    },
    { label: "threshold", value: String(info.threshold), source: info.source },
  ];
  const approved = stage === "approved";
  return [
    {
      proposalIndex: proposal.index,
      severity: "info",
      kind: approved ? "approved_awaiting_execution" : "one_approval_from_execution",
      message: approved
        ? "approved: any member with Execute can run it now (after the time lock)"
        : "one approval from execution",
      facts,
    },
  ];
}

function sortBySeverity(findings: Finding[]): Finding[] {
  return findings.toSorted(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
  );
}
