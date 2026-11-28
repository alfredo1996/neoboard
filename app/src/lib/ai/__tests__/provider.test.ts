// @vitest-environment node
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { completeWith, ProviderError, type ProviderConfig } from "../provider";

/** A stub model server: each test sets how it answers the next request. */
let server: Server;
let base: string;
let reply: (
  req: IncomingMessage,
  body: string,
) => { status: number; json?: unknown; delayMs?: number };
let seen: { url?: string; auth?: string; body?: string } = {};

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen = {
        url: req.url,
        auth: req.headers.authorization,
        body,
      };
      const r = reply(req, body);
      setTimeout(() => {
        res.writeHead(r.status, { "content-type": "application/json" });
        res.end(JSON.stringify(r.json ?? {}));
      }, r.delayMs ?? 0);
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.ANTHROPIC_BASE_URL = base;
});
afterAll(() => {
  server.close();
  delete process.env.ANTHROPIC_BASE_URL;
});
afterEach(() => {
  seen = {};
});

const compat = (over: Partial<ProviderConfig> = {}): ProviderConfig => ({
  kind: "openai-compatible",
  baseUrl: `${base}/v1`,
  apiKey: "sk-secret",
  model: "qwen",
  ...over,
});
const anthropic = (over: Partial<ProviderConfig> = {}): ProviderConfig => ({
  kind: "anthropic",
  baseUrl: null,
  apiKey: "sk-ant-secret",
  model: "claude-x",
  ...over,
});
const req = { system: "be brief", prompt: "hi", maxTokens: 50 };
const okCompat = {
  status: 200,
  json: { choices: [{ message: { content: "hello" } }] },
};
const okAnthropic = {
  status: 200,
  json: {
    id: "m",
    type: "message",
    role: "assistant",
    model: "claude-x",
    content: [{ type: "text", text: "hello" }],
    stop_reason: "end_turn",
    usage: { input_tokens: 1, output_tokens: 1 },
  },
};

const failure = async (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as ProviderError,
  );

describe.each([
  ["openai-compatible", compat, okCompat],
  ["anthropic", anthropic, okAnthropic],
] as const)("completeWith — %s", (_kind, cfg, ok) => {
  it("returns the model's text", async () => {
    reply = () => ok;
    expect(await completeWith(cfg(), req, new AbortController().signal)).toBe(
      "hello",
    );
  });

  it.each([
    [401, "auth"],
    [403, "auth"],
    [404, "model"],
    [500, "other"],
  ])("maps HTTP %i to %s and keeps the status", async (status, code) => {
    reply = () => ({ status, json: { error: { message: "nope" } } });
    const e = await failure(
      completeWith(cfg(), req, new AbortController().signal),
    );
    expect(e).toBeInstanceOf(ProviderError);
    expect(e).toMatchObject({ code, status });
  });

  it("is a timeout when the caller's deadline passes first", async () => {
    reply = () => ({ ...ok, delayMs: 500 });
    const e = await failure(completeWith(cfg(), req, AbortSignal.timeout(50)));
    expect(e).toMatchObject({ code: "timeout" });
  });

  it("never puts the key in an error message", async () => {
    reply = () => ({ status: 401, json: { error: { message: "bad" } } });
    const e = await failure(
      completeWith(cfg(), req, new AbortController().signal),
    );
    expect(e?.message).not.toContain("secret");
  });
});

describe("completeWith — openai-compatible wire format", () => {
  it("posts to <base>/chat/completions with a bearer key, system and user", async () => {
    reply = () => okCompat;
    await completeWith(compat(), req, new AbortController().signal);
    expect(seen.url).toBe("/v1/chat/completions");
    expect(seen.auth).toBe("Bearer sk-secret");
    expect(JSON.parse(seen.body!)).toMatchObject({
      model: "qwen",
      max_tokens: 50,
      messages: [
        { role: "system", content: "be brief" },
        { role: "user", content: "hi" },
      ],
    });
  });

  it("sends no Authorization header when there is no key", async () => {
    reply = () => okCompat;
    await completeWith(
      compat({ apiKey: null }),
      req,
      new AbortController().signal,
    );
    expect(seen.auth).toBeUndefined();
  });

  it("tolerates a trailing slash on the base URL", async () => {
    reply = () => okCompat;
    await completeWith(
      compat({ baseUrl: `${base}/v1/` }),
      req,
      new AbortController().signal,
    );
    expect(seen.url).toBe("/v1/chat/completions");
  });

  it("is unreachable, naming the host and not the path, when nothing listens", async () => {
    const e = await failure(
      completeWith(
        compat({ baseUrl: "http://127.0.0.1:1/v1" }),
        req,
        new AbortController().signal,
      ),
    );
    expect(e).toMatchObject({ code: "unreachable", host: "127.0.0.1:1" });
  });
});

describe("completeWith — anthropic wire format", () => {
  it("sends the key as a bearer token with the model, system and prompt", async () => {
    reply = () => okAnthropic;
    await completeWith(anthropic(), req, new AbortController().signal);
    expect(seen.url).toBe("/v1/messages");
    expect(seen.auth).toBe("Bearer sk-ant-secret");
    expect(JSON.parse(seen.body!)).toMatchObject({
      model: "claude-x",
      max_tokens: 50,
      system: "be brief",
      messages: [{ role: "user", content: "hi" }],
    });
  });

  it("never falls back to a credential from the server's environment", async () => {
    reply = () => okAnthropic;
    process.env.ANTHROPIC_API_KEY = "sk-env";
    const e = await failure(
      completeWith(
        anthropic({ apiKey: null }),
        req,
        new AbortController().signal,
      ),
    );
    delete process.env.ANTHROPIC_API_KEY;
    expect(e).toMatchObject({ code: "auth" });
    expect(seen.url).toBeUndefined();
  });

  it("does not retry a failing request", async () => {
    let calls = 0;
    reply = () => {
      calls++;
      return { status: 500, json: {} };
    };
    await failure(completeWith(anthropic(), req, new AbortController().signal));
    expect(calls).toBe(1);
  });
});
