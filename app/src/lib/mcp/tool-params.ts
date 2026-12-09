import { z } from "zod";
import type { McpToolParam } from "@/lib/db/schema";

/** Client-safe: no server imports, the Tools dialog uses it too (#2419). */

export const TOOL_PREFIX = "saved_";
/** Rows a call returns when the agent names no `limit`. */
export const DEFAULT_ROW_LIMIT = 100;
/** `limit` is the tool's own row-limit argument, so no query may use it. */
export const RESERVED_PARAM = "limit";

const SLUG = /^[a-z][a-z0-9_]{0,47}$/;

export function isValidSlug(slug: string): boolean {
  return SLUG.test(slug);
}

/** Without its leading and trailing underscores; a loop, so no regex backtracks. */
function trimUnderscores(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && text[start] === "_") start++;
  while (end > start && text[end - 1] === "_") end--;
  return text.slice(start, end);
}

/** A slug proposed from a template's name; "" when nothing usable is left. */
export function proposeSlug(name: string): string {
  let slug = trimUnderscores(name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "_"));
  if (slug === "") return "";
  if (!/^[a-z]/.test(slug)) slug = `q_${slug}`;
  return trimUnderscores(slug.slice(0, 48));
}

/** The `$param_` names of one query, once each, in order of appearance. */
export function queryParamNames(query: string): string[] {
  const names = new Set<string>();
  for (const m of query.matchAll(/\$param_(\w+)/g)) names.add(m[1]);
  return [...names];
}

const ARGUMENT_TYPES = new Map<string, () => z.ZodType>([
  ["number", () => z.number()],
  ["boolean", () => z.boolean()],
]);

function argumentSchema(spec: McpToolParam | undefined) {
  const base = (ARGUMENT_TYPES.get(spec?.type ?? "") ?? (() => z.string()))();
  return spec?.description ? base.describe(spec.description) : base;
}

/**
 * The input of a saved tool: one required argument per `$param_` name, typed
 * as stored (a name with no stored type is text), plus `limit`. Nothing else;
 * the caller registers it `.strict()` so unknown arguments are refused.
 */
export function toolInputShape(
  names: readonly string[],
  specs: Record<string, McpToolParam>,
) {
  const shape: Record<string, z.ZodType> = {};
  for (const name of names) shape[name] = argumentSchema(specs[name]);
  shape[RESERVED_PARAM] = z
    .number()
    .int()
    .positive()
    .default(DEFAULT_ROW_LIMIT);
  return shape;
}

/** Arguments to the query's parameter map: `year` becomes `param_year`. */
export function bindArguments(
  args: Record<string, unknown>,
): Record<string, unknown> {
  const bound: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(args)) {
    if (name !== RESERVED_PARAM) bound[`param_${name}`] = value;
  }
  return bound;
}
