import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The landing page is a static file copied to site/landing.html by `pnpm report:css`.
const html = readFileSync(new URL("../src/landing/landing.html", import.meta.url), "utf8");

describe("landing page", () => {
  it("links the shared stylesheet built by report:css", () => {
    expect(html).toContain('<link rel="stylesheet" href="report.css" />');
  });

  it("carries the CoinGecko attribution", () => {
    expect(html).toContain('href="https://www.coingecko.com/en/api/"');
    expect(html).toContain("Powered by CoinGecko API");
  });

  it("links the live report at the site root", () => {
    expect(html).toContain('href="./"');
  });

  it("ships no placeholders, scripts or inline styles", () => {
    expect(html).not.toMatch(/\[YOU|\[[A-Z]+\]|TODO/);
    expect(html).not.toMatch(/<script|style="/i);
  });

  it("links only to this site, in-page anchors or https URLs", () => {
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!);
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(
        href === "./" ||
          href === "report.css" ||
          href.startsWith("#") ||
          href.startsWith("https://"),
      ).toBe(true);
    }
  });

  it("opens external links without an opener", () => {
    const external = [...html.matchAll(/<a\b[^>]*href="https:[^"]*"[^>]*>/g)].map((m) => m[0]);
    for (const tag of external) expect(tag).toContain('rel="noopener noreferrer"');
  });

  it("contains no Solana address", () => {
    expect(html).not.toMatch(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/);
  });
});
