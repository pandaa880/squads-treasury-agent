// Renders one agent-run report (JSON) into a self-contained static HTML page.
// Usage: node scripts/render-report.ts [report.json] [site/index.html]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { renderReport } from "../src/report/render.ts";
import type { RunReport } from "../src/report/types.ts";

const input = process.argv[2] ?? "report.json";
const output = process.argv[3] ?? "site/index.html";

const raw = await readFile(input, "utf8");
const report = JSON.parse(raw) as RunReport;
await mkdir(dirname(output), { recursive: true });
await writeFile(output, renderReport(report));
console.log(`wrote ${output}`);
