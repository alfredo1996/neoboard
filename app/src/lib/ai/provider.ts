import Anthropic from "@anthropic-ai/sdk";
import { trimTrailingSlashes } from "./same-target";

/**
 * The model-provider adapters (#2417). One interface: `complete`, which sends
 * one system prompt and one user prompt and returns text, and `listModels`,
 * what the endpoint says it has (#2854). Tools and streaming
 * come with the chat (#2420), behind the same file.
 *
 * Provider kinds are data here (the `ADAPTERS` map), never a branch elsewhere.
 */
export type ProviderKind = "anthropic" | "openai-compatible";

export interface ProviderConfig {
  kind: ProviderKind;
  /** Only the OpenAI-compatible kind has one; Anthropic is always its own host. */
  baseUrl: string | null;
  /** Decrypted. Null for a local server that needs none. Never logged. */
  apiKey: string | null;
  model: string;
}

export interface CompletionRequest {
  system: string;
  prompt: string;
  maxTokens: number;
}

export type ProviderErrorCode =
  "auth" | "model" | "unreachable" | "timeout" | "key_unreadable" | "other";

/** What went wrong, in terms a person can act on. Never carries the key. */
export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
    readonly status?: number,
    /** host:port only, for the "couldn't reach" message. */
    readonly host?: string,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

/** A model as an endpoint lists it, or as an admin ticked it (#2854). */
export interface ModelChoice {
  id: string;
  name?: string;
}

interface Adapter {
  complete(
    config: ProviderConfig,
    req: CompletionRequest,
    signal: AbortSignal,
  ): Promise<string>;
  listModels(
    config: ProviderConfig,
    signal: AbortSignal,
  ): Promise<ModelChoice[]>;
}

const choice = (id: string, name: unknown): ModelChoice =>
  typeof name === "string" && name ? { id, name } : { id };

function fromStatus(status: number): ProviderError {
  if (status === 401 || status === 403) {
    return new ProviderError("auth", "The provider rejected the key.", status);
  }
  if (status === 404) {
    return new ProviderError("model", "The provider doesn't know it.", status);
  }
  return new ProviderError(
    "other",
    `The provider answered with an error (${status}).`,
    status,
  );
}

/** A caller's deadline passing is a timeout; any other abort is the caller's own. */
function fromAbort(signal: AbortSignal): ProviderError | null {
  if (!signal.aborted) return null;
  const reason = signal.reason as { name?: string } | undefined;
  return reason?.name === "TimeoutError"
    ? new ProviderError("timeout", "The provider did not answer in time.")
    : null;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return ""; // an unparseable base URL is reported without a host
  }
}

const apiUrl = (config: ProviderConfig, path: string) =>
  `${trimTrailingSlashes(config.baseUrl ?? "")}/${path}`;

const authHeaders = (config: ProviderConfig): Record<string, string> =>
  config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {};

/** A failed request to an address, in our words: never fetch's own text. */
function compatFailure(e: unknown, signal: AbortSignal, url: string): unknown {
  if (e instanceof ProviderError) return e;
  const timeout = fromAbort(signal);
  if (timeout) return timeout;
  if (signal.aborted) return e;
  if (e instanceof SyntaxError) {
    return new ProviderError(
      "other",
      "The provider's answer was not JSON. The address may not be the API's.",
    );
  }
  return new ProviderError(
    "unreachable",
    "Could not reach the provider.",
    undefined,
    hostOf(url),
  );
}

const openAiCompatible: Adapter = {
  async complete(config, req, signal) {
    const url = apiUrl(config, "chat/completions");
    const post = (limit: "max_tokens" | "max_completion_tokens") =>
      fetch(url, {
        method: "POST",
        signal,
        headers: {
          "content-type": "application/json",
          ...authHeaders(config),
        },
        body: JSON.stringify({
          model: config.model,
          [limit]: req.maxTokens,
          messages: [
            { role: "system", content: req.system },
            { role: "user", content: req.prompt },
          ],
        }),
      });
    try {
      // Ollama reads only max_tokens (its request struct has no other field) and
      // vLLM takes both; OpenAI's newer models reject max_tokens with a 400 that
      // names max_completion_tokens, so retry once, only on that answer.
      let res = await post("max_tokens");
      if (res.status === 400) {
        const text = await res.text();
        if (!text.includes("max_completion_tokens")) throw fromStatus(400);
        res = await post("max_completion_tokens");
      }
      if (!res.ok) throw fromStatus(res.status);
      const data = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== "string") {
        throw new ProviderError(
          "other",
          "The provider's answer held no completion. The address may not be the API's.",
        );
      }
      return content;
    } catch (e) {
      throw compatFailure(e, signal, url);
    }
  },

  async listModels(config, signal) {
    const url = apiUrl(config, "models");
    try {
      const res = await fetch(url, { signal, headers: authHeaders(config) });
      if (!res.ok) throw fromStatus(res.status);
      const { data } = (await res.json()) as {
        data?: { id?: unknown; name?: unknown }[];
      };
      return (Array.isArray(data) ? data : []).flatMap((m) =>
        typeof m?.id === "string" ? [choice(m.id, m.name)] : [],
      );
    } catch (e) {
      throw compatFailure(e, signal, url);
    }
  },
};

function anthropicClient(config: ProviderConfig): Anthropic {
  // Without this the SDK would reach for ANTHROPIC_API_KEY or a login profile
  // on the server and send a credential the admin never saved here.
  if (!config.apiKey) {
    throw new ProviderError("auth", "No API key is saved.");
  }
  // maxRetries 0: a Test must answer once, and a caller owns its own retries.
  // The base URL is the SDK's own (ANTHROPIC_BASE_URL overrides it for tests).
  return new Anthropic({ apiKey: config.apiKey, maxRetries: 0 });
}

function anthropicFailure(e: unknown, signal: AbortSignal): unknown {
  const timeout = fromAbort(signal);
  if (timeout) return timeout;
  if (e instanceof Anthropic.APIConnectionError) {
    if (signal.aborted) return e;
    return new ProviderError(
      "unreachable",
      "Could not reach the provider.",
      undefined,
      "api.anthropic.com",
    );
  }
  if (e instanceof Anthropic.APIError && typeof e.status === "number") {
    return fromStatus(e.status);
  }
  return e;
}

const anthropic: Adapter = {
  async complete(config, req, signal) {
    const client = anthropicClient(config);
    try {
      const msg = await client.messages.create(
        {
          model: config.model,
          max_tokens: req.maxTokens,
          system: req.system,
          messages: [{ role: "user", content: req.prompt }],
        },
        { signal },
      );
      if (!Array.isArray(msg.content)) {
        throw new ProviderError(
          "other",
          "The provider's answer held no completion.",
        );
      }
      return msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    } catch (e) {
      throw anthropicFailure(e, signal);
    }
  },

  async listModels(config, signal) {
    const client = anthropicClient(config);
    try {
      const models: ModelChoice[] = [];
      // The SDK asks for the next page by itself.
      for await (const m of client.models.list({ limit: 1000 }, { signal })) {
        models.push(choice(m.id, m.display_name));
      }
      return models;
    } catch (e) {
      throw anthropicFailure(e, signal);
    }
  },
};

const ADAPTERS: Record<ProviderKind, Adapter> = {
  anthropic,
  "openai-compatible": openAiCompatible,
};

export function completeWith(
  config: ProviderConfig,
  req: CompletionRequest,
  signal: AbortSignal,
): Promise<string> {
  return ADAPTERS[config.kind].complete(config, req, signal);
}

/** How many listed models are offered for ticking. */
export const MAX_LISTED = 1_000;
/** The save's own limit for an id and a name. */
const MAX_TEXT = 200;

/**
 * An endpoint's list is shown to an admin and, ticked, to everyone: nothing that
 * carries the key, nothing the save would refuse, one row per id. It stops one
 * past `MAX_LISTED`, so the caller can tell that the list was cut.
 */
function offerable(models: ModelChoice[], key: string | null): ModelChoice[] {
  const echoes = (s: string) => !!key && s.includes(key);
  const kept = new Map<string, ModelChoice>();
  for (const { id, name = "" } of models) {
    if (kept.size > MAX_LISTED) break;
    if (!id.trim() || id.length > MAX_TEXT || echoes(id) || kept.has(id)) {
      continue;
    }
    const shown = name.trim() && !echoes(name) ? name.slice(0, MAX_TEXT) : "";
    kept.set(id, choice(id, shown));
  }
  return [...kept.values()];
}

export async function listModelsWith(
  config: ProviderConfig,
  signal: AbortSignal,
): Promise<ModelChoice[]> {
  const listed = await ADAPTERS[config.kind].listModels(config, signal);
  return offerable(listed, config.apiKey);
}
