import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The landing page is a static file copied to site/index.html by `pnpm report:css`.
const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const html = read("../src/landing/landing.html");

/** Every href value, whatever the quote style. */
const hrefs = [...html.matchAll(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)].map(
  (m) => m[1] ?? m[2] ?? m[3] ?? "",
);

/** Same-site page, the stylesheet, an in-page anchor or an https URL. */
const allowed = (href: string): boolean =>
  href === "report.html" ||
  href === "report.css" ||
  href.startsWith("#") ||
  href.startsWith("https://");

describe("landing page build wiring", () => {
  it("report:css copies the page into site/", () => {
    const scripts = JSON.parse(read("../package.json")).scripts as Record<string, string>;
    expect(scripts["report:css"]).toContain("cp src/landing/landing.html site/index.html");
  });

  it("Tailwind scans the page for classes", () => {
    expect(read("../src/report/tailwind.css")).toContain('@source "../landing/landing.html";');
  });

  it("links the shared stylesheet built by report:css", () => {
    expect(html).toContain('<link rel="stylesheet" href="report.css" />');
  });
});

describe("landing page content", () => {
  it("carries the CoinGecko attribution as a link", () => {
    expect(html).toMatch(
      /<a\b[^>]*href="https:\/\/www\.coingecko\.com\/en\/api\/"[^>]*>\s*Powered by CoinGecko API\s*<\/a/,
    );
  });

  it("links the live report", () => {
    expect(hrefs).toContain("report.html");
  });

  it("ships no placeholders", () => {
    expect(html).not.toMatch(/\[[A-Z][A-Z0-9 _-]*\]|\b(?:TODO|FIXME|TBD)\b/i);
  });

  it("ships no scripts, style blocks, inline styles or inline handlers", () => {
    expect(html).not.toMatch(/<script\b|<style\b|\sstyle\s*=|\son[a-z]+\s*=/i);
  });

  it("contains no Solana address", () => {
    expect(html).not.toMatch(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/);
  });
});

describe("landing page links", () => {
  it("links only to this site, in-page anchors or https URLs", () => {
    expect(hrefs.length).toBeGreaterThan(0);
    expect(hrefs.filter((href) => !allowed(href))).toEqual([]);
  });

  it("every in-page anchor has a target", () => {
    const anchors = hrefs.filter((href) => href.startsWith("#"));
    expect(anchors.length).toBeGreaterThan(0);
    for (const anchor of anchors) expect(html).toContain(`id="${anchor.slice(1)}"`);
  });

  it("opens external links without an opener", () => {
    const external = [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']?https:[^>]*>/gi)].map(
      (m) => m[0],
    );
    expect(external.length).toBeGreaterThan(0);
    for (const tag of external) expect(tag).toContain('rel="noopener noreferrer"');
  });
});
