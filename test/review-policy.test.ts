import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_SINGLE_TRANSFER_BPS,
  reviewPolicyFrom,
  validateReviewPolicy,
} from "../src/review/policy.ts";
import { pricingFromSnapshot } from "../src/review/pricing.ts";
import type { Snapshot } from "../src/treasury/snapshot.ts";

describe("review policy", () => {
  it("derives the allowlist from the policy's vaults, with a default size limit", () => {
    expect(reviewPolicyFrom({ vaults: { operating: 0, reserve: 1 } })).toEqual({
      allowedVaultIndexes: [0, 1],
      maxSingleTransferBps: DEFAULT_MAX_SINGLE_TRANSFER_BPS,
    });
  });

  it("reads a policy file, ignoring fields it does not use", () => {
    const policy = validateReviewPolicy({
      vaults: { operating: 2, reserve: 3 },
      monthlyBurnUsd: "20000",
      review: { maxSingleTransferBps: 2500 },
    });
    expect(policy).toEqual({ allowedVaultIndexes: [2, 3], maxSingleTransferBps: 2500n });
  });

  it("uses the default when the review section is absent", () => {
    expect(
      validateReviewPolicy({ vaults: { operating: 0, reserve: 1 } }).maxSingleTransferBps,
    ).toBe(DEFAULT_MAX_SINGLE_TRANSFER_BPS);
  });

  it.each([
    [null, /policy/],
    [{}, /vaults/],
    [{ vaults: { operating: -1, reserve: 1 } }, /vaults.operating/],
    [{ vaults: { operating: 0, reserve: 256 } }, /vaults.reserve/],
    [{ vaults: { operating: 0, reserve: 1 }, review: [] }, /review/],
    [{ vaults: { operating: 0, reserve: 1 }, review: { maxSingleTransferBps: 0 } }, /1..10000/],
    [{ vaults: { operating: 0, reserve: 1 }, review: { maxSingleTransferBps: 10.5 } }, /1..10000/],
  ])("rejects %j", (raw, error) => {
    expect(() => validateReviewPolicy(raw)).toThrow(error);
  });
});

describe("pricingFromSnapshot", () => {
  const source = { endpoint: "/onchain/simple/networks/solana/token_price", fetchedAt: "t1" };
  const holding = { vaultIndex: 0, symbol: "tUSDC", mint: "m1", priceMint: "p1", decimals: 6 };
  const snapshot = {
    takenAt: "t0",
    holdings: [
      { ...holding, amount: 5_000_000n, priceUsd: "1", valueMicroUsd: 5_000_000n },
      { ...holding, vaultIndex: 1, amount: 2_000_000n, priceUsd: "1", valueMicroUsd: 2_000_000n },
    ],
    market: {
      prices: { prices: new Map(), missing: [], source, fallbacks: new Map() },
      risk: new Map(),
      liquidity: new Map(),
      problems: [],
    },
    problems: [],
  } as unknown as Snapshot;

  it("sums every vault and keeps the price source for citations", () => {
    const pricing = pricingFromSnapshot(snapshot);
    expect(pricing.totalMicroUsd).toBe(7_000_000n);
    expect(pricing.complete).toBe(true);
    expect(pricing.byMint.get("m1")).toEqual({
      symbol: "tUSDC",
      decimals: 6,
      priceUsd: "1",
      priceSource: source,
    });
    expect(pricing.priceSource).toEqual(source);
    expect(pricing.totalSource).toEqual({ endpoint: "snapshot:treasury_total", fetchedAt: "t0" });
  });

  it("marks the total incomplete when a held token has no price", () => {
    const unpriced = { ...holding, mint: "m2", amount: 1n, priceUsd: null, valueMicroUsd: null };
    const pricing = pricingFromSnapshot({
      ...snapshot,
      holdings: [...snapshot.holdings, unpriced],
    });
    expect(pricing.complete).toBe(false);
  });
});
