/**
 * Proposal review: what it reads and what it reports. Read-only: the review never votes, it only
 * tells members what a pending proposal would do before they approve it.
 */
import type { Source } from "../coingecko/parse.ts";

export type Severity = "critical" | "high" | "medium" | "info";

/** One number or address a finding rests on, with where it came from (for the D3 citation check). */
export type Fact = { label: string; value: string; source: Source };

export type FindingKind =
  | "outside_destination"
  | "unverified_destination"
  | "destination_has_outside_control"
  | "vault_funds_outside_account"
  | "large_transfer"
  | "large_outflow_total"
  | "unpriced_transfer"
  | "token_authority_change"
  | "token_delegate_approved"
  | "token_account_closed"
  | "token_burn"
  | "token_mint"
  | "confidential_transfer"
  | "transfer_hook_program"
  | "account_reassigned"
  | "unknown_program"
  | "unreviewed_instruction"
  | "unresolved_accounts"
  | "unsupported_transaction"
  | "unreadable_account"
  | "threshold_lowered"
  | "threshold_raised"
  | "threshold_unchanged"
  | "member_added_with_vote_or_execute"
  | "member_added"
  | "member_removed"
  | "time_lock_reduced"
  | "time_lock_increased"
  | "time_lock_unchanged"
  | "spending_limit_added"
  | "spending_limit_removed"
  | "rent_collector_changed"
  | "unknown_config_action"
  | "one_approval_from_execution"
  | "approved_awaiting_execution";

export type Finding = {
  proposalIndex: bigint;
  severity: Severity;
  kind: FindingKind;
  message: string;
  facts: Fact[];
};

export type ProposalStage = "needs_approvals" | "one_approval_from_execution" | "approved";

export type ProposalReview = {
  index: bigint;
  transactionKind: "vault" | "batch" | "config" | "unreadable";
  status: "Active" | "Approved" | "Executing" | "Unreadable";
  approvals: number;
  threshold: number;
  stage: ProposalStage;
  /** Most severe first. */
  findings: Finding[];
};

/** What the review checks against. Derived from the members' policy plus review-only fields. */
export type ReviewPolicy = {
  /** Vault indexes of this multisig that transfers may go to (invariant 3). */
  allowedVaultIndexes: number[];
  /** A single transfer above this share of the treasury's value is flagged (basis points). */
  maxSingleTransferBps: bigint;
};

export const SEVERITY_ORDER: readonly Severity[] = ["critical", "high", "medium", "info"];
