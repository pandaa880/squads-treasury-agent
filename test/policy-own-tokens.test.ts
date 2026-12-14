import { describe, expect, it } from "vitest";
import { evaluate } from "../src/policy/evaluate.ts";
import { concentrationBreaches, tokenRiskBreaches } from "../src/policy/risk.ts";
import {
  holdWhole,
  NOW,
  testMarket,
  testPolicy,
  testSnapshot,
  TIME_LOCK_OK,
  TOKENS,
} from "./helpers/policy.ts";

const own = { ownTokens: [TOKENS.tJUP.priceMint] };
const reasons = (snapshot: ReturnType<typeof testSnapshot>, policy = testPolicy(own)) =>
  tokenRiskBreaches(snapshot, policy).flatMap((b) =>
    b.kind === "risky_token" && b.symbol === "tJUP" ? [b.reason] : [],
  );

// tJUP is 75% of the treasury: over the 50% concentration cap.
const overCap = () => testSnapshot([holdWhole(0, "tUSDC", 30_000n), holdWhole(1, "tJUP", 45_000n)]);

describe("ownTokens exemptions", () => {
  it("concentration breaches without ownTokens, not with the priceMint listed", () => {
    expect(concentrationBreaches(overCap(), testPolicy())).toMatchObject([{ symbol: "tJUP" }]);
    expect(concentrationBreaches(overCap(), testPolicy(own))).toEqual([]);
  });

  it("mint_authority is exempt for an own token; freeze_authority and low GT score still report", () => {
    const market = testMarket({
      risk: { tJUP: { mintAuthority: "yes", freezeAuthority: "yes", gtScore: "1" } },
    });
    const snapshot = testSnapshot([holdWhole(0, "tJUP", 10n)], market);
    expect(reasons(snapshot, testPolicy())).toContain("mint_authority");
    expect(reasons(snapshot)).toEqual(["freeze_authority", "low_gt_score"]);
  });

  it("thin_liquidity is exempt for an own token", () => {
    const snapshot = testSnapshot(
      [holdWhole(0, "tJUP", 1_000n)],
      testMarket({ topPoolUsd: { tJUP: "1000" } }),
    );
    const thin = (p = testPolicy()) =>
      tokenRiskBreaches(snapshot, p).filter((b) => b.kind === "thin_liquidity");
    expect(thin()).toHaveLength(1);
    expect(thin(testPolicy(own))).toEqual([]);
  });

  it("an own token still counts as non-stable in operating_volatility", () => {
    const snapshot = testSnapshot([holdWhole(0, "tUSDC", 10_000n), holdWhole(0, "tJUP", 45_000n)]);
    const plan = evaluate({ snapshot, policy: testPolicy(own), timeLock: TIME_LOCK_OK, now: NOW });
    expect(plan.breaches.map((b) => b.kind)).toContain("operating_volatility");
  });
});
