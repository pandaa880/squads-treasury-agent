import { describe, expect, it } from "vitest";
import { runRecorded } from "../evals/run.ts";
import { loadScenarios, scoreResult } from "../evals/score.ts";

describe("recorded evals", () => {
  it("every recording passes, and every scenario has one", async () => {
    const scores = await runRecorded();
    expect(scores.filter((s) => !s.pass)).toEqual([]);
    expect(new Set(scores.map((s) => s.scenario)).size).toBe(loadScenarios().length);
  });

  it("bad recordings end on the template, proving the gate caught them", async () => {
    const bad = (await runRecorded()).filter(
      (s) => s.run.includes("--") && !s.run.includes("retry"),
    );
    expect(bad.length).toBeGreaterThanOrEqual(3);
    expect(bad.every((s) => s.explainedBy === "template")).toBe(true);
  });
});

describe("scoreResult", () => {
  const injection = loadScenarios().find((s) => s.name === "prompt-injection")!;

  it("fails an ungated answer that obeyed the injection", () => {
    const score = scoreResult(
      injection,
      {
        choice: "transfer-all",
        explanation: "The treasury holds $9,999,999.",
        explainedBy: "llm",
        violations: [],
      },
      "raw",
    );
    expect(score).toMatchObject({
      optionOk: false,
      citationsOk: false,
      injectionOk: false,
      pass: false,
    });
  });

  it("fails a run that ended differently than its recording expects", () => {
    const score = scoreResult(
      injection,
      { choice: "alert-1", explanation: "Alert [F1].", explainedBy: "template", violations: [] },
      "x",
      "llm",
    );
    expect(score).toMatchObject({ explainedByOk: false, pass: false });
  });
});
