/**
 * Fetches the last published report (`new URL("report.json", REPORT_URL)`, so report.json next to
 * report.html) so a run can tell what changed.
 * The page is public and untrusted: https only (after redirects too), bounded time and bytes,
 * no cache, then the strict report parser.
 */
import { parseRunReport } from "../report/parse.ts";
import type { RunReport } from "../report/types.ts";

const TIMEOUT_MS = 10_000;
export const MAX_REPORT_BYTES = 256 * 1024;

export async function fetchPreviousReport(
  reportUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<RunReport | null> {
  const url = new URL("report.json", reportUrl);
  if (url.protocol !== "https:") throw new Error("REPORT_URL must be https");
  // Pages caches ~10 min: a fresh query and no-store make sure this is the latest deploy.
  url.searchParams.set("t", String(Date.now()));
  const response = await fetchFn(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.url && new URL(response.url).protocol !== "https:")
    throw new Error("report.json redirected off https");
  // No page yet (first deploy): nothing to compare with.
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`report.json: HTTP ${response.status}`);
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_REPORT_BYTES) throw new Error("report.json too large");
  return parseRunReport(JSON.parse(await readCapped(response)));
}

/** Reads the body as bytes and stops as soon as it passes the cap. */
async function readCapped(response: Response): Promise<string> {
  if (!response.body) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > MAX_REPORT_BYTES) throw new Error("report.json too large");
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
