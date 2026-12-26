import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A stub OpenAI-compatible model server for the Model provider spec (#2417).
 * It answers `POST /v1/chat/completions` from what the request says, so no
 * mode is shared between tests: the key `bad-key` gets 401, the model
 * `no-such-model` gets 404, anything else gets a one-word answer. It records
 * the last request so a spec can prove which key the app sent.
 */
export interface StubModelServer {
  /** `http://127.0.0.1:<port>/v1`, the address a provider is saved with. */
  baseUrl: string;
  /** The last request's raw body, to see what was sent (#2418). */
  lastBody: () => string;
  /** The last request's bearer token, model and path. */
  last: () => { auth?: string; model?: string; path?: string };
  close: () => Promise<void>;
}

const ONE_ENTITY = { start: "Movie", steps: [] };
const year = { step: 0, field: "released" };

/** The demo databases' picks, by the sentence a spec types (#2663). */
const FILLS: Record<string, unknown> = {
  "Movies released before 1990, with their title and year": {
    picks: {
      path: ONE_ENTITY,
      shape: "fields",
      fields: [{ step: 0, field: "title" }, year],
      filters: [{ ...year, op: "<", value: "1990" }],
    },
  },
  "Movies per release year": {
    picks: {
      path: ONE_ENTITY,
      shape: "measureByGroup",
      group: year,
      measure: { fn: "count", step: 0 },
      sort: { by: "group", direction: "asc" },
    },
  },
  "Movies not yet reviewed": {
    misfit: { part: "not yet reviewed", reason: "absent" },
  },
  // The PostgreSQL demo: the kind of credit is a stored code, and the
  // sentence says the word in other capitals.
  "Who directed Top Gun": {
    picks: {
      path: {
        start: "people",
        steps: [
          {
            relationship: "roles(person_id)->people(id)",
            direction: "in",
            entity: "roles",
          },
          {
            relationship: "roles(movie_id)->movies(id)",
            direction: "out",
            entity: "movies",
          },
        ],
      },
      shape: "fields",
      fields: [{ step: 0, field: "name" }],
      filters: [
        { step: 2, field: "title", op: "=", value: "Top Gun" },
        { step: 1, field: "relationship", op: "=", value: "DIRECTED" },
      ],
    },
  },
};

/** The answer to a request for picks: the sentence is its last line. */
function fillFor(body: string): string {
  const { messages } = JSON.parse(body) as {
    messages: Array<{ content: string }>;
  };
  const sentence = messages.at(-1)?.content.split("Request: ").at(-1) ?? "";
  return JSON.stringify(FILLS[sentence] ?? "no picks for this sentence");
}

export async function startStubModelServer(): Promise<StubModelServer> {
  let last: { auth?: string; model?: string; path?: string } = {};
  let lastBody = "";
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let model: string | undefined;
      try {
        model = JSON.parse(body).model;
      } catch {
        // not JSON: answered as a bad request below
      }
      lastBody = body;
      last = { auth: req.headers.authorization, model, path: req.url };
      const send = (status: number, json: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(json));
      };
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
        return send(404, { error: { message: "not found" } });
      }
      if (req.headers.authorization === "Bearer bad-key") {
        return send(401, { error: { message: "invalid key" } });
      }
      if (model === "no-such-model") {
        return send(404, { error: { message: "model not found" } });
      }
      // A Describe request (#2418) asks for one fenced query; a sentence with
      // "prose" gets prose back, to see a refusal. Anything else gets "ok".
      let content = "ok";
      if (body.includes("You fill the picks")) content = fillFor(body);
      if (body.includes("one fenced code block")) {
        if (body.includes("write prose")) {
          content = "Sure, here is some prose with no query.";
        } else if (body.includes("per decade")) {
          content =
            "```cypher\nMATCH (m:Movie) RETURN m.released / 10 * 10 AS decade, count(m) AS movies ORDER BY decade\n```";
        } else {
          content =
            "```cypher\nMATCH (m:Movie) WHERE m.released >= 1990 RETURN m.released AS year, count(m) AS movies ORDER BY year\n```";
        }
      }
      send(200, { choices: [{ message: { content } }] });
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    last: () => last,
    lastBody: () => lastBody,
    close: () => new Promise((ok) => server.close(() => ok())),
  };
}
