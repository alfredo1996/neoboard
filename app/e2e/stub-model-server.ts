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
  /** The last request's bearer token, model and path. */
  last: () => { auth?: string; model?: string; path?: string };
  close: () => Promise<void>;
}

export async function startStubModelServer(): Promise<StubModelServer> {
  let last: { auth?: string; model?: string; path?: string } = {};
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
      send(200, { choices: [{ message: { content: "ok" } }] });
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    last: () => last,
    close: () => new Promise((ok) => server.close(() => ok())),
  };
}
