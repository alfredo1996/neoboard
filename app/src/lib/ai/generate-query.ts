import type { GroundingModel } from "@/lib/ontology/grounding";
import { QUERY_HINTS } from "@/lib/query/query-hints";
import type { ChartType } from "@/plugins/chart-types";

type Term = GroundingModel["terms"][number];

/** Longest sentence the route accepts. */
export const MAX_SENTENCE = 500;
/** The provider gets this long to answer. */
export const GENERATE_TIMEOUT_MS = 60_000;
/**
 * Largest model, in characters of its serialised terms, that is sent whole.
 * Compact JSON runs about 3 characters a token, so 36,000 is about 12k tokens;
 * with the 16k-token answer allowance (COMPLETE_MAX_TOKENS) and about 2k for
 * the instructions and the sentence that is 30k, inside a 32k-context model.
 * ponytail: ceiling; the whole model goes in every prompt. Upgrade path: pick
 * the terms relevant to the sentence instead of refusing a larger model.
 */
export const MAX_MODEL_CHARS = 36_000;

const NAMES = ["kind", "key", "parentKey", "type"] as const;

/** One compact JSON line per term, empty fields left out. */
function termLine(t: Term): string {
  const out: Record<string, unknown> = {};
  for (const k of NAMES) if (t[k]) out[k] = t[k];
  if (t.primaryKey) out.primaryKey = true;
  if (t.joins?.length) out.joins = t.joins;
  if (t.displayName) out.displayName = t.displayName;
  if (t.description) out.description = t.description;
  return JSON.stringify(out);
}

const modelText = (model: GroundingModel) =>
  model.terms.map(termLine).join("\n");

export const modelTooLarge = (model: GroundingModel) =>
  modelText(model).length > MAX_MODEL_CHARS;

/** The user turn: the Model, then the sentence. */
export const requestPrompt = (model: GroundingModel, sentence: string) =>
  `Model, one term per line:\n${modelText(model)}\n\nRequest: ${sentence}`;

/** Same model, language, chart type and sentence give the same bytes. */
export function buildPrompt(
  model: GroundingModel,
  chartType: ChartType,
  sentence: string,
): { system: string; prompt: string } {
  const language = model.connection.queryLanguage || "query";
  const shape = QUERY_HINTS[chartType];
  const system = [
    `You write one read-only ${language} query for a dashboard widget, from the model below.`,
    "Use only entity, relationship and property names the model lists.",
    "Answer with exactly one fenced code block holding the query and nothing else: no text before or after it.",
    shape ? `The widget is a ${chartType} chart. ${shape}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return { system, prompt: requestPrompt(model, sentence) };
}

const FENCE = "```";

/** The query inside the answer when it is exactly one fenced block, else null. */
export function parseAnswer(text: string): string | null {
  const t = text.trim();
  if (!t.startsWith(FENCE) || !t.endsWith(FENCE) || t.length < 6) return null;
  const inner = t.slice(3, -3);
  // A longer fence leaves a stray backtick at an end; a third fence is a second block.
  if (inner.includes(FENCE) || inner.startsWith("`") || inner.endsWith("`")) {
    return null;
  }
  const nl = inner.indexOf("\n");
  if (nl < 0) return null;
  // The fence line is nothing, or one bare language word: not code, not prose.
  if (!/^\w*$/.test(inner.slice(0, nl).trim())) return null;
  const query = inner.slice(nl + 1).trim();
  return query === "" ? null : query;
}

const isWordChar = (c: string | undefined) => !!c && /\w/.test(c);

function hasWholeName(text: string, name: string): boolean {
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
    if (!isWordChar(text[i - 1]) && !isWordChar(text[i + name.length])) {
      return true;
    }
  }
  return false;
}

/** The model's names found as whole names in the query, once each, in model order. */
export function termsFound(
  query: string,
  terms: readonly Pick<Term, "kind" | "key">[],
): { kind: string; key: string }[] {
  const seen = new Set<string>();
  const found: { kind: string; key: string }[] = [];
  for (const { kind, key } of terms) {
    const id = `${kind}\u0000${key}`;
    if (key && !seen.has(id) && hasWholeName(query, key)) {
      seen.add(id);
      found.push({ kind, key });
    }
  }
  return found;
}
