/**
 * The one check of a typed filter value (#2837), per value type. The route, the
 * connectors and the Build window all read it, so this file imports no runtime
 * code: it is bundled for the browser as `@neoboard/connector-sdk/values`.
 */
import type { ValueType } from "./types";

/** The most characters of any typed value. */
export const MAX_VALUE_CHARS = 500;

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A day the calendar has, from year 1. */
function isDay(value: string): boolean {
  const m = DAY.exec(value);
  if (!m || m[1] === "0000") return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value);
}

const RULES: Record<ValueType, (v: string) => string | undefined> = {
  number: (v) =>
    NUMBER.test(v) ? undefined : "must be a number, with a point for decimals",
  text: (v) => {
    if (v.includes("\0")) return "cannot hold a NUL";
    // The app and the connectors rewrite it, with no idea of quotes.
    return v.includes("$param_") ? 'cannot hold "$param_"' : undefined;
  },
  date: (v) => (isDay(v) ? undefined : "must be a real day, YYYY-MM-DD"),
  boolean: (v) =>
    v === "true" || v === "false" ? undefined : "must be true or false",
};

/**
 * Why `value` cannot be compared as a `type`, or undefined. The answer never
 * repeats the value.
 */
export function typedValueProblem(
  type: ValueType,
  value: string,
): string | undefined {
  if (value.length > MAX_VALUE_CHARS) {
    return `must be at most ${MAX_VALUE_CHARS} characters`;
  }
  return RULES[type](value);
}
