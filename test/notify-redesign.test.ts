import { describe, expect, it } from "vitest";
import { formatRunMessage } from "../src/notify/message.ts";
import { messageButtons, sendTelegram } from "../src/notify/telegram.ts";
import { baseReport, issue } from "./helpers/redesign-report.ts";

const proposal = (index: string, url: string) => ({ index, status: "Active", url, summary: "s" });

describe("formatRunMessage verdict format", () => {
  it("opens with needs attention when there are issues", () => {
    const r = baseReport({ issues: [issue()] });
    expect(formatRunMessage(r, {}).split("\n")[0]).toBe("Demo treasury (devnet) needs attention");
  });

  it("opens with within policy when there are none", () => {
    const r = baseReport({ issues: [] });
    expect(formatRunMessage(r, {}).split("\n")[0]).toBe("Demo treasury (devnet) is within policy");
  });

  it("adds New: and Resolved: lines from changes", () => {
    const msg = formatRunMessage(baseReport({ issues: [issue()] }), {
      changes: { notify: true, added: ["a"], resolved: ["b"] },
    });
    expect(msg).toMatch(/^New:/m);
    expect(msg).toMatch(/^Resolved:/m);
  });

  it("lists issues in rank order as Headline: value (target)", () => {
    const r = baseReport({
      issues: [
        issue({ headline: "First", value: "1%", target: "max 2%" }),
        issue({ headline: "Second", rank: 2 }),
      ],
    });
    const msg = formatRunMessage(r, {});
    expect(msg).toContain("First: 1% (max 2%)");
    expect(msg.indexOf("First")).toBeLessThan(msg.indexOf("Second"));
  });

  it("lists at most 5 issues", () => {
    const issues = Array.from({ length: 8 }, (_, i) => issue({ headline: `Hd${i}`, rank: i }));
    const msg = formatRunMessage(baseReport({ issues }), {});
    expect(msg).toContain("Hd4");
    expect(msg).not.toContain("Hd5");
  });

  it("never shows [F markers and credits CoinGecko", () => {
    const r = baseReport({
      issues: [issue()],
      summary: [{ text: "x [F3]", cites: ["F3"] }],
      explanation: { text: "why [F3]", explainedBy: "llm" },
    });
    const msg = formatRunMessage(r, {});
    expect(msg).not.toContain("[F");
    expect(msg).toContain("CoinGecko");
  });

  it("stays within 4000 chars with 50 long issues", () => {
    const long = "x".repeat(500);
    const issues = Array.from({ length: 50 }, (_, i) =>
      issue({ headline: long, value: long, target: long, rank: i }),
    );
    const msg = formatRunMessage(baseReport({ issues }), { reportUrl: "https://e.com/r" });
    expect(msg.length).toBeLessThanOrEqual(4000);
  });
});

describe("formatRunMessage safety", () => {
  it("keeps the attribution footer even under a tiny limit", () => {
    const msg = formatRunMessage(baseReport({ issues: [issue({ headline: "h".repeat(900) })] }), {
      maxChars: 120,
    });
    expect(msg.length).toBeLessThanOrEqual(120);
    expect(msg).toContain("Powered by CoinGecko API");
  });

  it("counts UTF-16 units under a tiny limit, even with emoji", () => {
    const msg = formatRunMessage(
      baseReport({ multisigLabel: "🏦".repeat(200), issues: [issue()] }),
      { maxChars: 120 },
    );
    expect(msg.length).toBeLessThanOrEqual(120);
  });

  it("keeps a proposal link in the text when it gets no button", () => {
    const proposals = Array.from({ length: 6 }, (_, i) =>
      proposal(String(i + 1), `https://s/${i}`),
    );
    const msg = formatRunMessage(baseReport({ issues: [issue()], proposals }), {});
    expect(msg).not.toContain("https://s/0");
    expect(msg).toContain("https://s/5");
  });

  it("names resolved issues like the cards, not by rule id", () => {
    const msg = formatRunMessage(baseReport({ issues: [issue()] }), {
      changes: {
        notify: true,
        added: [],
        resolved: ["operating_runway:1", "operating_volatility:1", "thin_liquidity:M:1"],
      },
    });
    expect(msg).toContain("Resolved: Runway, Price exposure, Pool share");
  });

  it("says needs attention when only a pending proposal is flagged", () => {
    const r = baseReport({
      issues: [],
      reviewFindings: [{ proposalIndex: "#3", severity: "critical", message: "m" }],
    });
    expect(formatRunMessage(r, {}).split("\n")[0]).toMatch(/needs attention$/);
  });
});

describe("messageButtons", () => {
  it("makes Review #N rows for https proposals (max 4) and an Open full report row", () => {
    const proposals = Array.from({ length: 6 }, (_, i) =>
      proposal(String(i + 1), `https://s/${i}`),
    );
    const flat = messageButtons(baseReport({ proposals }), "https://e.com/r").flat();
    expect(flat.filter((b) => b.text.startsWith("Review #"))).toHaveLength(4);
    expect(flat.map((b) => b.text)).toContain("Review #1");
    expect(flat.map((b) => b.text)).toContain("Open full report");
  });

  it("never emits a non-https url", () => {
    const r = baseReport({ proposals: [proposal("1", "http://x"), proposal("2", "javascript:1")] });
    expect(messageButtons(r, "http://e.com").flat()).toEqual([]);
  });
});

const capture = () => {
  const bodies: Record<string, unknown>[] = [];
  const fetchFn = (async (_u: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return { ok: true, status: 200 };
  }) as unknown as typeof fetch;
  return { bodies, fetchFn };
};

describe("sendTelegram buttons", () => {
  const config = { token: "T", chatId: "C" };
  it("sends reply_markup.inline_keyboard when buttons are given", async () => {
    const { bodies, fetchFn } = capture();
    const buttons = [[{ text: "Open full report", url: "https://e.com" }]];
    await sendTelegram("hi", config, fetchFn, buttons);
    expect(bodies[0].reply_markup).toEqual({ inline_keyboard: buttons });
  });

  it("resends without buttons when Telegram rejects them", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetchFn = (async (_u: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return { ok: bodies.length > 1, status: bodies.length > 1 ? 200 : 400 };
    }) as unknown as typeof fetch;
    await sendTelegram("hi", config, fetchFn, [[{ text: "x", url: "https://e.com" }]]);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).not.toHaveProperty("reply_markup");
  });

  it("omits reply_markup without buttons", async () => {
    const { bodies, fetchFn } = capture();
    await sendTelegram("hi", config, fetchFn);
    expect(bodies[0]).not.toHaveProperty("reply_markup");
  });
});
