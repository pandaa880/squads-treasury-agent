import { describe, expect, it } from "vitest";
import { sumTokenAmounts } from "../src/treasury/balances.ts";

const account = (amount: unknown) => ({ parsed: { info: { tokenAmount: { amount } } } });

describe("sumTokenAmounts", () => {
  // Review finding: tokens held outside the vault's associated account used to count as 0.
  it("adds every token account the vault owns for a mint, exactly", () => {
    expect(sumTokenAmounts([account("18446744073709551615"), account("1")])).toBe(
      18446744073709551616n,
    );
    expect(sumTokenAmounts([])).toBe(0n);
  });

  // RPC is untrusted: malformed data must stop the snapshot, not count as 0.
  it.each([[undefined], [12], ["1.5"], ["-1"]])("rejects amount %j", (amount) => {
    expect(() => sumTokenAmounts([account(amount)])).toThrow(/unexpected token account data/);
  });
});
