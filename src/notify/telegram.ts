/**
 * Telegram Bot API `sendMessage` over fetch, plain text (no parse mode, so nothing to escape).
 * The bot token is only ever in the URL path; it is never logged and is redacted from every error.
 * Without TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID the message goes to stdout instead.
 */
import { redactSecrets } from "../redact.ts";
import { riskyProposals } from "../report/review-cards.ts";
import type { RunReport } from "../report/types.ts";
import { safeHttpsUrl } from "../report/url.ts";

/** Telegram's limit is 4096 characters; keep a margin for the truncation note. */
export const MAX_MESSAGE_CHARS = 4000;
const TIMEOUT_MS = 15_000;

export type TelegramConfig = { token: string; chatId: string };

export type Fetch = typeof fetch;

export type TelegramSetup =
  | { state: "on"; config: TelegramConfig }
  | { state: "off" }
  /** Exactly one of the two is set: named in a warning, notifications stay off. */
  | { state: "partial"; missing: string };

export function telegramSetup(env: NodeJS.ProcessEnv = process.env): TelegramSetup {
  const token = (env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const chatId = (env.TELEGRAM_CHAT_ID ?? "").trim();
  if (token && chatId) return { state: "on", config: { token, chatId } };
  if (!token && !chatId) return { state: "off" };
  return { state: "partial", missing: token ? "TELEGRAM_CHAT_ID" : "TELEGRAM_BOT_TOKEN" };
}

export function telegramFromEnv(env: NodeJS.ProcessEnv = process.env): TelegramConfig | null {
  const setup = telegramSetup(env);
  return setup.state === "on" ? setup.config : null;
}

/** Replaces every occurrence of the token (raw or URL-encoded) with a marker. */
export function redact(text: string, token: string): string {
  if (!token) return text;
  return text.replaceAll(token, "[redacted]").replaceAll(encodeURIComponent(token), "[redacted]");
}

export function truncate(text: string): string {
  return text.length <= MAX_MESSAGE_CHARS
    ? text
    : `${text.slice(0, MAX_MESSAGE_CHARS - 20)}\n… (truncated)`;
}

export type Button = { text: string; url: string };

const MAX_REVIEW_BUTTONS = 4;

/** Tap buttons under the message: "Review #N" per proposal, then the full report. https only. */
export function messageButtons(
  report: Pick<RunReport, "proposals" | "reviewFindings" | "squadsUrl">,
  reportUrl?: string,
): Button[][] {
  // Flagged proposals first: the one to stop matters more than the one to approve.
  const flagged = riskyProposals(report.reviewFindings).map((g) => ({
    index: g.index,
    url: g.url,
  }));
  // First usable link per proposal number. An entry without an https link doesn't claim its
  // number, so a later row for the same proposal can still supply one.
  const byNumber = new Map<string, string>();
  for (const p of [...flagged, ...report.proposals]) {
    const n = p.index.replace(/^#/, "");
    if (/^\d+$/.test(n) && isHttps(p.url) && !byNumber.has(n)) byNumber.set(n, p.url);
  }
  // Members vote in Squads; without a usable Squads link the button opens the proposal on-chain.
  const squads = report.squadsUrl && safeHttpsUrl(report.squadsUrl) ? report.squadsUrl : null;
  const review = [...byNumber]
    .slice(0, MAX_REVIEW_BUTTONS)
    .map(([n, url]) =>
      squads ? { text: `Review #${n} in Squads`, url: squads } : { text: `Review #${n}`, url },
    );
  const rows: Button[][] = [];
  for (let i = 0; i < review.length; i += 2) rows.push(review.slice(i, i + 2));
  if (reportUrl && isHttps(reportUrl)) rows.push([{ text: "Open full report", url: reportUrl }]);
  return rows;
}

function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

export async function sendTelegram(
  text: string,
  config: TelegramConfig,
  fetchFn: Fetch = fetch,
  buttons?: Button[][],
): Promise<void> {
  const url = `https://api.telegram.org/bot${config.token}/sendMessage`;
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: config.chatId,
        text: truncate(text),
        link_preview_options: { is_disabled: true },
        ...(buttons && buttons.length > 0 ? { reply_markup: { inline_keyboard: buttons } } : {}),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // Telegram refused the buttons (400): the alert matters more, so send it once without them.
    if (res.status === 400 && buttons && buttons.length > 0) {
      return await sendTelegram(text, config, fetchFn);
    }
    if (!res.ok) throw new Error(`Telegram sendMessage failed: HTTP ${res.status}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    // No `cause`: the original error could carry the request URL, which holds the token.
    // oxlint-disable-next-line preserve-caught-error
    throw new Error(redactSecrets(redact(message, config.token)));
  }
}

export type NotifyOutcome = "sent" | "stdout";

/** Sends the message, or prints it (and says notifications are off) when Telegram isn't set up. */
export async function notify(
  text: string,
  options: {
    env?: NodeJS.ProcessEnv;
    fetchFn?: Fetch;
    log?: (line: string) => void;
    buttons?: Button[][];
  } = {},
): Promise<NotifyOutcome> {
  const log = options.log ?? console.log;
  const env = options.env ?? process.env;
  const safe = redactSecrets(text, env);
  const setup = telegramSetup(env);
  if (setup.state !== "on") {
    log(
      setup.state === "partial"
        ? `Telegram partly configured (${setup.missing} not set): notifications are off:`
        : "Telegram notifications are off (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set):",
    );
    log(safe);
    return "stdout";
  }
  await sendTelegram(safe, setup.config, options.fetchFn, options.buttons);
  return "sent";
}
