import { describe, expect, it } from "vitest";
import { escapeAnnotation } from "../src/runner/annotation.ts";

describe("escapeAnnotation", () => {
  it("encodes %, CR and LF so text can't start a new workflow command", () => {
    const out = escapeAnnotation("100% down\r\n::add-mask::x");
    expect(out).toBe("100%25 down%0D%0A::add-mask::x");
    expect(out).not.toMatch(/[\r\n]/);
  });
});

describe("notifyFailed in report.json", () => {
  it("round-trips and is checked as a boolean", async () => {
    const { parseRunReport } = await import("../src/report/parse.ts");
    const { baseReport } = await import("./helpers/redesign-report.ts");
    const r = baseReport({ notifyFailed: true });
    expect(parseRunReport(JSON.parse(JSON.stringify(r))).notifyFailed).toBe(true);
    expect(() =>
      parseRunReport({ ...JSON.parse(JSON.stringify(r)), notifyFailed: "yes" }),
    ).toThrow();
  });
});
