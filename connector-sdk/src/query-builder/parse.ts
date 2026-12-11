import {
  FILTER_OPS,
  MAX_FILTERS,
  MAX_PICK_ROWS,
  MAX_RELATIONSHIPS,
  MEASURE_FNS,
  type BuilderPath,
  type BuilderPicks,
} from "./types";

/** A parameter name: what `$param_<name>` can carry and nothing else. */
export const PARAMETER_NAME = /^[A-Za-z0-9_]+$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isName = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= 500;

const fail = (error: string): never => {
  throw new Error(error);
};

function step(v: unknown, steps: number, what: string): number {
  if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > steps) {
    fail(`${what}: step is not on the path`);
  }
  return v as number;
}

function fieldRef(v: unknown, steps: number, what: string) {
  if (!isObj(v) || !isName(v.field)) fail(`${what}: a field is needed`);
  const o = v as Obj;
  return { step: step(o.step, steps, what), field: o.field as string };
}

function measure(v: unknown, steps: number) {
  if (!isObj(v) || !MEASURE_FNS.includes(v.fn as never)) {
    return fail("measure: unknown measure");
  }
  if (v.fn === "count") return { fn: "count", step: step(v.step, steps, "measure") };
  return { fn: v.fn, ...fieldRef(v, steps, "measure") };
}

function pathOf(v: unknown): BuilderPath {
  if (!isObj(v) || !isName(v.start) || !Array.isArray(v.steps)) {
    return fail("path: a start entity and steps are needed");
  }
  if (v.steps.length > MAX_RELATIONSHIPS) {
    fail(`path: at most ${MAX_RELATIONSHIPS} relationships`);
  }
  const steps = v.steps.map((s: unknown) => {
    if (
      !isObj(s) ||
      !isName(s.relationship) ||
      !isName(s.entity) ||
      (s.direction !== "out" && s.direction !== "in")
    ) {
      return fail("path: a step needs a relationship, a direction and an entity");
    }
    return {
      relationship: s.relationship,
      direction: s.direction as "out" | "in",
      entity: s.entity,
    };
  });
  return { start: v.start, steps };
}

function filterOf(v: unknown, steps: number) {
  if (!isObj(v) || !FILTER_OPS.includes(v.op as never)) {
    return fail("filter: unknown operator");
  }
  if (typeof v.parameter !== "string" || !PARAMETER_NAME.test(v.parameter)) {
    return fail("filter: a parameter name is letters, digits and underscores");
  }
  return {
    ...fieldRef(v, steps, "filter"),
    op: v.op,
    parameter: v.parameter,
  };
}

function build(input: unknown): BuilderPicks {
  if (!isObj(input)) return fail("picks: an object is needed");
  const path = pathOf(input.path);
  const n = path.steps.length;
  const common: Obj = { path };

  const filters = input.filters ?? [];
  if (!Array.isArray(filters) || filters.length > MAX_FILTERS) {
    fail(`filters: at most ${MAX_FILTERS}`);
  }
  if ((filters as unknown[]).length > 0) {
    common.filters = (filters as unknown[]).map((f) => filterOf(f, n));
  }
  if (input.sort !== undefined) {
    const s = input.sort;
    if (
      !isObj(s) ||
      (s.by !== "measure" && s.by !== "group") ||
      (s.direction !== "asc" && s.direction !== "desc")
    ) {
      fail("sort: by measure or group, asc or desc");
    }
    common.sort = { by: (s as Obj).by, direction: (s as Obj).direction };
  }
  if (input.rows !== undefined) {
    const r = input.rows;
    if (!Number.isInteger(r) || (r as number) < 1 || (r as number) > MAX_PICK_ROWS) {
      fail(`rows: a whole number from 1 to ${MAX_PICK_ROWS}`);
    }
    common.rows = r;
  }

  switch (input.shape) {
    case "measureByGroup":
      return {
        ...common,
        shape: "measureByGroup",
        group: fieldRef(input.group, n, "group"),
        measure: measure(input.measure, n),
      } as BuilderPicks;
    case "measure":
      return { ...common, shape: "measure", measure: measure(input.measure, n) } as BuilderPicks;
    case "fields": {
      const f = input.fields;
      if (!Array.isArray(f) || f.length < 1 || f.length > 20) {
        fail("fields: from 1 to 20 fields");
      }
      return {
        ...common,
        shape: "fields",
        fields: (f as unknown[]).map((x) => fieldRef(x, n, "fields")),
      } as BuilderPicks;
    }
    case "path":
      return { ...common, shape: "path" } as BuilderPicks;
    default:
      return fail("picks: unknown shape");
  }
}

/** Picks from untrusted JSON: a fresh object holding only known keys, or why not. */
export function parsePicks(
  input: unknown,
): { ok: true; picks: BuilderPicks } | { ok: false; error: string } {
  try {
    return { ok: true, picks: build(input) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** A path from untrusted JSON. */
export function parsePath(
  input: unknown,
): { ok: true; path: BuilderPath } | { ok: false; error: string } {
  try {
    return { ok: true, path: pathOf(input) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
