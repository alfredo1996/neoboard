import Anthropic from "@anthropic-ai/sdk";

/**
 * The model-provider adapters (#2417). One interface, `complete`, which sends
 * one system prompt and one user prompt and returns text. Tools and streaming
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

type Adapter = (
  config: ProviderConfig,
  req: CompletionRequest,
  signal: AbortSignal,
) => Promise<string>;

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

function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === "/") end--;
  return s.slice(0, end);
}

const openAiCompatible: Adapter = async (config, req, signal) => {
  const url = `${trimTrailingSlashes(config.baseUrl ?? "")}/chat/completions`;
  const post = (limit: "max_tokens" | "max_completion_tokens") =>
    fetch(url, {
      method: "POST",
      signal,
      headers: {
        "content-type": "application/json",
        ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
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
    if (e instanceof ProviderError) throw e;
    const timeout = fromAbort(signal);
    if (timeout) throw timeout;
    if (signal.aborted) throw e;
    if (e instanceof SyntaxError) {
      throw new ProviderError(
        "other",
        "The provider's answer was not JSON. The address may not be the API's.",
      );
    }
    throw new ProviderError(
      "unreachable",
      "Could not reach the provider.",
      undefined,
      hostOf(url),
    );
  }
};

const anthropic: Adapter = async (config, req, signal) => {
  // Without this the SDK would reach for ANTHROPIC_API_KEY or a login profile
  // on the server and send a credential the admin never saved here.
  if (!config.apiKey) {
    throw new ProviderError("auth", "No API key is saved.");
  }
  // maxRetries 0: a Test must answer once, and a caller owns its own retries.
  // The base URL is the SDK's own (ANTHROPIC_BASE_URL overrides it for tests).
  const client = new Anthropic({
    apiKey: config.apiKey,
    maxRetries: 0,
  });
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
    const timeout = fromAbort(signal);
    if (timeout) throw timeout;
    if (e instanceof Anthropic.APIConnectionError) {
      if (signal.aborted) throw e;
      throw new ProviderError(
        "unreachable",
        "Could not reach the provider.",
        undefined,
        "api.anthropic.com",
      );
    }
    if (e instanceof Anthropic.APIError && typeof e.status === "number") {
      throw fromStatus(e.status);
    }
    throw e;
  }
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
  return ADAPTERS[config.kind](config, req, signal);
}
