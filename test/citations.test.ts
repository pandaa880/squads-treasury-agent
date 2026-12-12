import { describe, expect, it } from "vitest";
import { checkCitations, findNumbers, normaliseNumber } from "../src/agent/citations.ts";
import type { Fact } from "../src/agent/types.ts";

const source = { endpoint: "/test", fetchedAt: "2026-12-12T00:00:00.000Z" };
const fact = (id: string, value: string): Fact => ({ id, label: `label ${id}`, value, source });

const FACTS = [
  fact("F1", "$12,000.50"),
  fact("F2", "62.5%"),
  fact("F3", "4,500 bps"),
  fact("F4", "1.2M"),
  fact("F5", "18,000 USDC"),
  fact("F6", "yes"),
  fact("F7", "-12.30%"),
];

const codes = (text: string) => checkCitations(text, FACTS).map((v) => v.code);

describe("normaliseNumber", () => {
  it("drops $, thousands separators and trailing fraction zeros", () => {
    expect(normaliseNumber("$12,000.50")).toEqual({ value: "12000.5", unit: "" });
    expect(normaliseNumber("007.000")).toEqual({ value: "7", unit: "" });
  });

  it("expands k/M/B suffixes exactly", () => {
    expect(normaliseNumber("1.2M")).toEqual({ value: "1200000", unit: "" });
    expect(normaliseNumber("3.25k")).toEqual({ value: "3250", unit: "" });
    expect(normaliseNumber("0.000001B")).toEqual({ value: "1000", unit: "" });
    expect(normaliseNumber("2bn")).toEqual({ value: "2000000000", unit: "" });
  });

  it("keeps % and bps as units and the minus sign", () => {
    expect(normaliseNumber("62.50 %")).toEqual({ value: "62.5", unit: "%" });
    expect(normaliseNumber("4,500bps")).toEqual({ value: "4500", unit: "bps" });
    expect(normaliseNumber("-12.30%")).toEqual({ value: "-12.3", unit: "%" });
    expect(normaliseNumber("+35%")).toEqual({ value: "35", unit: "%" });
    expect(normaliseNumber("-0")).toEqual({ value: "0", unit: "" });
  });

  it("returns null for text without a number", () => {
    expect(normaliseNumber("yes")).toBeNull();
  });
});

describe("findNumbers", () => {
  it("finds ints, decimals, separators, %, $, bps and suffixes", () => {
    const found = findNumbers("Have $1,200.5, need 3k, share 40% (4,000 bps), 7 and 0.25M.");
    expect(found.map((n) => n.text)).toEqual(["$1,200.5", "3k", "40%", "4,000 bps", "7", "0.25M"]);
  });

  it("ignores digits inside identifiers and citation markers", () => {
    expect(findNumbers("tUSDC2 and PEPE2 see [F12]")).toEqual([]);
  });

  it("treats a hyphen between numbers as a range, not a sign", () => {
    expect(findNumbers("10-20").map((n) => n.text)).toEqual(["10", "20"]);
  });

  it("finds numbers in dates and times", () => {
    expect(findNumbers("2026-12-12").length).toBeGreaterThan(0);
  });
});

describe("checkCitations", () => {
  it("passes text whose every number cites a matching fact", () => {
    const text =
      "The operating vault holds $12,000.50 [F1]; JUP is 62.5% [F2] (4,500 bps [F3]). " +
      "Liquidity 1,200,000 [F4], top-up 18,000 USDC [F5], freeze authority active [F6], change -12.3% [F7].";
    expect(checkCitations(text, FACTS)).toEqual([]);
  });

  it("accepts a short unit phrase between the number and its citation", () => {
    expect(codes("Planned top-up of 18,000 USDC to operating [F5].")).toEqual([]);
  });

  it("accepts several citations when one matches", () => {
    expect(codes("Share 62.5% [F1][F2].")).toEqual([]);
  });

  it("passes text with no numbers", () => {
    expect(codes("Hold: nothing to do.")).toEqual([]);
  });

  it("flags an uncited number", () => {
    expect(codes("The vault holds $12,000.50 today.")).toEqual(["uncited_number"]);
  });

  it("flags a number that does not match its cited fact", () => {
    expect(codes("The vault holds $13,000 [F1].")).toEqual(["mismatched_number"]);
    expect(codes("Share 62.5 bps [F2].")).toEqual(["mismatched_number"]);
    expect(codes("Share 62% [F2].")).toEqual(["mismatched_number"]);
  });

  it("flags a number cited to a non-numeric fact", () => {
    expect(codes("Freeze authority 1 [F6].")).toEqual(["mismatched_number"]);
  });

  it("flags unknown fact ids", () => {
    expect(codes("Fine [F99].")).toEqual(["unknown_fact"]);
    expect(codes("Holds 5 [F99].")).toEqual(["unknown_fact", "uncited_number"]);
  });

  it("flags a citation that is too far from its number", () => {
    expect(codes("JUP is 62.5% of the whole treasury today [F2].")).toEqual(["uncited_number"]);
  });

  it("rejects base58 addresses", () => {
    expect(codes("Send to Attacker111111111111111111111111111111111111 now.")).toEqual([
      "address_like",
    ]);
  });

  it("rejects signature- and transaction-like blobs", () => {
    const sig =
      "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
    expect(codes(`Signed ${sig}.`)).toEqual(["transaction_like"]);
    expect(
      codes(`Payload AQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4fICEiIyQlJicoKSorLC0uLzAx.`),
    ).toEqual(["transaction_like"]);
    expect(codes(`Hash 0xdeadbeefdeadbeefdeadbeef.`)).toEqual(["transaction_like"]);
  });
});
