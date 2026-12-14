/**
 * Fetches the last published report (`${REPORT_URL}report.json`) so a run can tell what changed.
 * The page is public and untrusted: bounded time and size, then the strict report parser.
 */
import { parseRunReport } from "../report/parse.ts";
import type { RunReport } from "../report/types.ts";

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 256 * 1024;

export async function fetchPreviousReport(
  reportUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<RunReport | null> {
  const url = new URL("report.json", reportUrl);
  if (url.protocol !== "https:") throw new Error("REPORT_URL must be https");
  const response = await fetchFn(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  // No page yet (first deploy): nothing to compare with.
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`report.json: HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new Error("report.json too large");
  return parseRunReport(JSON.parse(text));
}
