import { describe, expect, it, vi } from "vitest";
import { createLlmClient, extractJsonObject } from "../src/llm/client.ts";
import { llmSettings } from "../src/config.ts";

const KEY = "test-llm-key-not-real";
const SETTINGS = { baseUrl: "https://llm.example/v1/", apiKey: KEY, model: "test-model" };
const MESSAGES = [{ role: "user" as const, content: "hi" }];

const reply = (content: string, status = 200) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status });
const timeout = () => Promise.reject(Object.assign(new Error("aborted"), { name: "TimeoutError" }));

function fakeFetch(...steps: (Response | (() => Promise<Response>))[]) {
  return vi.fn<typeof fetch>(async () => {
    const step = steps.shift();
    if (!step) return new Response("{}", { status: 500 });
    return typeof step === "function" ? step() : step;
  });
}

describe("createLlmClient", () => {
  it("posts a JSON-mode chat completion with the key only in the Authorization header", async () => {
    const fetchImpl = fakeFetch(reply('{"a":1}'));
    const content = await createLlmClient({ ...SETTINGS, fetchImpl }).complete(MESSAGES);
    expect(content).toBe('{"a":1}');
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://llm.example/v1/chat/completions");
    expect(init?.method).toBe("POST");
    expect((init!.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      model: "test-model",
      messages: MESSAGES,
      temperature: 0,
      response_format: { type: "json_object" },
    });
    expect(String(init?.body)).not.toContain(KEY);
  });

  it("retries once on a timeout, a network error or a 5xx/429", async () => {
    for (const first of [timeout, () => Promise.reject(new TypeError("fetch failed"))]) {
      const fetchImpl = fakeFetch(first, reply("ok"));
      await expect(createLlmClient({ ...SETTINGS, fetchImpl }).complete(MESSAGES)).resolves.toBe(
        "ok",
      );
    }
    for (const status of [429, 503]) {
      const fetchImpl = fakeFetch(new Response("", { status }), reply("ok"));
      await expect(createLlmClient({ ...SETTINGS, fetchImpl }).complete(MESSAGES)).resolves.toBe(
        "ok",
      );
    }
  });

  it("gives up after one retry and never puts the key in the error", async () => {
    const fetchImpl = fakeFetch(
      new Response(KEY, { status: 503 }),
      new Response(KEY, { status: 503 }),
    );
    const error = await createLlmClient({ ...SETTINGS, fetchImpl })
      .complete(MESSAGES)
      .catch((e: Error) => e);
    expect(String(error)).toContain("503");
    expect(String(error)).not.toContain(KEY);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("does not retry a 4xx other than 429", async () => {
    const fetchImpl = fakeFetch(new Response("", { status: 401 }));
    await expect(createLlmClient({ ...SETTINGS, fetchImpl }).complete(MESSAGES)).rejects.toThrow(
      "LLM 401",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("rejects a response without message content", async () => {
    const fetchImpl = fakeFetch(new Response(JSON.stringify({ choices: [] }), { status: 200 }));
    await expect(createLlmClient({ ...SETTINGS, fetchImpl }).complete(MESSAGES)).rejects.toThrow(
      "no message content",
    );
  });
});

describe("extractJsonObject", () => {
  it("parses plain JSON", () => {
    expect(extractJsonObject('{"choice":"hold"}')).toEqual({ choice: "hold" });
  });

  it("tolerates code fences and prose around the object", () => {
    expect(extractJsonObject('```json\n{"choice":"hold"}\n```')).toEqual({ choice: "hold" });
    expect(extractJsonObject('Sure! {"choice":"hold","x":"}"} Done.')).toEqual({
      choice: "hold",
      x: "}",
    });
  });

  it("throws when there is no JSON object", () => {
    expect(() => extractJsonObject("no json here")).toThrow("no JSON object");
    expect(() => extractJsonObject("[1,2]")).toThrow("no JSON object");
  });
});

describe("llmSettings", () => {
  it("reads the three LLM variables", () => {
    const env = { LLM_BASE_URL: "https://x", LLM_API_KEY: KEY, LLM_MODEL: "m" };
    expect(llmSettings(env)).toEqual({ baseUrl: "https://x", apiKey: KEY, model: "m" });
  });

  it("names every missing variable without printing values", () => {
    expect(() => llmSettings({ LLM_API_KEY: KEY })).toThrow("LLM_BASE_URL, LLM_MODEL not set");
  });
});
