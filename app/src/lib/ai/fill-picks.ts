/**
 * A sentence fills the query builder's picks (#2663): what the model provider
 * is asked, and what of its answer is believed. It never writes a query.
 */
import {
  checkPicks,
  parsePicks,
  type BuilderPicks,
  type CheckContext,
} from "@neoboard/connection";
import { parseAnswer, requestPrompt } from "@/lib/ai/generate-query";
import type { GroundingModel } from "@/lib/ontology/grounding";
import { shapesFor } from "@/lib/query-builder/build-state";
import type { ChartType } from "@/plugins/chart-types";

type Shape = BuilderPicks["shape"];

/** Rows a sentence that names no number asks for (owner decision, 2026-12-26). */
export const UNSAID_ROWS = 1000;

const SHAPES: Record<Shape, string> = {
  measureByGroup:
    '- "measureByGroup": one number per group. "group":{"step","field"}, "measure":MEASURE, "sort":{"by":"measure" or "group","direction":"asc" or "desc"}',
  measure: '- "measure": one number. "measure":MEASURE',
  fields:
    '- "fields": a list of rows. "fields":[{"step","field"}], up to 6. It takes no sort.',
  path: '- "path": the entities and relationships themselves.',
};

const REASONS = [
  "not_in_model",
  "either_or",
  "absent",
  "partial_text",
  "relative_date",
  "computed",
  "measure_condition",
  "group_kind",
  "too_long",
  "other",
] as const;
export type MisfitReason = (typeof REASONS)[number];

/** Same model, chart type, sentence and shapes give the same bytes. */
export function buildFillPrompt(
  model: GroundingModel,
  chartType: ChartType,
  sentence: string,
  shapes: readonly Shape[],
): { system: string; prompt: string } {
  const measures = shapes.some((s) => s.startsWith("measure"));
  const system = [
    "You fill the picks of a query builder for a dashboard widget, from the model below. You never write a query.",
    "Answer with one JSON object and nothing else.",
    "Use only entity, relationship and property keys the model lists, exactly as written.",
    `The widget is a ${chartType} chart.`,
    "",
    "When the picks can say everything the request asks:",
    '{"picks":{"path":{"start":ENTITY,"steps":[{"relationship":KEY,"direction":"out" or "in","entity":ENTITY}]},"shape":SHAPE, ...}}',
    '- path: a start entity and at most 3 relationships followed one after another; "steps" is [] for the start entity alone. "out" goes from the join\'s "from" to its "to", "in" the other way.',
    '- "step" is 0 for the start entity, 1 for the entity the first relationship lands on, and so on.',
    "- A field is a property whose parentKey is the entity of its step. A property of a relationship cannot be picked.",
    "SHAPE is one of:",
    ...shapes.map((s) => SHAPES[s]),
    measures &&
      'MEASURE is {"fn":"count","step"}, which counts each entity once, or {"fn":"sum" or "avg" or "min" or "max","step","field"}.',
    '- "filters": at most 3, and all must hold: {"step","field","op":"=" or "!=" or "<" or "<=" or ">" or ">=","value":TEXT}. The value is always text in quotes; a date is YYYY-MM-DD.',
    shapes.some((s) => s !== "measure") &&
      '- "rows": a whole number, only when the request names how many.',
    "",
    "The picks cannot say: either this or that; that something is absent; part of a text; a date relative to today; a computed value such as a percentage, a ratio or a decade; two different numbers at once; a condition on a counted or summed number; a group by the kind of relationship; that two steps are the same one; a property of a relationship; more than 3 relationships or 3 filters.",
    "",
    "When any part of the request does not fit, answer this instead, and never leave the part out silently:",
    '{"misfit":{"part":WORDS,"reason":REASON}}',
    "- WORDS: the words of the request that do not fit, copied exactly.",
    `- REASON: one of ${REASONS.map((r) => `"${r}"`).join(",")}.`,
  ]
    .filter((line) => line !== false)
    .join("\n");
  return { system, prompt: requestPrompt(model, sentence) };
}

export type FillAnswer =
  | { kind: "picks"; picks: BuilderPicks }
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

/** The words of the sentence the provider pointed at, as the sentence has them. */
function partOf(part: unknown, sentence: string): string | null {
  if (typeof part !== "string") return null;
  const words = part.trim().split(/\s+/);
  const joined = words.join(" ");
  // Longer than the sentence cannot be in it, and would be a huge pattern.
  if (!joined || joined.length > sentence.length) return null;
  const pattern = words
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s+");
  return new RegExp(pattern, "iu").exec(sentence)?.[0] ?? null;
}

function misfitOf(misfit: unknown, sentence: string): FillAnswer {
  const said = isObj(misfit) ? misfit : {};
  return {
    kind: "misfit",
    part: partOf(said.part, sentence),
    reason: REASONS.find((r) => r === said.reason) ?? "other",
  };
}

interface Asked {
  sentence: string;
  chartType: ChartType;
  ctx: CheckContext;
}

/** What the sentence left unsaid, where the connector can say it. */
function withUnsaid(picks: BuilderPicks, ctx: CheckContext): BuilderPicks {
  const { rows, sort } = ctx.builder.steps;
  return {
    ...picks,
    ...(rows &&
      picks.shape !== "measure" &&
      picks.rows === undefined && { rows: UNSAID_ROWS }),
    // The window's own picks always carry a sort, largest first.
    ...(sort &&
      picks.shape === "measureByGroup" &&
      !picks.sort && { sort: { by: "measure", direction: "desc" } }),
  };
}

function picksOf(asked: unknown, { chartType, ctx }: Asked): FillAnswer {
  const parsed = parsePicks(asked);
  if (!parsed.ok) return invalid(`parse: ${parsed.error}`);
  const { picks } = parsed;
  if (!keptAll(asked, picks)) return invalid("dropped");
  if (picks.filters?.some((f) => f.parameter !== undefined)) {
    return invalid("selector");
  }
  if (
    (picks.sort && picks.shape !== "measureByGroup") ||
    (picks.rows !== undefined && picks.shape === "measure")
  ) {
    return invalid("ignored");
  }
  if (!shapesFor(chartType, ctx.builder.steps).includes(picks.shape)) {
    return invalid("shape");
  }
  const problem = checkPicks(picks, ctx);
  if (problem) return invalid(`check: ${problem}`);
  return { kind: "picks", picks: withUnsaid(picks, ctx) };
}

/** The provider's answer, which is untrusted text: this never throws. */
export function readFill(answer: string, asked: Asked): FillAnswer {
  const object = objectOf(answer);
  if (!object) return invalid("json");
  const { value } = object;
  const [key, ...others] = Object.keys(value);
  if (others.length > 0 || (key !== "picks" && key !== "misfit")) {
    return invalid("keys");
  }
  // A misfit fills nothing, so whatever else it holds changes nothing.
  if (key === "misfit") return misfitOf(value.misfit, asked.sentence);
  if (repeatsKey(object)) return invalid("dropped");
  return picksOf(value.picks, asked);
}
