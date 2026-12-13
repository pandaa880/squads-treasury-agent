// Spec-based adversarial tests for the report page (AGENTS.md invariants 7 and 9,
// docs/architecture.md report row, PR #8 review comments). Written from the spec, not the code.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseRunReport } from "../src/report/parse.ts";
import { renderReport } from "../src/report/render.ts";
import type { RunReport } from "../src/report/types.ts";

const base: RunReport = {
  generatedAt: "2026-12-12T09:30:00.000Z",
  cluster: "devnet",
  multisigLabel: "Demo treasury (devnet)",
  holdings: [{ vault: 0, symbol: "tUSDC", standsFor: "USDC", amount: "10", valueUsd: "10.00" }],
  breaches: [
    {
      kind: "concentration",
      text: "over cap",
      sources: [
        { endpoint: "https://api.coingecko.com/api/v3/x", fetchedAt: "2026-12-12T09:29:00.000Z" },
      ],
    },
  ],
  remedies: [{ kind: "transfer", text: "move" }],
  transfersBlocked: false,
  explanation: { text: "why", explainedBy: "template" },
  proposals: [{ index: "3", status: "Active", url: "https://app.squads.so/x", summary: "s" }],
  reviewFindings: [{ proposalIndex: "3", severity: "info", message: "m" }],
};

const empty: RunReport = {
  ...base,
  holdings: [],
  breaches: [],
  remedies: [],
  explanation: null,
  proposals: [],
  reviewFindings: [],
};

const HOSTILE = [
  "<script>alert(1)</script>",
  '"><img src=x onerror=alert(1)>',
  "' onmouseover='alert(1)",
  "&lt;already&amp;escaped&gt; & <b>",
  "</title><svg onload=alert(1)>",
  "javascript:alert(1)",
  "line1\n<script>x</script>\r\n<iframe src=//evil>",
  "‮<script>⁦⁩​‌‍﻿",
];

/** Clone `base` and overwrite every string field with `payload`. */
function withEverything(payload: string): RunReport {
  return {
    generatedAt: payload,
    cluster: "devnet",
    multisigLabel: payload,
    holdings: [
      { vault: 0, symbol: payload, standsFor: payload, amount: payload, valueUsd: payload },
    ],
    breaches: [
      { kind: payload, text: payload, sources: [{ endpoint: payload, fetchedAt: payload }] },
    ],
    remedies: [
      { kind: "transfer", text: payload },
      { kind: "alert", text: payload },
    ],
    transfersBlocked: true,
    explanation: { text: payload, explainedBy: "llm" },
    proposals: [{ index: payload, status: payload, url: payload, summary: payload }],
    reviewFindings: [{ proposalIndex: payload, severity: "info", message: payload }],
  };
}

/** Every attribute value of `name` in the document (quoted attributes only). */
function attrValues(html: string, name: string): string[] {
  return [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((m) => m[1]!);
}

/** Only the markup between < and > : text content is escaped data, so it cannot hold a live handler. */
const tagsOnly = (html: string): string =>
  (html.match(/<[^>]*>/g) ?? []).map((t) => t.replace(/"[^"]*"/g, '""')).join("\n");

describe("renderReport: hostile strings in every field (gaps beyond the per-field marker test)", () => {
  it.each(HOSTILE)("emits no executable markup for %j", (payload) => {
    const tags = tagsOnly(renderReport(withEverything(payload)));
    expect(tags).not.toMatch(/<(script|img|iframe|svg|object|base|marquee)\b/i);
    expect(tags).not.toMatch(/\son[a-z]+\s*=/i);
  });

  it("does not keep bidi override / isolate characters raw (trojan-source)", () => {
    const html = renderReport(
      withEverything("a\u202Eb\u2066c\u2067d\u2068e\u2069f\u202Dg\u202Ah\u202Bi\u202Cj"),
    );
    expect(html).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/);
  });

  it("does not keep zero-width characters raw", () => {
    const html = renderReport(withEverything("a\u200Bb\u200Cc\u200Dd\u2060e\uFEFFf"));
    expect(html).not.toMatch(/[\u200B-\u200D\u2060\uFEFF]/);
  });

  it("a newline plus </title> in the label cannot close the title", () => {
    const html = renderReport({ ...empty, multisigLabel: "a\n</title><script>x</script>" });
    expect(html.match(/<\/title>/g)).toHaveLength(1);
  });

  it("renders 100k-character strings in every field in full", () => {
    const big = "x".repeat(100_000);
    const html = renderReport(withEverything(big));
    expect(html.trimEnd().endsWith("</html>")).toBe(true);
    expect(html).toContain(big);
  });
});

describe("renderReport: links are https-only (variants beyond the existing data:/JAVASCRIPT:///https:// cases)", () => {
  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    " javascript:alert(1)",
    "\tjavascript:alert(1)",
    "java\nscript:alert(1)",
    "DATA:text/html;base64,PHNjcmlwdD4=",
    "\\\\evil.example\\x",
    "/relative/path",
    "http://app.squads.so/x",
    "ftp://x.test/",
    "vbscript:msgbox(1)",
    "blob:https://x.test/uuid",
    "https:",
    "https:// not-a-url",
    "https:///no-host",
    "https:javascript:alert(1)",
    "file:///etc/passwd",
    "",
  ])("never makes %j clickable", (url) => {
    const html = renderReport({
      ...base,
      proposals: [{ index: "1", status: "Active", url, summary: "s" }],
    });
    for (const href of attrValues(html, "href").filter((h) => h !== "report.css")) {
      const u = new URL(href.replaceAll("&amp;", "&"));
      expect(u.protocol, href).toBe("https:");
      expect(u.hostname, href).not.toBe("");
    }
  });

  it("a quote-laden https URL cannot add attributes to its anchor", () => {
    const html = renderReport({
      ...base,
      proposals: [
        { index: "1", status: "Active", url: 'https://x.test/" onclick="alert(1)', summary: "s" },
      ],
    });
    expect(tagsOnly(html)).not.toMatch(/\sonclick=/i);
  });
});

describe("parseRunReport: prototype pollution and enum lookups", () => {
  const goodJson = JSON.stringify(base);
  const ANCHOR = {
    root: "{",
    holding: '"holdings":[{',
    breach: '"breaches":[{',
    source: '"sources":[{',
    explanation: '"explanation":{',
    proposal: '"proposals":[{',
  } as const;
  const LOCATIONS = Object.keys(ANCHOR) as (keyof typeof ANCHOR)[];

  /** Real JSON text, so "__proto__" is an own key as in a hostile report.json. */
  function parseJson(loc: keyof typeof ANCHOR, key: string): unknown {
    return JSON.parse(
      goodJson.replace(ANCHOR[loc], `${ANCHOR[loc]}${JSON.stringify(key)}:{"polluted":"yes"},`),
    );
  }

  it.each(LOCATIONS)("never pollutes Object.prototype via __proto__ at %s", (loc) => {
    try {
      parseRunReport(parseJson(loc, "__proto__"));
    } catch {
      // rejecting is fine
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it.each(LOCATIONS)(
    "rejects an own __proto__ key at %s (spec checklist: parse rejects)",
    (loc) => {
      expect(() => parseRunReport(parseJson(loc, "__proto__"))).toThrow();
    },
  );

  it.each(LOCATIONS)(
    "does not copy an injected constructor/prototype key through (at %s)",
    (loc) => {
      for (const key of ["constructor", "prototype"]) {
        try {
          expect(JSON.stringify(parseRunReport(parseJson(loc, key)))).not.toContain("polluted");
        } catch {
          // rejecting is fine
        }
      }
    },
  );

  it.each<[string, (r: Record<string, any>) => void, string]>([
    ["cluster is __proto__", (r) => (r.cluster = "__proto__"), ".cluster"],
    ["cluster is constructor", (r) => (r.cluster = "constructor"), ".cluster"],
    ["remedy kind is toString", (r) => (r.remedies[0].kind = "toString"), ".remedies[0].kind"],
    [
      "severity is constructor",
      (r) => (r.reviewFindings[0].severity = "constructor"),
      ".reviewFindings[0].severity",
    ],
    [
      "severity is CRITICAL (case)",
      (r) => (r.reviewFindings[0].severity = "CRITICAL"),
      ".reviewFindings[0].severity",
    ],
    [
      "severity has trailing space",
      (r) => (r.reviewFindings[0].severity = "info "),
      ".reviewFindings[0].severity",
    ],
    [
      "explainedBy is toString",
      (r) => (r.explanation.explainedBy = "toString"),
      ".explanation.explainedBy",
    ],
    [
      "holdings is array-like object",
      (r) => (r.holdings = { length: 1, 0: r.holdings[0] }),
      ".holdings",
    ],
    ["holdings[0] is an array", (r) => (r.holdings[0] = []), ".holdings[0]"],
    ["vault is NaN", (r) => (r.holdings[0].vault = Number.NaN), ".holdings[0].vault"],
    [
      "vault is Infinity",
      (r) => (r.holdings[0].vault = Number.POSITIVE_INFINITY),
      ".holdings[0].vault",
    ],
    ["vault is [1]", (r) => (r.holdings[0].vault = [1]), ".holdings[0].vault"],
    ["valueUsd missing", (r) => delete r.holdings[0].valueUsd, ".holdings[0].valueUsd"],
    ["source is null", (r) => (r.breaches[0].sources[0] = null), ".breaches[0].sources[0]"],
    ["second proposal is a string", (r) => r.proposals.push("x"), ".proposals[1]"],
    ["transfersBlocked is 0", (r) => (r.transfersBlocked = 0), ".transfersBlocked"],
  ])("rejects %s with the field path", (_n, patch, path) => {
    const r = structuredClone(base) as Record<string, any>;
    patch(r);
    expect(() => parseRunReport(r)).toThrowError(path);
  });

  it.each<[string, unknown]>([
    ["null", null],
    ["an array", []],
    ["a function", () => 1],
    ["undefined", undefined],
  ])("rejects a report that is %s", (_n, v) => {
    expect(() => parseRunReport(v)).toThrow();
  });
});

describe("scripts/render-report.ts: output path guard (site/ only)", () => {
  const repo = resolve(import.meta.dirname, "..");
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  function run(input: string, output: string): { status: number; out: string } {
    try {
      const stdout = execFileSync("node", ["scripts/render-report.ts", input, output], {
        cwd: repo,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 30_000,
      });
      return { status: 0, out: stdout };
    } catch (e) {
      const err = e as { status?: number; stderr?: string; stdout?: string };
      return { status: err.status ?? -1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
    }
  }

  function inputFile(content: string): { input: string; dir: string } {
    const dir = mkdtempSync(join(tmpdir(), "report-guard-"));
    dirs.push(dir);
    const input = join(dir, "report.json");
    writeFileSync(input, content);
    return { input, dir };
  }

  it.each([
    ["an absolute path outside the repo", (d: string) => join(d, "out", "index.html")],
    ["the repo root", () => "spec-guard-root.html"],
    ["a sibling folder", () => "docs/spec-guard.html"],
    ["a site-prefixed sibling", () => "site-evil/index.html"],
    ["site/.. traversal", () => "site/../spec-guard-escaped.html"],
    ["a parent directory", () => "../spec-guard-escaped.html"],
  ])("refuses %s and writes nothing", (_name, out) => {
    const { input, dir } = inputFile(JSON.stringify(base));
    const output = out(dir);
    const res = run(input, output);
    expect(res.status, res.out).not.toBe(0);
    expect(existsSync(resolve(repo, output))).toBe(false);
    expect(existsSync(resolve(repo, "site-evil"))).toBe(false);
  });

  it("refuses to overwrite a source file and leaves it intact", () => {
    const { input } = inputFile(JSON.stringify(base));
    const target = resolve(repo, "src/report/render.ts");
    const before = readFileSync(target, "utf8");
    expect(run(input, "src/report/render.ts").status).not.toBe(0);
    expect(readFileSync(target, "utf8")).toBe(before);
  });

  it.each([
    ["a report failing validation", JSON.stringify({ ...base, cluster: "mainnet" })],
    ["non-JSON input", "{not json"],
  ])("writes nothing for %s", (_n, content) => {
    const { input } = inputFile(content);
    const res = run(input, "site/spec-guard-never-written.html");
    expect(res.status).not.toBe(0);
    expect(existsSync(resolve(repo, "site/spec-guard-never-written.html"))).toBe(false);
  });
});
