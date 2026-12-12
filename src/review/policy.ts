/**
 * The review's policy: derived from the members' policy (`vaults`, PR #7's `Policy`) plus
 * review-only fields with defaults.
 * TODO(orchestrator): fold review fields into policy.json after PR #7 merges.
 */
import type { ReviewPolicy } from "./types.ts";

/** 10%: one transfer moving more than this share of the treasury needs a closer look. */
export const DEFAULT_MAX_SINGLE_TRANSFER_BPS = 1000n;

/** The slice of PR #7's `Policy` the review reads. */
export type PolicyVaults = { vaults: { operating: number; reserve: number } };

export type ReviewOverrides = { maxSingleTransferBps?: bigint };

export function reviewPolicyFrom(
  policy: PolicyVaults,
  overrides: ReviewOverrides = {},
): ReviewPolicy {
  const { operating, reserve } = policy.vaults;
  return {
    allowedVaultIndexes: [...new Set([operating, reserve])],
    maxSingleTransferBps: overrides.maxSingleTransferBps ?? DEFAULT_MAX_SINGLE_TRANSFER_BPS,
  };
}

/**
 * Checks a parsed policy file (`{ vaults, review?: { maxSingleTransferBps } }`); throws with the
 * field name on the first problem. Extra fields (the rest of PR #7's policy) are ignored.
 */
export function validateReviewPolicy(raw: unknown): ReviewPolicy {
  const root = asObject(raw, "policy");
  const vaults = asObject(root.vaults, "vaults");
  const policy = {
    vaults: {
      operating: vaultIndex(vaults.operating, "vaults.operating"),
      reserve: vaultIndex(vaults.reserve, "vaults.reserve"),
    },
  };
  if (root.review === undefined) return reviewPolicyFrom(policy);
  const review = asObject(root.review, "review");
  if (review.maxSingleTransferBps === undefined) return reviewPolicyFrom(policy);
  return reviewPolicyFrom(policy, {
    maxSingleTransferBps: bps(review.maxSingleTransferBps, "review.maxSingleTransferBps"),
  });
}

function asObject(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function vaultIndex(value: unknown, field: string): number {
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 255) {
    throw new Error(`${field} must be an integer 0..255`);
  }
  return value as number;
}

function bps(value: unknown, field: string): bigint {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 10_000) {
    throw new Error(`${field} must be an integer 1..10000`);
  }
  return BigInt(value as number);
}
