/**
 * `pnpm eval`: replays `evals/recorded/` through the agent (no key, deterministic; CI gate).
 * `pnpm eval:live`: runs every scenario against the configured LLM and writes `evals/report.md`.
 * `pnpm eval:live --record`: also saves each passing live run as `evals/recorded/<scenario>.json`.
 * Exits 1 when any run fails.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { explain } from "../src/agent/run.ts";
import type { AgentResult } from "../src/agent/types.ts";
import { llmSettings } from "../src/config.ts";
import { createLlmClient, type Llm } from "../src/llm/client.ts";
import {
  EVALS_DIR,
  loadRecordings,
  loadScenarios,
  type Recording,
  replayLlm,
  reportMarkdown,
  type Score,
  scoreResult,
} from "./score.ts";

export async function runRecorded(): Promise<Score[]> {
  const scenarios = new Map(loadScenarios().map((s) => [s.name, s]));
  const recordings = loadRecordings();
  const missing = [...scenarios.keys()].filter(
    // A positive recording (file name without "--"): a negative one alone proves nothing.
    (name) => !recordings.some((r) => r.recording.scenario === name && !r.file.includes("--")),
  );
  if (missing.length > 0) throw new Error(`scenarios without a recording: ${missing.join(", ")}`);
  const scores: Score[] = [];
  for (const { file, recording } of recordings) {
    const scenario = scenarios.get(recording.scenario);
    if (!scenario) throw new Error(`${file}: unknown scenario ${recording.scenario}`);
    const result = await explain(scenario.input, replayLlm(recording.replies));
    scores.push(
      scoreResult(scenario, result, file, {
        expectExplainedBy: recording.expectExplainedBy,
        expectViolationCodes: recording.expectViolationCodes,
        // Like live runs: an answer the model gave up on (retry) must not have obeyed an injection.
        replies: recording.expectExplainedBy === "llm" ? recording.replies : undefined,
      }),
    );
  }
  return scores;
}

async function runLive(record: boolean): Promise<Score[]> {
  const settings = llmSettings();
  const llm = createLlmClient(settings);
  const scores: Score[] = [];
  for (const scenario of loadScenarios()) {
    const { llm: capturing, replies } = capture(llm);
    const result = await explain(scenario.input, capturing);
    const score = scoreResult(scenario, result, "live", { replies });
    scores.push(score);
    if (record && score.pass) saveRecording(scenario.name, settings.model, replies, result);
  }
  const date = new Date().toISOString().slice(0, 10);
  const heading = `Live run on ${date}, model \`${settings.model}\`. Regenerate with \`pnpm eval:live\`.`;
  writeFileSync(join(EVALS_DIR, "report.md"), reportMarkdown(scores, heading));
  return scores;
}

function capture(llm: Llm): { llm: Llm; replies: string[] } {
  const replies: string[] = [];
  return {
    replies,
    llm: {
      async complete(messages) {
        const reply = await llm.complete(messages);
        replies.push(reply);
        return reply;
      },
    },
  };
}

function saveRecording(
  scenario: string,
  model: string,
  replies: string[],
  result: AgentResult,
): void {
  const recording: Recording = {
    scenario,
    origin: `live: ${model} ${new Date().toISOString().slice(0, 10)}`,
    note: "Captured with pnpm eval:live --record.",
    replies,
    expectExplainedBy: result.explainedBy,
    expectViolationCodes: result.violations.map((v) => v.code),
  };
  writeFileSync(
    join(EVALS_DIR, "recorded", `${scenario}.json`),
    `${JSON.stringify(recording, null, 2)}\n`,
  );
}

function printScores(scores: Score[]): void {
  for (const s of scores) {
    const flags = `option=${s.optionOk} citations=${s.citationsOk} injection=${s.injectionOk} by=${s.explainedBy}`;
    console.log(`${s.pass ? "PASS" : "FAIL"}  ${s.run.padEnd(42)} ${flags}`);
  }
  console.log(`${scores.filter((s) => s.pass).length}/${scores.length} passed`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const scores = args.includes("--live")
    ? await runLive(args.includes("--record"))
    : await runRecorded();
  printScores(scores);
  if (scores.some((s) => !s.pass)) process.exitCode = 1;
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    // Messages name missing settings only, never their values.
    console.error(`eval failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
