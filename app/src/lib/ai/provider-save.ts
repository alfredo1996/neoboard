/**
 * What a save of the model provider writes, decided on the row it writes over
 * (#2417, #2854, #2852). Pure: the route does the reading and the writing.
 */
import { KIND_USES_ADDRESS, sameEndpoint, sameTarget } from "./same-target";
import type { ProviderBody, ProviderRow } from "./store";

type Stored = Pick<
  ProviderRow,
  "kind" | "baseUrl" | "credentialsEncrypted" | "allowSummaries"
>;

/** The saved ciphertext a blank key keeps, or null. */
export function keptKey(stored: Stored | undefined, body: ProviderBody) {
  if (body.apiKey || !stored || !sameTarget(stored, body)) return null;
  return stored.credentialsEncrypted;
}

/**
 * The address, the ticks and the summaries switch. Undefined is left out of the
 * write, so the saved value stays.
 */
export function endpointFields(stored: Stored | undefined, body: ProviderBody) {
  const baseUrl = KIND_USES_ADDRESS[body.kind] ? body.baseUrl! : null;
  if (!stored) {
    return {
      baseUrl,
      models: body.models ?? [],
      allowSummaries: body.allowSummaries ?? false,
    };
  }
  // Ticks belong to an endpoint, and rows go to one: a changed one clears the
  // ticks and turns summaries off, whatever is sent.
  if (!sameEndpoint(stored, body)) {
    return { baseUrl, models: [], allowSummaries: false };
  }
  return {
    baseUrl,
    models: body.models,
    allowSummaries: body.allowSummaries,
  };
}

/** For the audit row: that the key changed, never the key. */
export function savedDetails(
  stored: Stored | undefined,
  written: {
    credentialsEncrypted: string | null;
    allowSummaries: boolean | undefined;
  },
) {
  return {
    keyChanged:
      written.credentialsEncrypted !== (stored?.credentialsEncrypted ?? null),
    allowSummaries: written.allowSummaries ?? stored?.allowSummaries ?? false,
  };
}
