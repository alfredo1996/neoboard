// @vitest-environment node
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { once } from "node:events";
import {
  completeWith,
  listModelsWith,
  ProviderError,
  type ProviderConfig,
} from "../provider";

/** A stub model server: each test sets how it answers the next request. */
let server: Server;
let origin: string;
let base: string;
let reply: (
  req: IncomingMessage,
  body: string,
) => {
  status: number;
  json?: unknown;
  raw?: string;
  delayMs?: number;
  bodyDelayMs?: number;
};
let seen: { url?: string; auth?: string; body?: string } = {};
/** Requests an earlier test left behind, refused by the stub. */
let dropped = 0;

/**
 * A request a test gave up on can be read by the stub after that test ended,
 * and would then use the next test's `reply` (#2878). So each test has its own
 * path, and the stub answers only the current one.
 */
let test = 0;
const ownPath = () => `/test-${test}`;
function startTest() {
  test++;
  base = `${origin}${ownPath()}`;
  process.env.ANTHROPIC_BASE_URL = base;
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (!req.url?.startsWith(`${ownPath()}/`)) {
        dropped++;
        req.socket.destroy();
        return;
      }
      seen = {
        url: req.url.slice(ownPath().length),
        auth: req.headers.authorization,
        body,
      };
      const r = reply(req, body);
      setTimeout(() => {
        res.writeHead(r.status, { "content-type": "application/json" });
        if (r.bodyDelayMs) res.write(" ");
        setTimeout(
          () => res.end(r.raw ?? JSON.stringify(r.json ?? {})),
          r.bodyDelayMs ?? 0,
        );
      }, r.delayMs ?? 0);
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(startTest);
afterAll(() => {
  server.close();
  delete process.env.ANTHROPIC_BASE_URL;
});
afterEach(() => {
  seen = {};
  dropped = 0;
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

/** The reason the platform itself gives when a deadline passes. */
let deadlinePassed: unknown;
beforeAll(async () => {
  const deadline = AbortSignal.timeout(0);
  await once(deadline, "abort");
  deadlinePassed = deadline.reason;
});
/** The caller's deadline passing, when the test says and not when a clock does. */
const timeOut = (ctl: AbortController) => ctl.abort(deadlinePassed);

/** Runs `then` once, as fetch reports `event`: `then` picks its own turn. */
function onceFetch(event: string, then: () => void) {
  const hook = () => {
    unsubscribe(event, hook);
    then();
  };
  subscribe(event, hook);
}

/** An Anthropic listing in two pages, for `reply`. */
function twoPages() {
  let page = 0;
  return () =>
    ++page === 1
      ? {
          status: 200,
          json: { data: [{ id: "one" }], has_more: true, last_id: "one" },
        }
      : { status: 200, json: { data: [{ id: "two" }], has_more: false } };
}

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

  it("fails with 'other' when a 200 answer holds no completion", async () => {
    reply = () => ({ status: 200, json: {} });
    const e = await failure(
      completeWith(cfg(), req, new AbortController().signal),
    );
    expect(e).toBeInstanceOf(ProviderError);
    expect(e?.code).toBe("other");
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
    const ctl = new AbortController();
    reply = () => {
      timeOut(ctl);
      return { ...ok, delayMs: 500 };
    };
    const e = await failure(completeWith(cfg(), req, ctl.signal));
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

  it("sends max_tokens first, and max_completion_tokens when the provider asks for it", async () => {
    const bodies: Record<string, unknown>[] = [];
    reply = (_r, body) => {
      bodies.push(JSON.parse(body));
      return bodies.length === 1
        ? {
            status: 400,
            json: {
              error: {
                message:
                  "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead.",
              },
            },
          }
        : okCompat;
    };
    expect(
      await completeWith(compat(), req, new AbortController().signal),
    ).toBe("hello");
    expect(bodies[0]).toMatchObject({ max_tokens: 50 });
    expect(bodies[0]).not.toHaveProperty("max_completion_tokens");
    expect(bodies[1]).toMatchObject({ max_completion_tokens: 50 });
    expect(bodies[1]).not.toHaveProperty("max_tokens");
  });

  it("does not retry another 400", async () => {
    let n = 0;
    reply = () => {
      n++;
      return { status: 400, json: { error: { message: "bad json" } } };
    };
    const e = await failure(
      completeWith(compat(), req, new AbortController().signal),
    );
    expect(e).toMatchObject({ code: "other", status: 400 });
    expect(n).toBe(1);
  });

  it("is a ProviderError 'other' when a 200 answer is not JSON", async () => {
    reply = () => ({ status: 200, raw: "<html>proxy</html>" });
    const e = await failure(
      completeWith(compat(), req, new AbortController().signal),
    );
    expect(e).toBeInstanceOf(ProviderError);
    expect(e).toMatchObject({ code: "other" });
  });

  it("is a timeout when the deadline passes while the body is arriving", async () => {
    reply = () => ({ status: 200, raw: "{}", bodyDelayMs: 500 });
    const ctl = new AbortController();
    // The client has the headers and is waiting for the body.
    // The next turn, so `res.json()` has started when the abort arrives.
    onceFetch("undici:request:headers", () => setImmediate(timeOut, ctl));
    const e = await failure(completeWith(compat(), req, ctl.signal));
    expect(e).toBeInstanceOf(ProviderError);
    expect(e).toMatchObject({ code: "timeout" });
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

describe("listModelsWith (#2854)", () => {
  const list = (config: ProviderConfig) =>
    listModelsWith(config, AbortSignal.timeout(2_000));

  it.each([
    [
      "openai-compatible",
      compat,
      "/v1/models",
      {
        object: "list",
        data: [{ id: "qwen" }, { id: "llama", name: "Llama 3" }, { n: 1 }],
      },
      [{ id: "qwen" }, { id: "llama", name: "Llama 3" }],
    ],
    [
      "anthropic",
      anthropic,
      "/v1/models",
      {
        data: [
          { type: "model", id: "claude-a", display_name: "Claude A" },
          { type: "model", id: "claude-b" },
        ],
        has_more: false,
      },
      [{ id: "claude-a", name: "Claude A" }, { id: "claude-b" }],
    ],
  ])(
    "%s: asks the endpoint for its list",
    async (_k, make, path, json, want) => {
      reply = () => ({ status: 200, json });
      expect(await list(make())).toEqual(want);
      expect(seen.url?.split("?")[0]).toBe(path);
    },
  );

  it("sends the key as the completion does, and none when there is none", async () => {
    reply = () => ({ status: 200, json: { data: [] } });
    await list(compat());
    expect(seen.auth).toBe("Bearer sk-secret");
    await list(compat({ apiKey: null }));
    expect(seen.auth).toBeUndefined();
  });

  it.each([
    ["openai-compatible", compat],
    ["anthropic", anthropic],
  ])("%s: an empty list is empty", async (_k, make) => {
    reply = () => ({ status: 200, json: { data: [], has_more: false } });
    expect(await list(make())).toEqual([]);
  });

  it("an answer with no list is empty", async () => {
    reply = () => ({ status: 200, json: {} });
    expect(await list(compat())).toEqual([]);
  });

  it.each([
    ["openai-compatible", compat, { status: 404 }, "model"],
    ["anthropic", anthropic, { status: 404 }, "model"],
    ["openai-compatible", compat, { status: 200, delayMs: 300 }, "timeout"],
    ["anthropic", anthropic, { status: 200, delayMs: 300 }, "timeout"],
    ["openai-compatible", compat, { status: 401 }, "auth"],
    ["anthropic", anthropic, { status: 401 }, "auth"],
  ])("%s: %#, a failure never carries the key", async (_k, make, r, code) => {
    const ctl = new AbortController();
    reply = () => {
      if (code === "timeout") timeOut(ctl);
      return {
        ...r,
        json: { error: { message: "sk-secret sk-ant-secret" } },
      };
    };
    const e = await failure(listModelsWith(make(), ctl.signal));
    expect(e).toBeInstanceOf(ProviderError);
    expect(e?.code).toBe(code);
    expect(`${e?.message} ${e?.stack} ${JSON.stringify(e)}`).not.toMatch(
      /sk-(ant-)?secret/,
    );
  });
});

describe("listModelsWith: what is passed on (#2854)", () => {
  const long = "x".repeat(201);
  // Both wire formats from one list: `name` is one kind's, `display_name` the other's.
  const listing = (rows: { id: string; name?: string }[]) => () => ({
    status: 200,
    json: {
      data: rows.map((m) => ({ ...m, display_name: m.name })),
      has_more: false,
    },
  });
  const list = (config: ProviderConfig) =>
    listModelsWith(config, AbortSignal.timeout(5_000));

  describe.each([
    ["openai-compatible", compat, "sk-secret"],
    ["anthropic", anthropic, "sk-ant-secret"],
  ])("%s", (_k, make, key) => {
    it.each([
      ["an id that carries the key", { id: `Bearer ${key}` }],
      ["a blank id", { id: "  " }],
      ["an id over 200 characters", { id: long }],
    ])("drops %s", async (_n, bad) => {
      reply = listing([bad, { id: "ok" }]);
      expect(await list(make())).toEqual([{ id: "ok" }]);
    });

    it("drops a name that carries the key, or is blank, and cuts a long one", async () => {
      reply = listing([
        { id: "a", name: `Bearer ${key}` },
        { id: "b", name: long },
        { id: "c", name: "  " },
      ]);
      expect(await list(make())).toEqual([
        { id: "a" },
        { id: "b", name: "x".repeat(200) },
        { id: "c" },
      ]);
    });

    it("lists an id once, as first listed", async () => {
      reply = listing([
        { id: "a", name: "First" },
        { id: "a", name: "Again" },
      ]);
      expect(await list(make())).toEqual([{ id: "a", name: "First" }]);
    });

    it("stops one past the cap, so a cut list can be told", async () => {
      reply = listing(
        Array.from({ length: 1_500 }, (_, i) => ({ id: `m${i}` })),
      );
      expect(await list(make())).toHaveLength(1_001);
    });
  });

  it("anthropic: reads every page", async () => {
    reply = twoPages();
    expect(await list(anthropic())).toEqual([{ id: "one" }, { id: "two" }]);
    expect(seen.url).toContain("after_id=one");
  });

  it.each([
    ["openai-compatible", compat],
    ["anthropic", anthropic],
  ])(
    "%s: the caller's own abort is not a provider failure",
    async (_k, make) => {
      const ctl = new AbortController();
      reply = () => {
        ctl.abort();
        return { status: 200, delayMs: 300, json: { data: [] } };
      };
      const e = await failure(listModelsWith(make(), ctl.signal));
      expect(e).not.toBeNull();
      expect(e).not.toBeInstanceOf(ProviderError);
    },
  );
});

describe("a request a test left behind (#2878)", () => {
  // The earlier test, as a fixture so the one below also runs alone with `-t`:
  // it takes a path and abandons a request before the stub reads it. The
  // file's `beforeEach(startTest)` runs after it, and is what is proved.
  beforeAll(async () => {
    startTest();
    reply = () => ({ status: 200, json: { data: [] } });
    const ctl = new AbortController();
    // Written by fetch, not yet read by the stub. A microtask, because a
    // timer or an immediate can let the event loop read it first.
    onceFetch("undici:client:sendHeaders", () =>
      queueMicrotask(() => ctl.abort()),
    );
    expect(
      await failure(listModelsWith(anthropic(), ctl.signal)),
    ).not.toBeNull();
  });

  it("does not use the next test's reply", async () => {
    reply = twoPages();
    expect(
      await listModelsWith(anthropic(), AbortSignal.timeout(5_000)),
    ).toEqual([{ id: "one" }, { id: "two" }]);
    // The stale request did reach the stub, so the line above proves something.
    await expect.poll(() => dropped).toBe(1);
  });
});
