/**
 * Telegram Bot API `sendMessage` over fetch, plain text (no parse mode, so nothing to escape).
 * The bot token is only ever in the URL path; it is never logged and is redacted from every error.
 * Without TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID the message goes to stdout instead.
 */

/** Telegram's limit is 4096 characters; keep a margin for the truncation note. */
export const MAX_MESSAGE_CHARS = 4000;
const TIMEOUT_MS = 15_000;

export type TelegramConfig = { token: string; chatId: string };

export type Fetch = typeof fetch;

export function telegramFromEnv(env: NodeJS.ProcessEnv = process.env): TelegramConfig | null {
  const token = env.TELEGRAM_BOT_TOKEN ?? "";
  const chatId = env.TELEGRAM_CHAT_ID ?? "";
  return token && chatId ? { token, chatId } : null;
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

export async function sendTelegram(
  text: string,
  config: TelegramConfig,
  fetchFn: Fetch = fetch,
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
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Telegram sendMessage failed: HTTP ${res.status}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    // No `cause`: the original error could carry the request URL, which holds the token.
    // oxlint-disable-next-line preserve-caught-error
    throw new Error(redact(message, config.token));
  }
}

export type NotifyOutcome = "sent" | "stdout";

/** Sends the message, or prints it (and says notifications are off) when Telegram isn't set up. */
export async function notify(
  text: string,
  options: { env?: NodeJS.ProcessEnv; fetchFn?: Fetch; log?: (line: string) => void } = {},
): Promise<NotifyOutcome> {
  const log = options.log ?? console.log;
  const config = telegramFromEnv(options.env);
  if (!config) {
    log("Telegram notifications are off (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set):");
    log(text);
    return "stdout";
  }
  await sendTelegram(text, config, options.fetchFn);
  return "sent";
}
