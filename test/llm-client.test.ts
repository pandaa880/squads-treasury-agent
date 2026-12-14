import { describe, expect, it, vi } from "vitest";
import { createLlmClient, extractJsonObject } from "../src/llm/client.ts";
import { llmSettings } from "../src/config.ts";

const KEY = "test-llm-key-not-real";
const wait = vi.fn(async (_ms: number) => undefined);
const SETTINGS = {
  baseUrl: "https://llm.example/v1/",
  apiKey: KEY,
  model: "test-model",
  wait,
  random: () => 0.5,
};
const MESSAGES = [{ role: "user" as const, content: "hi" }];

const reply = (content: string, status = 200) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status });
const timeout = () => Promise.reject(Object.assign(new Error("aborted"), { name: "TimeoutError" }));

/** A 200 whose body read times out. */
const slowBody = () =>
  Promise.resolve({
    ok: true,
    status: 200,
    headers: new Headers(),
    body: new ReadableStream({
      pull: () => Promise.reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })),
    }),
  } as unknown as Response);

/** A 200 whose connection resets mid-body. */
const resetBody = () =>
  Promise.resolve({
    ok: true,
    status: 200,
    headers: new Headers(),
    body: new ReadableStream({ pull: () => Promise.reject(new TypeError("terminated")) }),
  } as unknown as Response);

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
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.redirect).toBe("error");
  });

  it("retries a connection reset while reading the body", async () => {
    const fetchImpl = fakeFetch(resetBody, reply("ok"));
    await expect(createLlmClient({ ...SETTINGS, fetchImpl }).complete(MESSAGES)).resolves.toBe(
      "ok",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("waits a jittered backoff before the retry", async () => {
    wait.mockClear();
    const fetchImpl = fakeFetch(new Response("", { status: 429 }), reply("ok"));
    await createLlmClient({ ...SETTINGS, fetchImpl, retryDelayMs: 1000 }).complete(MESSAGES);
    expect(wait).toHaveBeenCalledWith(1500);
  });

  it("retries a body timeout on a 200 and rejects a non-JSON 200 without echoing it", async () => {
    const fetchImpl = fakeFetch(slowBody, reply("ok"));
    await expect(createLlmClient({ ...SETTINGS, fetchImpl }).complete(MESSAGES)).resolves.toBe(
      "ok",
    );
    const html = fakeFetch(new Response(`<html>${KEY}</html>`, { status: 200 }));
    const error = await createLlmClient({ ...SETTINGS, fetchImpl: html })
      .complete(MESSAGES)
      .catch((e: Error) => e);
    expect(error).toMatchObject({ message: "LLM reply is not JSON" });
    expect(String(error)).not.toContain(KEY);
    expect(html).toHaveBeenCalledTimes(1);
  });

  it("refuses a reply over 256 KB, by header or while streaming, without retrying", async () => {
    const big = new Response("{}", { headers: { "content-length": String(300 * 1024) } });
    const streamed = new Response(
      new ReadableStream({
        start(c) {
          for (let i = 0; i < 300; i++) c.enqueue(new Uint8Array(1024).fill(0x20));
          c.close();
        },
      }),
    );
    for (const res of [big, streamed]) {
      const fetchImpl = fakeFetch(res);
      await expect(createLlmClient({ ...SETTINGS, fetchImpl }).complete(MESSAGES)).rejects.toThrow(
        "LLM reply is too large",
      );
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  });

  it("never attaches the raw fetch error (which may hold headers) as a cause", async () => {
    const leaky = () => Promise.reject(new TypeError(`fetch failed Bearer ${KEY}`));
    const fetchImpl = fakeFetch(leaky, leaky);
    const error = (await createLlmClient({ ...SETTINGS, fetchImpl })
      .complete(MESSAGES)
      .catch((e: Error) => e)) as Error;
    expect(error.message).toBe("LLM request failed (TypeError)");
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(KEY);
  });

  it("requires https except for localhost", () => {
    for (const baseUrl of ["http://llm.example/v1", "ftp://x", "not a url"])
      expect(() => createLlmClient({ ...SETTINGS, baseUrl })).toThrow("LLM_BASE_URL");
    for (const baseUrl of [
      "http://localhost:8080/v1",
      "http://127.0.0.1:1/v1",
      "https://x.example",
    ])
      expect(() => createLlmClient({ ...SETTINGS, baseUrl })).not.toThrow();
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
