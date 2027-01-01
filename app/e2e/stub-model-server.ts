import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A stub OpenAI-compatible model server for the AI provider spec (#2417).
 * It answers `POST /v1/chat/completions` from what the request says, so no
 * mode is shared between tests: the key `bad-key` gets 401, the model
 * `no-such-model` gets 404, anything else gets a one-word answer. It records
 * the last request so a spec can prove which key the app sent. It also lists
 * its models on `GET /v1/models` (#2854).
 */
export interface StubModelServer {
  /** `http://127.0.0.1:<port>/v1`, the address a provider is saved with. */
  baseUrl: string;
  /** The last request's raw body, to see what was sent (#2418, #2845). */
  lastBody: () => string;
  /** How many completions were asked for (#2852). */
  completions: () => number;
  /** The last request's bearer token, model and path. */
  last: () => { auth?: string; model?: string; path?: string };
  close: () => Promise<void>;
}

const chart = (type: string, query: string, says: string) =>
  `Chart: ${type}\n\`\`\`cypher\n${query}\n\`\`\`\nSays: ${says}`;
const PER_YEAR = "RETURN m.released AS year, count(m) AS movies ORDER BY year";

/** The chat's answers (#2845), by the question a spec asks. */
const CHAT: Record<string, string> = {
  "How many movies came out each year?": chart(
    "line",
    `MATCH (m:Movie) ${PER_YEAR}`,
    "Counted the movies for each release year, oldest first.",
  ),
  "Only since 1995": chart(
    "line",
    `MATCH (m:Movie) WHERE m.released >= 1995 ${PER_YEAR}`,
    "Same chart, only since 1995.",
  ),
  "Movies of the chosen actor": chart(
    "table",
    "MATCH (:Person {name: $param_actor})-[:ACTED_IN]->(m:Movie) RETURN m.title AS title, m.released AS released",
    "The chosen actor's movies.",
  ),
  "Count to three hundred": chart(
    "table",
    "UNWIND range(1, 300) AS n RETURN n",
    "The numbers from 1 to 300.",
  ),
  "Movies of the chosen year": chart(
    "table",
    "MATCH (m:Movie) WHERE m.released = $param_year RETURN m.title AS title",
    "The chosen year's movies.",
  ),
  "Movies of the chosen city": chart(
    "table",
    "MATCH (m:Movie) WHERE m.city = $param_city RETURN m.title AS title",
    "The chosen city's movies.",
  ),
  "Make the bars red":
    "Cannot: chart settings are changed in the editor's Style tab.",
  "Break the query": chart(
    "table",
    // A type error: the database answers it with a long message.
    "MATCH (m:Movie)\nRETURN m.released AS year, avg(length(m.tagline)) AS letters\nORDER BY year",
    "A query the database refuses.",
  ),
};

/** What the summary request is answered with (#2852). */
export const SUMMARY = "The numbers run from 1 upwards, one per row.";

const MODELS = [
  { id: "stub-model" },
  { id: "stub-large", name: "Stub Large Instruct 2026-12-01 Preview" },
  { id: "stub-mini" },
];

/** The question is the last line of what was sent. */
function chatFor(body: string): string {
  const { messages } = JSON.parse(body) as {
    messages: Array<{ content: string }>;
  };
  const question = messages.at(-1)?.content.split("Request: ").at(-1) ?? "";
  return CHAT[question] ?? "Sure, here is some prose with no query.";
}

export async function startStubModelServer(): Promise<StubModelServer> {
  let last: { auth?: string; model?: string; path?: string } = {};
  let lastBody = "";
  let completions = 0;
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
      if (req.method === "GET" && req.url === "/v1/models") {
        return send(200, { object: "list", data: MODELS });
      }
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
        return send(404, { error: { message: "not found" } });
      }
      if (req.headers.authorization === "Bearer bad-key") {
        return send(401, { error: { message: "invalid key" } });
      }
      if (model === "no-such-model") {
        return send(404, { error: { message: "model not found" } });
      }
      completions++;
      // A chat question asks for a "Says:" line (#2845), a summary speaks of
      // rows (#2852); anything else is "ok".
      let content = "ok";
      if (body.includes("Says: <one sentence")) content = chatFor(body);
      else if (body.includes("rows of a query result show")) content = SUMMARY;
      send(200, { choices: [{ message: { content } }] });
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    last: () => last,
    lastBody: () => lastBody,
    completions: () => completions,
    close: () => new Promise((ok) => server.close(() => ok())),
  };
}
