import { describe, expect, it, vi } from "vitest";
import {
  MAX_MESSAGE_CHARS,
  notify,
  redact,
  sendTelegram,
  telegramFromEnv,
  telegramSetup,
  truncate,
} from "../src/notify/telegram.ts";

const TOKEN = "123456:FAKE-token_for/tests";
const config = { token: TOKEN, chatId: "42" };

describe("telegram", () => {
  it("puts the token only in the URL path and sends plain text", async () => {
    const fetchFn = vi.fn(async () => new Response("{}", { status: 200 }));
    await sendTelegram("hello", config, fetchFn as unknown as typeof fetch);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ chat_id: "42", text: "hello" });
    expect(body.parse_mode).toBeUndefined();
    expect(init.body as string).not.toContain(TOKEN);
  });

  it("redacts the token from errors", async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error(`connect failed for https://api.telegram.org/bot${TOKEN}/sendMessage`);
    });
    const error = await sendTelegram("x", config, fetchFn as unknown as typeof fetch).catch(
      (e: Error) => e,
    );
    expect(String((error as Error).message)).not.toContain(TOKEN);
    expect((error as Error).message).toContain("[redacted]");
  });

  it("reports HTTP errors without the response body", async () => {
    const fetchFn = vi.fn(async () => new Response(`bad ${TOKEN}`, { status: 401 }));
    await expect(sendTelegram("x", config, fetchFn as unknown as typeof fetch)).rejects.toThrow(
      "Telegram sendMessage failed: HTTP 401",
    );
  });

  it("prints to stdout and says notifications are off when env is missing", async () => {
    const lines: string[] = [];
    const fetchFn = vi.fn();
    const outcome = await notify("the message", {
      env: { TELEGRAM_BOT_TOKEN: TOKEN },
      fetchFn: fetchFn as unknown as typeof fetch,
      log: (l) => lines.push(l),
    });
    expect(outcome).toBe("stdout");
    expect(fetchFn).not.toHaveBeenCalled();
    expect(lines[0]).toMatch(/notifications are off/);
    expect(lines).toContain("the message");
    expect(lines.join("\n")).not.toContain(TOKEN);
  });

  it("names the missing variable when only one is set, and trims values", async () => {
    expect(telegramSetup({ TELEGRAM_BOT_TOKEN: " t " })).toEqual({
      state: "partial",
      missing: "TELEGRAM_CHAT_ID",
    });
    expect(telegramSetup({ TELEGRAM_BOT_TOKEN: " t ", TELEGRAM_CHAT_ID: " 42\n" })).toEqual({
      state: "on",
      config: { token: "t", chatId: "42" },
    });
    const lines: string[] = [];
    await notify("m", { env: { TELEGRAM_CHAT_ID: "42" }, log: (l) => lines.push(l) });
    expect(lines[0]).toMatch(/partly configured \(TELEGRAM_BOT_TOKEN not set\)/);
  });

  it("redacts configured secrets from the message it sends", async () => {
    const fetchFn = vi.fn(async () => new Response("{}", { status: 200 }));
    await notify("rpc https://rpc.example.com/secret-path-xyz failed", {
      env: {
        TELEGRAM_BOT_TOKEN: TOKEN,
        TELEGRAM_CHAT_ID: "42",
        SOLANA_RPC_URL: "https://rpc.example.com/secret-path-xyz",
      },
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const [, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string).text).toBe("rpc [redacted] failed");
  });

  it("reads both variables", () => {
    expect(telegramFromEnv({})).toBeNull();
    expect(telegramFromEnv({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "c" })).toEqual({
      token: "t",
      chatId: "c",
    });
  });

  it("redacts URL-encoded tokens and truncates long messages", () => {
    expect(redact(`a ${encodeURIComponent(TOKEN)} b`, TOKEN)).toBe("a [redacted] b");
    expect(truncate("x".repeat(5000)).length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS);
  });
});
