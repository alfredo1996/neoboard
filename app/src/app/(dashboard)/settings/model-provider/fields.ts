/**
 * The AI provider tab's form rules (#2417). Pure, so the page stays about
 * layout and the rules can be read (and tested) on their own.
 */

import type { ModelChoice } from "@/lib/ai/provider";
import { sameEndpoint, sameTarget } from "@/lib/ai/same-target";

export type Kind = "anthropic" | "openai-compatible";

/** The kinds as data: the page lists these, and names no provider anywhere else. */
export const KINDS: {
  kind: Kind;
  label: string;
  blurb: string;
  needsAddress: boolean;
  keyOptional: boolean;
  keyPlaceholder: string;
  modelPlaceholder: string;
}[] = [
  {
    kind: "anthropic",
    label: "Anthropic",
    blurb: "Claude models, through Anthropic's API.",
    needsAddress: false,
    keyOptional: false,
    keyPlaceholder: "sk-ant-…",
    modelPlaceholder: "claude-sonnet-5-5",
  },
  {
    kind: "openai-compatible",
    label: "OpenAI-compatible",
    blurb: "Ollama, LM Studio, vLLM, OpenAI and most cloud providers.",
    needsAddress: true,
    keyOptional: true,
    keyPlaceholder: "No key",
    modelPlaceholder: "qwen2.5-coder:14b",
  },
];
export const kindInfo = (kind: Kind) => KINDS.find((k) => k.kind === kind)!;

export interface Saved {
  configured: true;
  kind: Kind;
  baseUrl: string | null;
  model: string;
  /** The models ticked for the chat, the default first (#2854). */
  models?: ModelChoice[];
  /** Summaries of results may be sent rows (#2852). */
  allowSummaries?: boolean;
  hasKey: boolean;
  keyReadable: boolean;
  updatedByName: string | null;
  updatedAt: string | null;
}
export type ProviderData = Saved | { configured: false };

export interface Draft {
  kind: Kind;
  baseUrl: string;
  apiKey: string;
  model: string;
  models: ModelChoice[];
  allowSummaries: boolean;
}

export const emptyDraft = (): Draft => ({
  kind: "anthropic",
  baseUrl: "",
  apiKey: "",
  model: "",
  models: [],
  allowSummaries: false,
});

export const draftFrom = (data: ProviderData): Draft =>
  data.configured
    ? {
        kind: data.kind,
        baseUrl: data.baseUrl ?? "",
        apiKey: "",
        model: data.model,
        models: data.models ?? [],
        allowSummaries: !!data.allowSummaries,
      }
    : emptyDraft();

/** The draft still names the saved endpoint: its list and ticks are about it. */
export const savedEndpoint = (data: ProviderData, d: Draft) =>
  data.configured && sameEndpoint(data, d);

/** Names too: a model renamed at the endpoint is a change to save. */
const ticks = (models: ModelChoice[] = []) =>
  JSON.stringify(models.map((m) => [m.id, m.name]));

/**
 * The ticked models, under the names the endpoint gives them now. The same
 * array when no name changed: a save tells edited ticks by it.
 */
export function asListed(d: Draft, listed: ModelChoice[]): ModelChoice[] {
  const byId = new Map(listed.map((m) => [m.id, m]));
  const named = d.models.map((m) => byId.get(m.id) ?? m);
  return ticks(named) === ticks(d.models) ? d.models : named;
}

/**
 * What a save says about the ticks. Ticks nobody changed here are left out, so
 * the saved ones stay: a page opened before another admin's save does not bring
 * old ones back. They belong to one endpoint: a changed one clears them.
 */
export function ticksToSend(
  data: ProviderData,
  d: Draft,
): ModelChoice[] | undefined {
  if (data.configured && !sameEndpoint(data, d)) return [];
  return ticks(d.models) === ticks(draftFrom(data).models)
    ? undefined
    : d.models;
}

/** A blank key keeps the saved one, but only for the same kind and address origin. */
export const keepsSavedKey = (data: ProviderData, d: Draft) =>
  data.configured && data.hasKey && sameTarget(data, d);

export interface Errors {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

export function validate(data: ProviderData, d: Draft): Errors {
  const info = kindInfo(d.kind);
  const e: Errors = {};
  if (info.needsAddress) {
    if (!d.baseUrl.trim()) e.baseUrl = "Enter the server's address.";
    else if (!/^https?:\/\/[^\s/]+/.test(d.baseUrl.trim())) {
      e.baseUrl = "Enter an address that starts with http:// or https://.";
    }
  }
  if (!info.keyOptional && !d.apiKey && !keepsSavedKey(data, d)) {
    e.apiKey = "Enter the API key.";
  }
  if (!d.model.trim()) e.model = "Enter the model id.";
  return e;
}

export function isDirty(data: ProviderData, d: Draft): boolean {
  if (!data.configured) return true;
  return (
    d.kind !== data.kind ||
    d.baseUrl !== (data.baseUrl ?? "") ||
    d.model !== data.model ||
    ticks(d.models) !== ticks(data.models) ||
    d.allowSummaries !== !!data.allowSummaries ||
    d.apiKey !== ""
  );
}

export function keyHelp(data: ProviderData, d: Draft): string {
  if (keepsSavedKey(data, d)) {
    return "A key is saved. Leave this empty to keep it, or enter a new one to replace it.";
  }
  const info = kindInfo(d.kind);
  if (data.configured && data.hasKey && data.kind !== d.kind) {
    return `The saved key belongs to ${kindInfo(data.kind).label} and isn't sent here. ${
      info.keyOptional
        ? "Leave it empty if this server needs no key."
        : `Enter a ${info.label} key.`
    }`;
  }
  if (data.configured && data.hasKey) {
    return `The saved key isn't sent to a different address. ${
      info.keyOptional
        ? "Leave it empty if this server needs no key."
        : "Enter the key for this one."
    }`;
  }
  return info.keyOptional
    ? "Leave it empty for a local server that needs no key. It's stored encrypted."
    : "It's stored encrypted and never shown again.";
}

/** The body Save and Test both send: only what the server reads. */
export function toBody(d: Draft) {
  return {
    kind: d.kind,
    ...(kindInfo(d.kind).needsAddress ? { baseUrl: d.baseUrl.trim() } : {}),
    apiKey: d.apiKey,
    model: d.model.trim(),
  };
}
