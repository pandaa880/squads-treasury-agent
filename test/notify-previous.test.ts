import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fetchPreviousReport, MAX_REPORT_BYTES } from "../src/notify/previous.ts";

const reply = (body: string, status = 200) =>
  (async () => new Response(body, { status })) as typeof fetch;

describe("fetchPreviousReport", () => {
  it("returns null when the page has no report yet", async () => {
    expect(await fetchPreviousReport("https://x.test/", reply("", 404))).toBeNull();
  });

  it("rejects a report that fails the strict parser", async () => {
    await expect(fetchPreviousReport("https://x.test/", reply("{}"))).rejects.toThrow();
  });

  it("caps the body in bytes, not characters", async () => {
    // 3-byte characters: under the cap in characters, over it in bytes.
    const body = "€".repeat(Math.floor(MAX_REPORT_BYTES / 3) + 1);
    await expect(fetchPreviousReport("https://x.test/", reply(body))).rejects.toThrow(/too large/);
  });

  it("rejects a non-https URL", async () => {
    await expect(fetchPreviousReport("http://x.test/", reply("{}"))).rejects.toThrow(/https/);
  });

  it("resolves report.json next to a report.html REPORT_URL", async () => {
    const seen: string[] = [];
    await expect(
      fetchPreviousReport("https://owner.github.io/repo/report.html", (async (input) => {
        seen.push(new URL(String(input)).pathname);
        throw new Error("stop");
      }) as typeof fetch),
    ).rejects.toThrow("stop");
    expect(seen).toEqual(["/repo/report.json"]);
  });

  it("the workflow's REPORT_URL points at report.html", () => {
    const yml = readFileSync(new URL("../.github/workflows/agent.yml", import.meta.url), "utf8");
    const line = yml.split("\n").find((l) => l.includes("export REPORT_URL="));
    expect(line, "REPORT_URL line").toBeTruthy();
    expect(line!.trimEnd()).toMatch(/report\.html"$/);
  });
});
