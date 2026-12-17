"use client";

import { useQuery } from "@tanstack/react-query";
import { unwrapResponse } from "@/lib/api/api-client";

const URL = "/api/ai/generate-query";

/** Whether the workspace has a model provider saved (yes or no, nothing else). */
export function useDescribeAvailable(enabled = true) {
  return useQuery<boolean>({
    queryKey: ["describe-available"],
    queryFn: async ({ signal }) =>
      (
        await unwrapResponse<{ available: boolean }>(
          await fetch(URL, { signal }),
        )
      ).available,
    enabled,
    // Asked again each time the editor opens: the app's client keeps answers
    // for a minute, and a provider just saved in Settings must show at once.
    staleTime: 0,
  });
}

export interface GeneratedQuery {
  query: string;
  terms: { kind: string; key: string }[];
}

/** A refusal in words the row can show; the editor is left as it was. */
export class DescribeError extends Error {}

const PROVIDER_WORDS: Record<string, string> = {
  auth: "The model provider rejected its key. An admin can check it in Settings → Model provider.",
  model:
    "The model provider does not know its saved model. An admin can check it in Settings → Model provider.",
  unreachable: "The model provider could not be reached.",
};

function messageFor(
  status: number,
  details: { reason?: string; terms?: number; code?: string } | undefined,
): string {
  switch (details?.reason) {
    case "not_configured":
      return "No model provider is set for this workspace. An admin sets one in Settings → Model provider.";
    case "not_a_query":
      return "The model did not return a query. Try describing the chart in other words.";
    case "model_too_large":
      return `This connection's model has ${(details.terms ?? 0).toLocaleString("en-US")} terms, too many to send in one request. Hiding terms on the Model page brings it down.`;
    case "rate_limited":
      return "You have described several charts in a row. Try again in a minute.";
    case "structure":
      return "This connection's structure cannot be read, so there is nothing to base a query on.";
    case "timeout":
      return "The model provider did not answer in time. Try again.";
    case "provider":
      return PROVIDER_WORDS[details.code ?? ""] ?? "The model provider failed.";
    default:
      return status === 404
        ? "This connection was not found."
        : "Describe could not write a query. Try again.";
  }
}

/** One sentence in, one query out. Throws `DescribeError`, or the abort error. */
export async function generateQuery(
  input: {
    connectionId: string;
    /** The widget's own database; "" is the default (#2665). */
    database: string;
    chartType: string;
    sentence: string;
  },
  signal: AbortSignal,
): Promise<GeneratedQuery> {
  const res = await fetch(URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  const body = await res.json().catch(() => null);
  if (res.ok && body?.data) return body.data as GeneratedQuery;
  throw new DescribeError(messageFor(res.status, body?.error?.details));
}
