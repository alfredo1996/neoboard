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

const modelText = (model: Pick<GroundingModel, "terms">) =>
  model.terms.map(termLine).join("\n");

export const modelTooLarge = (model: Pick<GroundingModel, "terms">) =>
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

// ── The editor chat (#2845) ──────────────────────────────────────────
//
// The instruction texts are the ones tried on two models, byte for byte. A
// change to any of them is a new paid trial, not a tidy-up.

const SAYS_WHAT =
  'then the line "Says: <one sentence of at most 20 words, in the language of the request, saying what the result shows>", and nothing else: no text before, between or after.';
const CANNOT =
  'If nothing in the model can answer the request, answer with the single line "Cannot: <one short sentence, in the language of the request, saying what is missing>" and no code block.';

/** A first question with no chart type picked: the AI picks one. */
const FIRST_ANY = [
  "You write one read-only {language} query for a dashboard widget, from the model below, and you choose the chart that shows its result.",
  "Use only entity, relationship and property names the model lists.",
  "Choose one of these chart types, and return the columns it needs:",
  "{charts}",
  "{filters}",
  `Answer with the line "Chart: <type>", then exactly one fenced code block holding the query, ${SAYS_WHAT}`,
  CANNOT,
].join("\n");

/** A first question for the type the person picked. */
const FIRST_TYPED = [
  "You write one read-only {language} query for a dashboard widget, from the model below.",
  "Use only entity, relationship and property names the model lists.",
  "The widget is a {chart} chart. {shape}",
  "{filters}",
  `Answer with the line "Chart: {chart}", then exactly one fenced code block holding the query, ${SAYS_WHAT}`,
  CANNOT,
].join("\n");

/** A change to the query in the editor. */
const FOLLOW_UP = [
  "You change the query of a dashboard widget as the request asks. The query is read-only {language}, written from the model below.",
  "Use only entity, relationship and property names the model lists.",
  "Keep everything in the current query that the request does not ask to change.",
  "The widget is a {chart} chart. Keep that type unless the request asks for another one, or the changed result no longer fits it. The chart types, and the columns each needs:",
  "{charts}",
  "{filters}",
  `You change the query and the chart type, never a chart's settings. If the request asks only for a setting (a colour, a title, a legend, an axis, labels, a size), answer with the single line "Cannot: <one short sentence, in the language of the request, saying that chart settings are changed in the editor's Style tab>" and no code block.`,
  'Answer with the line "Chart: <type>", then exactly one fenced code block holding the whole changed query, then the line "Says: <one sentence of at most 20 words, in the language of the request, saying what the result now shows>", and nothing else: no text before, between or after.',
  'If nothing in the model can do what the request asks, answer with the single line "Cannot: <one short sentence, in the language of the request, saying what is missing>" and no code block.',
].join("\n");

const withFilters = (names: readonly string[]) =>
  `The dashboard has these filters: ${names.join(", ")}. A filter's current value is the query parameter $param_<name>, for example $param_${names[0]}. Use one only when the request refers to that filter, and never use a parameter that is not in this list.`;
const NO_FILTERS = "The dashboard has no filters: use no query parameters.";

/** The chart types the chat chooses from, in the order they were tried. */
const CHAT_CHART_TYPES: readonly ChartType[] = [
  "bar",
  "line",
  "pie",
  "single-value",
  "gauge",
  "table",
  "graph",
  "map",
  "sankey",
  "sunburst",
];

/** The tried types the connection can feed. */
export function chatChartTypes(feedable: readonly string[]): ChartType[] {
  const allowed = new Set(feedable);
  return CHAT_CHART_TYPES.filter((t) => allowed.has(t));
}

/** Whether the chat writes a query for this type: it needs a shape to ask for. */
export const chatWrites = (type: ChartType) =>
  type !== "form" && QUERY_HINTS[type] !== undefined;

const shapeOf = (type: ChartType) =>
  (QUERY_HINTS[type] ?? "").replaceAll("\n", " ");

export interface ChatAsk {
  sentence: string;
  /** The widget's type now. */
  chart: ChartType;
  /** The person picked it. */
  picked: boolean;
  /** The query in the editor, or "". With one, the request changes it. */
  query: string;
  /** `chatChartTypes` of the connection. */
  charts: readonly ChartType[];
  /** The dashboard's filter names, never their values. */
  filters: readonly string[];
}

function instructions({ query, picked }: ChatAsk) {
  if (query) return FOLLOW_UP;
  return picked ? FIRST_TYPED : FIRST_ANY;
}

/** One request: no earlier messages, no rows, no filter values. */
export function buildChatPrompt(
  model: GroundingModel,
  ask: ChatAsk,
): { system: string; prompt: string } {
  const values: Record<string, string> = {
    language: model.connection.queryLanguage || "query",
    charts: ask.charts.map((t) => `- ${t}: ${shapeOf(t)}`).join("\n"),
    chart: ask.chart,
    shape: shapeOf(ask.chart),
    filters: ask.filters.length ? withFilters(ask.filters) : NO_FILTERS,
  };
  // One pass over the instructions, so nothing put in is read again.
  const system = instructions(ask).replace(
    /\{(language|charts|chart|shape|filters)\}/g,
    (_, key: string) => values[key],
  );
  const whole = requestPrompt(model, ask.sentence);
  if (!ask.query) return { system, prompt: whole };
  const tail = `Request: ${ask.sentence}`;
  const current = `Current query:\n\`\`\`\n${ask.query}\n\`\`\`\n\n`;
  return { system, prompt: `${whole.slice(0, -tail.length)}${current}${tail}` };
}

export type ChatRead =
  | { kind: "query"; chart: ChartType; query: string; says: string }
  | { kind: "cannot"; why: string }
  | { kind: "unusable" };

const UNUSABLE: ChatRead = { kind: "unusable" };
const MAX_LINE = 200;

/**
 * Anything a driver could bind: `$name` in any alphabet, `$1`, or a
 * backtick-quoted name. Strings and comments count too.
 */
const PARAMETER = /\$(`[^`]*`?|[\p{L}\p{M}\p{N}_]+)/gu;

/** A parameter that is not `$param_<filter>`. */
function readsOtherParameter(query: string, filters: readonly string[]) {
  const allowed = new Set(filters.map((f) => `param_${f}`));
  return [...query.matchAll(PARAMETER)].some(([, name]) => !allowed.has(name));
}

/**
 * "Chart: <type>", one fenced block, "Says: <line>"; or one "Cannot:" line.
 * Anything else, a chart outside `charts` or a parameter that is no filter of
 * the dashboard is thrown away.
 */
export function readChatAnswer(
  text: string,
  allowed: { charts: readonly string[]; filters: readonly string[] },
): ChatRead {
  const t = text.trim();
  if (t.startsWith("Cannot:")) {
    const why = t.slice("Cannot:".length).trim();
    return why && !why.includes(FENCE) && !why.includes("\n")
      ? { kind: "cannot", why }
      : UNUSABLE;
  }
  const first = t.indexOf("\n");
  const last = t.lastIndexOf("\n");
  if (first < 0 || last <= first) return UNUSABLE;
  const chart = /^Chart:\s*([a-z-]+)$/.exec(t.slice(0, first).trim())?.[1];
  const says = /^Says:\s*(\S.*)$/.exec(t.slice(last + 1).trim())?.[1];
  const query = parseAnswer(t.slice(first + 1, last));
  if (!chart || !allowed.charts.includes(chart)) return UNUSABLE;
  if (!says || says.length > MAX_LINE) return UNUSABLE;
  if (!query || readsOtherParameter(query, allowed.filters)) return UNUSABLE;
  return { kind: "query", chart: chart as ChartType, query, says };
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
