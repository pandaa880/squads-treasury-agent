import { describe, expect, it } from "vitest";
import { redactDeep, redactSecrets, SECRET_ENV } from "../src/redact.ts";

const env = {
  SOLANA_RPC_URL: "https://devnet.helius-rpc.com/?api-key=rpc-secret-123",
  COINGECKO_API_KEY: "CG-secretcoingecko",
  LLM_API_KEY: "llm-secret-key-456",
  LLM_BASE_URL: "https://llm.example.org/v1/private-path",
  TELEGRAM_BOT_TOKEN: "123456:telegram-secret",
  PROPOSER_KEYPAIR_JSON: "[1, 2, 3, 4, 5, 6, 7, 8]",
};

describe("redactSecrets", () => {
  it.each(SECRET_ENV.map((name) => [name]))("redacts the value of %s", (name) => {
    const value = env[name];
    const out = redactSecrets(`error talking to ${value} (retrying)`, env);
    expect(out).not.toContain(value);
    expect(out).toContain("[redacted]");
  });

  it("redacts URL-encoded and whitespace-free forms", () => {
    expect(redactSecrets(encodeURIComponent(env.TELEGRAM_BOT_TOKEN), env)).toBe("[redacted]");
    expect(redactSecrets("[1,2,3,4,5,6,7,8]", env)).toBe("[redacted]");
  });

  it("redacts a path-token RPC URL quoted with or without its trailing slash", () => {
    const rpc = { SOLANA_RPC_URL: "https://rpc.example/abcdef123456/" } as NodeJS.ProcessEnv;
    expect(redactSecrets("failed: https://rpc.example/abcdef123456", rpc)).not.toContain(
      "abcdef123456",
    );
  });

  it("leaves ordinary words from a URL secret's path alone", () => {
    const llm = { LLM_BASE_URL: "https://llm.example/v1beta/openai/" } as NodeJS.ProcessEnv;
    const text = "https://explorer.solana.com/tx/abc?cluster=devnet explained by openai";
    expect(redactSecrets(text, llm)).toBe(text);
  });

  it("strips URL credentials and query strings, keeping Explorer cluster links", () => {
    expect(redactSecrets("GET https://user:pass@rpc.example.com/x failed", {})).toBe(
      "GET https://[redacted]@rpc.example.com/x failed",
    );
    expect(redactSecrets("fetch https://rpc.example.com/?key=abc&x=1 failed", {})).toBe(
      "fetch https://rpc.example.com/?[redacted] failed",
    );
    const explorer = "https://explorer.solana.com/tx/abc?cluster=devnet";
    expect(redactSecrets(explorer, {})).toBe(explorer);
  });

  it("redacts a query-string key echoed alone, but not short query words", () => {
    const rpc = {
      SOLANA_RPC_URL: "https://rpc.example/?api-key=secret-key-123&cluster=devnet",
    } as NodeJS.ProcessEnv;
    expect(redactSecrets("invalid api-key: secret-key-123 on devnet", rpc)).toBe(
      "invalid api-key: [redacted] on devnet",
    );
  });

  it("ignores unset or very short values", () => {
    expect(redactSecrets("a b c", { LLM_API_KEY: "a", COINGECKO_API_KEY: " " })).toBe("a b c");
  });

  it("redacts every string inside a report", () => {
    const report = { a: [`x ${env.LLM_API_KEY}`], b: { c: env.COINGECKO_API_KEY, n: 1 } };
    expect(redactDeep(report, env)).toEqual({ a: ["x [redacted]"], b: { c: "[redacted]", n: 1 } });
  });
});
