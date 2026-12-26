/**
 * A sentence fills the query builder's picks (#2663): what the model provider
 * is asked, and what of its answer is believed. It never writes a query.
 */
import {
  checkPicks,
  parsePicks,
  QueryBuilderRefusal,
  type BuilderPicks,
  type BuilderSteps,
  type CheckContext,
} from "@neoboard/connection";
import { parseAnswer, requestPrompt } from "@/lib/ai/generate-query";
import type { GroundingModel } from "@/lib/ontology/grounding";
import { shapesFor } from "@/lib/query-builder/build-state";
import type { ChartType } from "@/plugins/chart-types";

type Shape = BuilderPicks["shape"];

/** Rows a sentence that names no number asks for (owner decision, 2026-12-26). */
export const UNSAID_ROWS = 1000;
/** The most fields the Build window lists (`build-lines.tsx`). */
const MAX_LIST_FIELDS = 6;

/** Why the picks cannot say something: each reason and what the provider reads. */
function reasonsFor({ follow, filter, typedValues }: BuilderSteps) {
  const filters = filter && typedValues;
  const limits = [follow && "3 relationships", filters && "3 filters"];
  const never = filters ? " (!= does not say never)" : "";
  return {
    not_in_model: "something the model does not list",
    either_or: "either this or that",
    absent: `that something is missing or never happened${never}, or a group with 0`,
    partial_text: "part of a text",
    relative_date: "a date relative to today",
    computed:
      "a percentage, a ratio, a decade, a month or a year taken out of a date, a time of day, how many different values a property has",
    measure_condition: "a condition on a counted or summed number",
    relationship_itself:
      "a relationship's own property, kind or count (an entity's property that stores a kind is an ordinary field)",
    too_long: `more than ${limits.filter(Boolean).join(" or ") || "the picks hold"}`,
    other:
      "two numbers or two groupings at once, other fields beside a number, a chosen order for a list, that two steps are the same one or different ones, or anything else",
  };
}
export type MisfitReason = keyof ReturnType<typeof reasonsFor>;

function pathLines(follow: boolean): string[] {
  const steps = follow
    ? '[{"relationship":KEY,"direction":"out" or "in","entity":ENTITY}]'
    : "[]";
  return [
    `{"picks":{"path":{"start":ENTITY,"steps":${steps}},"shape":SHAPE, ...}}`,
    follow
      ? '- path: a start entity and at most 3 relationships, each starting at the entity the one before landed on; "steps" is [] for the start entity alone. "out" goes from the join\'s "from" to its "to", "in" the other way. Only entities that have every relationship on the path are kept, so "at least one" needs no filter, and one that has none cannot be shown as 0.'
      : '- path: a start entity alone; "steps" is [].',
    follow
      ? '- "step" is 0 for the start entity, 1 for the entity the first relationship lands on, and so on.'
      : '- "step" is 0, the start entity.',
    '- A field is a property whose parentKey is "entity:" followed by the key of its step\'s entity. "start" and "entity" take the key alone.',
  ];
}

function groupLine(chartType: ChartType, steps: BuilderSteps): string {
  const line = chartType === "line";
  let text =
    '- "measureByGroup": one number per group; a group is one exact value of one property. "group":{"step","field"}, "measure":MEASURE';
  if (steps.sort) {
    const unsorted = line
      ? 'Without "sort" the groups come in their own ascending order.'
      : 'Without "sort" the largest number comes first; along a year or a date, sort by group, asc.';
    text += `, "sort":{"by":"measure" or "group","direction":"asc" or "desc"}. ${unsorted}`;
  } else {
    text += ".";
  }
  if (steps.rows && steps.measures.includes("max")) {
    // A line chart is not largest-first unless asked.
    const sorted = line && steps.sort ? ", sorted by measure, desc" : "";
    text += ` To list the N largest or latest by a number, group by the name and take max of that number${sorted}.`;
  }
  return text;
}

function measureLine(measures: BuilderSteps["measures"]): string {
  const onNumber = measures.filter((fn) => fn !== "count");
  const forms = [
    measures.length > onNumber.length && '{"fn":"count","step"}',
    onNumber.length > 0 &&
      `{"fn":${onNumber.map((fn) => `"${fn}"`).join(" or ")},"step","field"} on a number property`,
  ].filter(Boolean);
  return `MEASURE is ${forms.join(", or ")}. Each entity is used once per group. When the model marks a primaryKey on some properties, an entity that has none can be counted only when it is the whole path, and never measured.`;
}

/** Same model, chart type, sentence and steps give the same bytes. */
export function buildFillPrompt(
  model: GroundingModel,
  chartType: ChartType,
  sentence: string,
  steps: BuilderSteps,
): { system: string; prompt: string } {
  const shapes = new Set<Shape>(shapesFor(chartType, steps));
  const grouped = shapes.has("measureByGroup");
  const system = [
    "You fill the picks of a query builder for a dashboard widget, from the model below. You never write a query.",
    "Answer with one JSON object and nothing else.",
    "Use only entity, relationship and property keys the model lists, exactly as written.",
    `The widget is a ${chartType} chart.`,
    "",
    "When the picks can say everything the request asks:",
    ...pathLines(steps.follow),
    "SHAPE is one of:",
    grouped && groupLine(chartType, steps),
    shapes.has("measure") && '- "measure": one number. "measure":MEASURE',
    shapes.has("fields") &&
      `- "fields": a list of rows, equal rows shown once, always in ascending order of the first field, then the next. "fields":[{"step","field"}], up to ${MAX_LIST_FIELDS}. It takes no sort.`,
    shapes.has("path") &&
      '- "path": the entities and relationships themselves.',
    (grouped || shapes.has("measure")) && measureLine(steps.measures),
    steps.filter &&
      steps.typedValues &&
      '- "filters": at most 3, and all must hold: {"step","field","op":"=" or "!=" or "<" or "<=" or ">" or ">=","value":TEXT}. The value is always text in quotes. Text is compared whole, and letter case counts unless the database ignores it. A number is digits, with a point for decimals. A date is YYYY-MM-DD and compares by whole day. A boolean is true or false. An entity with no value never matches, not even with !=.',
    steps.rows &&
      [...shapes].some((s) => s !== "measure") &&
      '- "rows": a whole number from 1 to 10000, only when the request names how many. It counts result rows, on a graph whole paths.',
    "",
    "The picks cannot say the following. The word before each is its REASON:",
    ...Object.entries(reasonsFor(steps)).map(
      ([reason, meaning]) => `- "${reason}": ${meaning}`,
    ),
    "",
    "When any part of the request does not fit, answer this instead, and never leave the part out silently:",
    '{"misfit":{"part":WORDS,"reason":REASON}}',
    "- WORDS: the words of the request that do not fit, copied exactly.",
  ]
    .filter((line) => line !== false)
    .join("\n");
  return { system, prompt: requestPrompt(model, sentence) };
}

export type FillAnswer =
  /** `unsaidRows`: the rows are ours, not the provider's. */
  | { kind: "picks"; picks: BuilderPicks; unsaidRows: boolean }
  | { kind: "misfit"; part: string | null; reason: MisfitReason }
  /**
   * For tests and the trial. `problem` must never be logged or audited: it can
   * name the Model.
   */
  | { kind: "invalid"; problem: string };

const invalid = (problem: string): FillAnswer => ({
  kind: "invalid",
  problem,
});

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The answer's JSON object, bare or in exactly one json fence. */
function objectOf(answer: string): { text: string; value: Obj } | null {
  const trimmed = answer.trim();
  const text = trimmed.startsWith("```")
    ? /^```(json)?[ \t]*\r?\n/.test(trimmed) && parseAnswer(trimmed)
    : trimmed;
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    return isObj(value) ? { text, value } : null;
  } catch {
    return null;
  }
}

/** JSON.parse keeps only the last of two equal keys: count what was written. */
function repeatsKey({ text, value }: { text: string; value: Obj }): boolean {
  const written = [...text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"(\s*:)?/g)].filter(
    (m) => m[1],
  ).length;
  // A stack, not recursion: the depth is whatever the provider sent.
  const left: unknown[] = [value];
  let kept = 0;
  while (left.length > 0) {
    const v = left.pop();
    if (typeof v !== "object" || v === null) continue;
    const inner = Object.values(v);
    if (!Array.isArray(v)) kept += inner.length;
    for (const x of inner) left.push(x);
  }
  return written !== kept;
}

/** Is everything in `asked` also in `got`? */
function keptAll(asked: unknown, got: unknown): boolean {
  if (typeof asked !== "object" || asked === null) return asked === got;
  if (typeof got !== "object" || got === null) return false;
  return Object.entries(asked).every(([key, v]) =>
    Object.hasOwn(got, key)
      ? keptAll(v, (got as Obj)[key])
      : key === "filters" && Array.isArray(v) && v.length === 0,
  );
}

/** A letter or digit of a script that puts gaps between its words. */
const IN_WORD = String.raw`(?:(?![\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Thai}])[\p{L}\p{M}\p{N}])`;
/** Not between two characters of one word. */
const AT_WORD_EDGE = `(?<!${IN_WORD}(?=${IN_WORD}))`;
/** Quotes, punctuation and blanks an answer may wrap its words in. */
const WRAPPING = /[\p{P}\s`]/u;

function unwrapped(text: string): string {
  const chars = [...text];
  let from = 0;
  let to = chars.length;
  while (from < to && WRAPPING.test(chars[from])) from++;
  while (to > from && WRAPPING.test(chars[to - 1])) to--;
  return chars.slice(from, to).join("");
}

/** `part` as the sentence has it, on whole words, or null. */
function wordsIn(sentence: string, part: string): string | null {
  const words = part.trim().split(/\s+/);
  const joined = words.join(" ");
  // Longer than the sentence cannot be in it, and would be a huge pattern.
  if (!joined || joined.length > sentence.length) return null;
  const body = words
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s+");
  const pattern = AT_WORD_EDGE + body + AT_WORD_EDGE;
  return new RegExp(pattern, "iu").exec(sentence)?.[0] ?? null;
}

/** The words of the sentence the provider pointed at, as the sentence has them. */
function partOf(part: unknown, sentence: string): string | null {
  if (typeof part !== "string") return null;
  return wordsIn(sentence, part) ?? wordsIn(sentence, unwrapped(part));
}

function misfitOf(misfit: unknown, { sentence, ctx }: Asked): FillAnswer {
  const said = isObj(misfit) ? misfit : {};
  const reasons = Object.keys(reasonsFor(ctx.builder.steps)) as MisfitReason[];
  return {
    kind: "misfit",
    part: partOf(said.part, sentence),
    reason: reasons.find((r) => r === said.reason) ?? "other",
  };
}

interface Asked {
  sentence: string;
  chartType: ChartType;
  ctx: CheckContext;
}

/** What the sentence left unsaid, where the connector can say it. */
function withUnsaid(picks: BuilderPicks, { chartType, ctx }: Asked) {
  const { rows, sort } = ctx.builder.steps;
  const unsaidRows =
    rows && picks.shape !== "measure" && picks.rows === undefined;
  // A line's axis follows the row order; elsewhere the window's own picks
  // start largest first.
  const unsorted =
    chartType === "line"
      ? ({ by: "group", direction: "asc" } as const)
      : ({ by: "measure", direction: "desc" } as const);
  const filled: BuilderPicks = {
    ...picks,
    ...(unsaidRows && { rows: UNSAID_ROWS }),
    ...(sort &&
      picks.shape === "measureByGroup" &&
      !picks.sort && { sort: unsorted }),
  };
  return { picks: filled, unsaidRows };
}

/** Why the connector's builder refuses the picks; its own bugs are thrown. */
function refusal(picks: BuilderPicks, { builder, terms }: CheckContext) {
  try {
    builder.build(picks, terms);
    return undefined;
  } catch (e) {
    if (e instanceof QueryBuilderRefusal) return e.message;
    throw e;
  }
}

function picksOf(said: unknown, asked: Asked): FillAnswer {
  const { chartType, ctx } = asked;
  const parsed = parsePicks(said);
  if (!parsed.ok) return invalid(`parse: ${parsed.error}`);
  const { picks } = parsed;
  if (!keptAll(said, picks)) return invalid("dropped");
  if (picks.filters?.some((f) => f.parameter !== undefined)) {
    return invalid("selector");
  }
  // A sort elsewhere is either ignored by the builders or (a list's direction)
  // honoured by them but not shown by the window.
  if (
    (picks.sort && picks.shape !== "measureByGroup") ||
    (picks.rows !== undefined && picks.shape === "measure")
  ) {
    return invalid("ignored");
  }
  if (picks.shape === "fields" && picks.fields.length > MAX_LIST_FIELDS) {
    return invalid("fields");
  }
  if (!shapesFor(chartType, ctx.builder.steps).includes(picks.shape)) {
    return invalid("shape");
  }
  const problem = checkPicks(picks, ctx);
  if (problem) return invalid(`check: ${problem}`);
  const filled = withUnsaid(picks, asked);
  const refused = refusal(filled.picks, ctx);
  if (refused) return invalid(`build: ${refused}`);
  return { kind: "picks", ...filled };
}

/**
 * The provider's answer, which is untrusted text: nothing in it throws. Only a
 * bug in a connector's builder does.
 */
export function readFill(answer: string, asked: Asked): FillAnswer {
  const object = objectOf(answer);
  if (!object) return invalid("json");
  const { value } = object;
  const [key, ...others] = Object.keys(value);
  if (others.length > 0 || (key !== "picks" && key !== "misfit")) {
    return invalid("keys");
  }
  // A misfit fills nothing, so whatever else it holds changes nothing.
  if (key === "misfit") return misfitOf(value.misfit, asked);
  if (repeatsKey(object)) return invalid("dropped");
  return picksOf(value.picks, asked);
}
