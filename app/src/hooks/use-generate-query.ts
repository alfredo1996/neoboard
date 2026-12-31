"use client";

import { useQuery } from "@tanstack/react-query";
import type { BuilderPicks } from "@neoboard/connection";
import type { MisfitReason } from "@/lib/ai/fill-picks";
import { unwrapResponse } from "@/lib/api/api-client";
import type { ChartType } from "@/lib/plugin/chart-helpers";
import { SUMMARIES_OFF } from "@/lib/ai/summary";

const URL = "/api/ai/generate-query";
const FILL_URL = "/api/ai/fill-picks";
const CHAT_URL = "/api/ai/chat";
const SUMMARY_URL = "/api/ai/summary";

export interface OfferedModel {
  id: string;
  name: string;
}

interface AiAnswer {
  available: boolean;
  models: OfferedModel[];
  /** An admin allows summaries of results (#2852). */
  summaries: boolean;
}

/** What any signed-in user may know of the provider: one request for both. */
const aiAnswer = {
  queryKey: ["describe-available"],
  queryFn: async ({ signal }: { signal: AbortSignal }) =>
    unwrapResponse<AiAnswer>(await fetch(URL, { signal })),
  // Asked again each time the editor opens: the app's client keeps answers
  // for a minute, and a provider just saved in Settings must show at once.
  staleTime: 0,
};

/** Whether the workspace has a model provider saved. */
export function useDescribeAvailable(enabled = true) {
  return useQuery({ ...aiAnswer, enabled, select: (a) => a.available });
}

/** The models an admin ticked for the chat, the default first (#2854). */
export function useOfferedModels(enabled = true) {
  return useQuery({ ...aiAnswer, enabled, select: (a) => a.models });
}

/** Whether the Summarise button may be offered (#2852). */
export function useSummariesAllowed(enabled = true) {
  return useQuery({ ...aiAnswer, enabled, select: (a) => a.summaries });
}

export interface GeneratedQuery {
  query: string;
  terms: { kind: string; key: string }[];
}

/** A refusal in words the row can show; the editor is left as it was. */
export class DescribeError extends Error {
  constructor(
    message: string,
    readonly reason?: string,
    /** The same request can never succeed: no "Ask again". */
    readonly final = false,
  ) {
    super(message);
  }
}

export const tooLargeMessage = (terms: number) =>
  `This connection's model has ${terms.toLocaleString("en-US")} terms, too many to send in one request. Hiding terms on the Model page brings it down.`;

const FINAL_REASONS = new Set([
  "model_too_large",
  "chart_not_written",
  "database_override",
]);

const PROVIDER_WORDS: Record<string, string> = {
  auth: "The AI provider rejected its key. An admin can check it in Settings → AI provider.",
  model:
    "The AI provider does not know its saved model. An admin can check it in Settings → AI provider.",
  unreachable: "The AI provider could not be reached.",
};

function messageFor(
  status: number,
  details: { reason?: string; terms?: number; code?: string } | undefined,
  fallback: string,
  /** The person picked the model, so can pick another (#2854). */
  picked: boolean,
): string {
  if (picked && details?.reason === "provider" && details.code === "model") {
    return "The AI provider does not know this model. Pick another one, or an admin can check it in Settings → AI provider.";
  }
  switch (details?.reason) {
    case "not_configured":
      return "No AI provider is set for this workspace. An admin sets one in Settings → AI provider.";
    case "not_picks":
      return "The model’s answer could not be used. Try other words.";
    case "cannot_draw":
      return "Build can’t fill this chart on this connection.";
    case "unusable":
      return "The AI’s answer could not be used, so nothing changed. Ask in other words.";
    case "chart_not_written":
      return "The AI cannot write a query for this chart yet.";
    case "not_a_query":
      return "The model did not return a query. Try describing the chart in other words.";
    case "model_too_large":
      return tooLargeMessage(details.terms ?? 0);
    case "database_override":
      return "The AI reads the Model of the connection’s default database. Clear Database to ask.";
    case "model_not_offered":
      return "That model is no longer offered. Ask again.";
    case "summaries_off":
      return SUMMARIES_OFF;
    case "too_wide":
      return "This result is too wide to summarise.";
    case "query_failed":
      return "The query could not be run, so nothing was sent.";
    case "no_rows":
      return "The query returned no rows, so nothing was sent.";
    case "no_summary":
      return "The AI’s answer was empty. Try again.";
    case "rate_limited":
      return "You have asked several times in a row. Try again in a minute.";
    case "structure":
      return "This connection's structure cannot be read, so there is nothing to base a query on.";
    case "timeout":
      return "The AI provider did not answer in time. Try again.";
    case "provider":
      return PROVIDER_WORDS[details.code ?? ""] ?? "The AI provider failed.";
    default:
      return status === 404 ? "This connection was not found." : fallback;
  }
}

export interface SentenceRequest {
  connectionId: string;
  /** The widget's own database; "" is the default (#2665). */
  database: string;
  chartType: string;
  sentence: string;
}

/** Posts a sentence. Throws `DescribeError`, or the abort error. */
async function send<T>(
  url: string,
  input: SentenceRequest,
  signal: AbortSignal,
  fallback: string,
): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  const body = await res.json().catch(() => null);
  if (res.ok && body?.data) return body.data as T;
  const details = body?.error?.details;
  // A request the route does not accept: its own sentence says why.
  const invalid: string | undefined =
    body?.error?.code === "VALIDATION_ERROR" ? body.error.message : undefined;
  throw new DescribeError(
    messageFor(
      res.status,
      details,
      invalid ?? fallback,
      (input as Partial<ChatRequest>).model !== undefined,
    ),
    details?.reason,
    invalid !== undefined || FINAL_REASONS.has(details?.reason),
  );
}

/** One sentence in, one query out. */
export const generateQuery = (input: SentenceRequest, signal: AbortSignal) =>
  send<GeneratedQuery>(
    URL,
    input,
    signal,
    "Describe could not write a query. Try again.",
  );

export interface FilledPicks {
  picks: BuilderPicks;
  /** The sentence named no number of rows: they are ours. */
  unsaidRows: boolean;
}
export interface Misfit {
  /** Words of the sentence, or null. */
  part: string | null;
  reason: MisfitReason;
}

/** One sentence in, the Build window's picks or what does not fit (#2663). */
export const fillPicks = (input: SentenceRequest, signal: AbortSignal) =>
  send<FilledPicks | { misfit: Misfit }>(
    FILL_URL,
    input,
    signal,
    "The picks could not be filled. Try again.",
  );

export interface ChatRequest extends SentenceRequest {
  /** The person picked `chartType`. */
  picked: boolean;
  /** The query in the editor, hand edits included. */
  query: string;
  /** The dashboard's filter names. */
  filters: string[];
  /** The picked model (#2854); absent: the workspace's default. */
  model?: string;
}

export type ChatAnswer =
  (GeneratedQuery & { chart: ChartType; says: string }) | { cannot: string };

/** One question in; a chart, or why not (#2845). */
export const askChart = (input: ChatRequest, signal: AbortSignal) =>
  send<ChatAnswer>(
    CHAT_URL,
    input,
    signal,
    "The question got no answer. Try again.",
  );

export interface SummaryRequest extends SentenceRequest {
  /** The query whose rows are summarised. The server runs it: no rows go up. */
  query: string;
  params?: Record<string, unknown>;
  model?: string;
}

export interface SummaryAnswer {
  summary: string;
  sent: number;
  cut: boolean;
  cellsCut: boolean;
}

/** A question and its query in; what the rows show (#2852). */
export const askSummary = (input: SummaryRequest, signal: AbortSignal) =>
  send<SummaryAnswer>(
    SUMMARY_URL,
    input,
    signal,
    "The rows could not be summarised. Try again.",
  );
