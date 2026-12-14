import { describe, expect, it } from "vitest";
import { fetchPreviousReport } from "../src/notify/previous.ts";

const ok =
  (body: string, status = 200) =>
  async () =>
    new Response(body, { status });

describe("fetchPreviousReport", () => {
  it("returns null when the page has no report yet", async () => {
    expect(await fetchPreviousReport("https://x.test/", ok("", 404) as typeof fetch)).toBeNull();
  });

  it("rejects a report that fails the strict parser", async () => {
    await expect(
      fetchPreviousReport("https://x.test/", ok("{}") as typeof fetch),
    ).rejects.toThrow();
  });

  it("rejects an oversized body and a non-https URL", async () => {
    const big = ok("x".repeat(256 * 1024 + 1)) as typeof fetch;
    await expect(fetchPreviousReport("https://x.test/", big)).rejects.toThrow(/too large/);
    await expect(fetchPreviousReport("http://x.test/", ok("{}") as typeof fetch)).rejects.toThrow(
      /https/,
    );
  });
});
