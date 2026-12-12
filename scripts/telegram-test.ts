// Sends one test message to TELEGRAM_CHAT_ID (or prints it when Telegram is not set up).
// Usage: pnpm telegram:test
import { ATTRIBUTION } from "../src/notify/message.ts";
import { notify } from "../src/notify/telegram.ts";

const outcome = await notify(
  `Squads Treasury Agent: test message, ${new Date().toISOString()}. Notifications work.\n\n${ATTRIBUTION}`,
);
console.log(outcome === "sent" ? "sent" : "not sent (Telegram not configured)");
