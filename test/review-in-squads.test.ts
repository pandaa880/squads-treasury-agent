import { describe, expect, it } from "vitest";
import { messageButtons } from "../src/notify/telegram.ts";
import { parseRunReport } from "../src/report/parse.ts";
import { renderReport } from "../src/report/render.ts";
import { baseReport, issue } from "./helpers/redesign-report.ts";

const SQUADS = "https://backup.app.squads.so/#/transactions/";
const EXPLORER = "https://explorer.solana.com/address/P27?cluster=devnet";

const proposals = [
  { index: "#27", status: "already proposed", url: EXPLORER, summary: "move 7,684 tUSDC" },
];
const flagged = [
  {
    proposalIndex: "#31",
    severity: "critical",
    rule: "threshold_lowered",
    message: "lowers",
    url: EXPLORER,
  },
];

const report = (over: Record<string, unknown> = {}) =>
  baseReport({ issues: [issue({ tone: "vote" })], proposals, squadsUrl: SQUADS, ...over });

describe("Review in Squads", () => {
  it("Telegram review buttons open Squads, labelled with the proposal number", () => {
    const buttons = messageButtons(report({ reviewFindings: flagged })).flat();
    expect(buttons).toContainEqual({ text: "Review #31 in Squads", url: SQUADS });
    expect(buttons).toContainEqual({ text: "Review #27 in Squads", url: SQUADS });
  });

  it("falls back to the explorer link when no Squads url is set or it isn't https", () => {
    for (const squadsUrl of [undefined, "http://backup.app.squads.so/#/transactions/"]) {
      const buttons = messageButtons(report({ squadsUrl })).flat();
      expect(buttons).toContainEqual({ text: "Review #27", url: EXPLORER });
    }
  });

  it("the page offers Squads first and keeps the on-chain link", () => {
    const html = renderReport(report({ reviewFindings: flagged }));
    expect(html).toContain(`href="${SQUADS}"`);
    expect(html).toContain("Review #27 in Squads");
    expect(html).toContain("Review #31 in Squads");
    expect(html).toContain(`href="${EXPLORER}"`);
    expect(html).toContain("on-chain");
  });

  it("report.json keeps squadsUrl and rejects a non-string one", () => {
    expect(parseRunReport(JSON.parse(JSON.stringify(report()))).squadsUrl).toBe(SQUADS);
    const bad = JSON.parse(JSON.stringify(report()));
    bad.squadsUrl = 5;
    expect(() => parseRunReport(bad)).toThrow();
  });
});

describe("Telegram text with Squads buttons", () => {
  it("drops the explorer link from a row that already has a Review button", async () => {
    const { formatRunMessage } = await import("../src/notify/message.ts");
    const text = formatRunMessage(report());
    expect(text).toContain("already proposed #27");
    expect(text).not.toContain(EXPLORER);
  });

  it("keeps the link on a row without a button (a spend has no proposal number)", async () => {
    const { formatRunMessage } = await import("../src/notify/message.ts");
    const spent = {
      index: "—",
      status: "moved via spending limit",
      url: "https://explorer.solana.com/tx/S?cluster=devnet",
      summary: "move 100 tUSDC",
    };
    const text = formatRunMessage(report({ proposals: [...proposals, spent] }));
    expect(text).toContain("https://explorer.solana.com/tx/S?cluster=devnet");
  });
});
