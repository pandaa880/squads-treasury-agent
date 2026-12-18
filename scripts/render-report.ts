// Renders one agent-run report (JSON) into a static HTML page that links report.css.
// Usage: pnpm report:render [report.json] [site/report.html]
// (builds site/report.css with the Tailwind CLI first; keep the HTML in site/ so the link resolves)
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseRunReport } from "../src/report/parse.ts";
import { renderReport } from "../src/report/render.ts";

const input = process.argv[2] ?? "report.json";
const output = process.argv[3] ?? "site/report.html";

// The page links report.css by relative path and the CSS build always writes site/report.css.
if (resolve(dirname(output)) !== resolve("site")) {
  throw new Error(`write the page into site/ (got ${output}): it links site/report.css`);
}

const raw = await readFile(input, "utf8");
const report = parseRunReport(JSON.parse(raw));
await mkdir(dirname(output), { recursive: true });
await writeFile(output, renderReport(report));
console.log(`wrote ${output}`);
