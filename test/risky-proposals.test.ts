import { describe, expect, it } from "vitest";
import { formatRunMessage } from "../src/notify/message.ts";
import { messageButtons } from "../src/notify/telegram.ts";
import { parseRunReport } from "../src/report/parse.ts";
import { renderReport } from "../src/report/render.ts";
import { riskyProposals } from "../src/report/review-cards.ts";
import { baseReport, issue } from "./helpers/redesign-report.ts";

const URL17 = "https://explorer.solana.com/address/P17?cluster=devnet";
const URL18 = "https://explorer.solana.com/address/P18?cluster=devnet";

const finding = (
  index: string,
  severity: string,
  rule: string,
  message: string,
  url?: string,
  facts?: { label: string; value: string }[],
) => ({
  proposalIndex: index,
  severity,
  rule,
  message,
  ...(url ? { url } : {}),
  ...(facts ? { facts } : {}),
});

const fact = (label: string, value: string) => ({ label, value });

/** The demo's two attacker proposals, findings in the order the review emits them. */
const attack = [
  finding("#17", "high", "outside_destination", "sends 54,148.53 tUSDC to 4YWU...KTKJ", URL17),
  finding("#17", "high", "large_transfer", "moves $54,284.42, 3238.5 bps of the treasury", URL17),
  finding("#17", "medium", "vault_funds_outside_account", "the vault pays rent outside", URL17),
  finding("#17", "info", "one_approval_from_execution", "one approval from execution", URL17),
  finding("#18", "critical", "member_added_with_vote_or_execute", "adds member 4YWU...KTKJ", URL18),
  finding("#18", "critical", "threshold_lowered", "lowers the threshold from 2 to 1", URL18),
  finding("#18", "info", "one_approval_from_execution", "one approval from execution", URL18),
];

const report = (over: Record<string, unknown> = {}) =>
  baseReport({
    issues: [issue({ key: "thin_liquidity:tJUP", headline: "tJUP pool share", tone: "watch" })],
    reviewFindings: attack,
    ...over,
  });

describe("riskyProposals", () => {
  it("groups findings per proposal, most dangerous proposal first, info rows dropped", () => {
    const groups = riskyProposals(attack as never);
    expect(groups.map((g) => g.index)).toEqual(["#18", "#17"]);
    expect(groups[1]!.findings.map((f) => f.severity)).toEqual(["high", "high", "medium"]);
    expect(groups[0]!.findings).toHaveLength(2);
  });

  it("names what each proposal does and how close it is to executing", () => {
    const [p18, p17] = riskyProposals(attack as never);
    expect(p18!.title).toBe("Changes who controls the treasury");
    expect(p17!.title).toBe("Sends funds outside the multisig");
    expect(p18!.verdict).toBe("Do not approve");
    expect(p18!.stage).toMatch(/one more approval/i);
    expect(p18!.url).toBe(URL18);
  });

  it("asks only for a check when the worst finding is medium", () => {
    const [p] = riskyProposals([
      finding("#9", "medium", "unpriced_transfer", "can't price it"),
    ] as never);
    expect(p!.verdict).toBe("Check before approving");
    expect(p!.stage).toBeNull();
  });

  it("leaves out proposals with only info findings", () => {
    expect(
      riskyProposals([finding("#9", "info", "one_approval_from_execution", "x")] as never),
    ).toEqual([]);
  });

  it("has no headline when the proposal has no allowlisted figure", () => {
    const [p] = riskyProposals(attack as never);
    expect(p!.figure).toBeNull();
  });
});

const groups = (rows: ReturnType<typeof finding>[]) => riskyProposals(rows as never);

describe("risky proposal figures: only real risk, one finding at a time", () => {
  it("ignores an info threshold_unchanged and headlines nothing from it", () => {
    const [p] = groups([
      finding("#7", "info", "threshold_unchanged", "keeps the threshold at 2", undefined, [
        fact("current threshold", "2"),
        fact("new threshold", "2"),
      ]),
      finding("#7", "high", "outside_destination", "sends funds outside"),
    ]);
    expect(p!.figure).toBeNull();
  });

  it("prefers the total outflow over a single transfer", () => {
    const [p] = groups([
      finding("#8", "high", "large_transfer", "m", undefined, [
        fact("transfer value (USD)", "$900.00"),
        fact("share of treasury (bps)", "900"),
        fact("limit (bps)", "1000"),
      ]),
      finding("#8", "high", "large_outflow_total", "m", undefined, [
        fact("total value (USD)", "$1,800.00"),
        fact("share of treasury (bps)", "1800"),
        fact("limit (bps)", "1000"),
      ]),
    ]);
    expect(p!.figure).toEqual({
      value: "$1,800.00",
      context: "18.00% of the treasury in total, limit 10.00%",
    });
  });

  it("picks the largest of several large transfers", () => {
    const [p] = groups([
      finding("#9", "high", "large_transfer", "m", undefined, [
        fact("transfer value (USD)", "$1,200.00"),
        fact("share of treasury (bps)", "1200"),
        fact("limit (bps)", "1000"),
      ]),
      finding("#9", "high", "large_transfer", "m", undefined, [
        fact("transfer value (USD)", "$3,100.00"),
        fact("share of treasury (bps)", "3100.5"),
        fact("limit (bps)", "1000"),
      ]),
    ]);
    expect(p!.figure).toEqual({
      value: "$3,100.00",
      context: "31.01% of the treasury, limit 10.00%",
    });
  });

  it("counts only risky member adds and takes permissions from the worst", () => {
    const [p] = groups([
      finding("#10", "info", "member_added", "adds an Initiate-only member", undefined, [
        fact("permissions", "Initiate"),
      ]),
      finding("#10", "critical", "member_added_with_vote_or_execute", "m", undefined, [
        fact("permissions", "Initiate, Vote, Execute"),
      ]),
    ]);
    expect(p!.figure).toEqual({ value: "+1 member", context: "with Initiate, Vote, Execute" });
  });
});

describe("risky proposal figures", () => {
  it("headlines transfer value with share and limit from the large_transfer finding", () => {
    const [p] = groups([
      finding("#4", "high", "outside_destination", "out", undefined, [
        fact("transfer value (USD)", "$54,185.36"),
      ]),
      finding("#4", "high", "large_transfer", "m", undefined, [
        fact("transfer value (USD)", "$54,185.36"),
        fact("share of treasury (bps)", "3112.9"),
        fact("limit (bps)", "1000"),
      ]),
    ]);
    expect(p!.figure).toEqual({
      value: "$54,185.36",
      context: "31.13% of the treasury, limit 10.00%",
    });
  });

  it("never mixes facts from different findings", () => {
    const [p] = groups([
      finding("#4", "high", "large_transfer", "m", undefined, [
        fact("transfer value (USD)", "$54,185.36"),
        fact("limit (bps)", "1000"),
      ]),
      finding("#4", "high", "outside_destination", "out", undefined, [
        fact("share of treasury (bps)", "3112.9"),
      ]),
    ]);
    expect(p!.figure).toEqual({ value: "$54,185.36", context: "leaves the allowlisted vaults" });
  });

  it("headlines a transfer that leaves the allowlisted vaults when share is missing", () => {
    const [p] = groups([
      finding("#4", "high", "outside_destination", "m", undefined, [
        fact("transfer value (USD)", "$10.00"),
      ]),
    ]);
    expect(p!.figure).toEqual({ value: "$10.00", context: "leaves the allowlisted vaults" });
  });

  it("headlines a transfer value on its own", () => {
    const [p] = groups([
      finding("#4", "high", "large_transfer", "m", undefined, [
        fact("transfer value (USD)", "$10.00"),
      ]),
    ]);
    expect(p!.figure).toEqual({ value: "$10.00", context: "transfer value" });
  });

  it("headlines a threshold change", () => {
    const [p] = groups([
      finding("#4", "critical", "threshold_lowered", "m", undefined, [
        fact("current threshold", "2"),
        fact("new threshold", "1"),
      ]),
    ]);
    expect(p!.figure).toEqual({ value: "2 → 1", context: "approvals needed to move funds" });
  });

  it.each(["member_added", "member_added_with_vote_or_execute"])(
    "headlines a member added for %s",
    (rule) => {
      const [p] = groups([
        finding("#4", "critical", rule, "m", undefined, [fact("permissions", "Initiate, Vote")]),
      ]);
      expect(p!.figure).toEqual({ value: "+1 member", context: "with Initiate, Vote" });
    },
  );

  it("prefers a threshold change over permissions, and ignores permissions on other rules", () => {
    const [changed, other] = groups([
      finding("#8", "critical", "member_added", "m", undefined, [fact("permissions", "Initiate")]),
      finding("#8", "critical", "threshold_lowered", "m", undefined, [
        fact("current threshold", "2"),
        fact("new threshold", "1"),
      ]),
      finding("#7", "medium", "member_removed", "m", undefined, [fact("permissions", "Initiate")]),
    ]);
    expect(changed!.figure).toEqual({ value: "2 → 1", context: "approvals needed to move funds" });
    expect(other!.figure).toBeNull();
  });

  it("leaves the card without a figure when a basis-point fact is not a decimal", () => {
    const [p] = groups([
      finding("#4", "high", "large_transfer", "m", undefined, [
        fact("transfer value (USD)", "$10.00"),
        fact("share of treasury (bps)", "nope"),
        fact("limit (bps)", "1000"),
      ]),
    ]);
    expect(p!.figure).toEqual({ value: "$10.00", context: "transfer value" });
  });
});

describe("report page", () => {
  it("counts proposals, not findings, in the header", () => {
    const html = renderReport(report());
    expect(html).toContain("2 proposals: do not approve");
    expect(html).not.toMatch(/4 pending proposals/);
  });

  it("shows one card per risky proposal with a review button", () => {
    const html = renderReport(report());
    expect(html.match(/data-risky-proposal/g)).toHaveLength(2);
    expect(html.indexOf("#18")).toBeLessThan(html.indexOf("#17"));
    expect(html).toContain("Changes who controls the treasury");
    expect(html).toContain(`href="${URL18}"`);
    expect(html).toContain("Review #18");
  });

  it("drops a non-https link instead of rendering it", () => {
    const bad = attack.map((f) => ({ ...f, url: "javascript:alert(1)" }));
    const html = renderReport(report({ reviewFindings: bad }));
    expect(html).not.toContain("javascript:");
  });
});

describe("report.json", () => {
  it("round-trips the finding url and rejects a non-string url", () => {
    const parsed = parseRunReport(JSON.parse(JSON.stringify(report())));
    expect(parsed.reviewFindings[0]!.url).toBe(URL17);
    const bad = JSON.parse(JSON.stringify(report()));
    bad.reviewFindings[0].url = 5;
    expect(() => parseRunReport(bad)).toThrow();
  });
});

describe("Telegram message", () => {
  it("groups findings per proposal and hides none of them", () => {
    const text = formatRunMessage(report());
    expect(text).toContain("2 proposals: do not approve");
    expect(text).toMatch(/Do not approve #18[^\n]*\n[^\n]*adds member[\s\S]*lowers the threshold/);
    expect(text).toContain("Do not approve #17");
    expect(text).not.toMatch(/and \d+ more/);
    expect(text.indexOf("#18")).toBeLessThan(text.indexOf("#17"));
  });

  it("puts a Review button on each risky proposal, before the report button", () => {
    const rows = messageButtons(report(), "https://example.org/report/");
    const texts = rows.flat().map((b) => b.text);
    expect(texts.slice(0, 2)).toEqual(["Review #18", "Review #17"]);
    expect(texts.at(-1)).toBe("Open full report");
  });

  it("leaves out the model's why line when it only repeats the proposal findings", () => {
    const withWhy = report({
      summary: [{ text: "Review findings also flag a member added.", cites: [] }],
    });
    expect(formatRunMessage(withWhy)).not.toContain("Why (");
  });

  it("keeps the why line when a treasury issue needs action", () => {
    const withWhy = report({
      issues: [issue({ tone: "vote" })],
      summary: [{ text: "Runway is short.", cites: [] }],
    });
    expect(formatRunMessage(withWhy)).toContain("Why (");
  });
});

const padded = (index: string) =>
  Array.from({ length: 15 }, (_, i) =>
    finding(index, "critical", "member_added", `${"x".repeat(200)} finding ${i}`, URL18),
  );

describe("review round 1", () => {
  it("keeps every proposal's warning when an attacker pads it with findings", () => {
    const text = formatRunMessage(
      report({
        reviewFindings: [...padded("#21"), ...padded("#22"), ...padded("#23")],
        issues: [issue({ tone: "vote" })],
      }),
    );
    for (const n of ["#21", "#22", "#23"]) expect(text).toContain(`Do not approve ${n}`);
    expect(text).toContain("finding 0");
    expect(text).toContain("and 12 more");
    expect(text).toContain("SOL concentration");
  });

  it("says 1 more flagged proposal, singular", () => {
    const four = ["#1", "#2", "#3", "#4"].map((n) => finding(n, "high", "large_transfer", "m"));
    expect(formatRunMessage(report({ reviewFindings: four }))).toContain(
      "and 1 more flagged proposal (see the report)",
    );
  });

  it("renders the headline figure under the title and escapes it", () => {
    const html = renderReport(
      report({
        reviewFindings: [
          finding("#4", "high", "large_transfer", "big", URL18, [
            fact("transfer value (USD)", "$1<script>"),
            fact("share of treasury (bps)", "3112.9"),
            fact("limit (bps)", "1000"),
          ]),
        ],
      }),
    );
    expect(html).toContain(
      '<p class="mt-3 flex flex-wrap items-baseline gap-x-2"><span class="text-2xl/8 font-semibold tracking-tight tabular-nums text-zinc-950 dark:text-white">$1&lt;script&gt;</span><span class="text-sm text-zinc-600 dark:text-zinc-400 wrap-anywhere text-pretty">31.13% of the treasury, limit 10.00%</span></p>',
    );
    expect(html).not.toContain("$1<script>");
  });

  it("escapes finding text and index in the card", () => {
    const evil = [
      finding(
        '#7"><img src=x onerror=alert(1)>',
        "critical",
        "member_added",
        '<img src=x onerror=alert(1)>"',
        URL18,
      ),
    ];
    const html = renderReport(report({ reviewFindings: evil }));
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("renders an old-report card without a button, and Telegram falls back to the proposals url", () => {
    const old = [{ proposalIndex: "#5", severity: "high", message: "old finding" }];
    const proposals = [{ index: "#5", status: "proposed", url: URL17, summary: "s" }];
    const html = renderReport(report({ reviewFindings: old, proposals }));
    expect(html).toMatch(/data-risky-proposal[^]*old finding/);
    const texts = messageButtons(report({ reviewFindings: old, proposals })).flat();
    expect(texts).toContainEqual({ text: "Review #5", url: URL17 });
  });

  it("dedupes a flagged proposal that is also listed, and caps review buttons", () => {
    const two = ["#1", "#2"].map((n) =>
      finding(n, "high", "large_transfer", "m", `https://example.org/${n.slice(1)}`),
    );
    const proposals = [
      { index: "#1", status: "proposed", url: "https://example.org/1", summary: "s" },
    ];
    const deduped = messageButtons(report({ reviewFindings: two, proposals })).flat();
    expect(deduped.map((b) => b.text)).toEqual(["Review #2", "Review #1"]);
    const many = ["#1", "#2", "#3", "#4", "#5", "#6"].map((n) =>
      finding(n, "high", "large_transfer", "m", `https://example.org/${n.slice(1)}`),
    );
    expect(messageButtons(report({ reviewFindings: many })).flat()).toHaveLength(4);
  });

  it("keeps a javascript: url out of the Telegram buttons", () => {
    const bad = attack.map((f) => ({ ...f, url: "javascript:alert(1)" }));
    const urls = messageButtons(report({ reviewFindings: bad }))
      .flat()
      .map((b) => b.url);
    expect(urls.join(" ")).not.toContain("javascript:");
  });

  it("orders u64 proposal indexes exactly", () => {
    const big = [
      finding("—", "high", "large_transfer", "c"),
      finding("#9007199254740992", "high", "large_transfer", "b"),
      finding("#9007199254740993", "high", "large_transfer", "a"),
    ];
    expect(riskyProposals(big as never).map((g) => g.index)).toEqual([
      "#9007199254740993",
      "#9007199254740992",
      "—",
    ]);
  });
});
