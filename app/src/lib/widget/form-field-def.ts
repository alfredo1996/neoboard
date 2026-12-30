import type { RelativeDatePreset } from "@neoboard/components";
import type { ParameterType } from "@/stores/parameter-store";
import { resolveRelativePreset } from "@/lib/shared/date-utils";

/**
 * Optional type-based validation applied to a field's value on blur.
 * Independent from `parameterType` (the widget shape) so a free-form `text`
 * input can still validate as a number, email, or date.
 */
export type FormFieldValidationType = "text" | "number" | "email" | "date";

export interface FormFieldDef {
  id: string;
  label: string;
  parameterName: string; // without $param_ prefix
  parameterType: ParameterType; // all 8 types
  required?: boolean; // when false, empty value passes null to the query instead of being omitted
  validationType?: FormFieldValidationType; // blur-time value validation
  seedQuery?: string; // for select/multi-select/cascading-select
  staticOptions?: string; // for select: comma-separated static options (e.g. "low,medium,high")
  parentParameterName?: string; // for cascading-select
  rangeMin?: number; // for number-range
  rangeMax?: number;
  rangeStep?: number;
  placeholder?: string;
  searchable?: boolean;
}

/** A slider's [min, max], with the defaults it is drawn with. */
const rangeBounds = (f: FormFieldDef): [number, number] => [
  f.rangeMin ?? 0,
  f.rangeMax ?? 100,
];

/** Whether a slider's bounds differ from the ones it had. */
const boundsChanged = (old: FormFieldDef, f: FormFieldDef) =>
  f.parameterType === "number-range" &&
  String(rangeBounds(old)) !== String(rangeBounds(f));

/**
 * A field's starting value if it restarts, else the one it holds, pulled inside
 * a slider's new bounds; an emptied one stays empty.
 */
function nextValue(
  field: FormFieldDef,
  restarts: boolean,
  rebounded: boolean,
  start: unknown,
  held: unknown,
): unknown {
  if (restarts) return start;
  if (!rebounded || !Array.isArray(held)) return held;
  const [min, max] = rangeBounds(field);
  return held.map((v) => Math.min(Math.max(Number(v), min), max));
}

/** Each field's dashboard parameter, else a slider's full range, else nothing. */
function startingValues(
  fields: FormFieldDef[],
  dashboardValues: Record<string, unknown>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const f of fields) {
    let value = dashboardValues[f.parameterName];
    if (value === undefined && f.parameterType === "number-range") {
      value = rangeBounds(f);
    }
    values[f.parameterName] = value;
  }
  return values;
}

/**
 * What a form's fields hold before anyone touches them: the dashboard parameter
 * of the same name, else a slider's full range (so a submit sends the range it
 * shows), else nothing. The first load and the reset after a submit share it.
 */
export function formInitialValues(
  fields: FormFieldDef[],
  dashboardValues: Record<string, unknown>,
): Record<string, unknown> {
  const values = startingValues(fields, dashboardValues);
  const brought = new Set(Object.keys(values));
  return cascade(fields, {}, values, undefined, { dashboard: values, brought });
}

// An object (a date range) compares by its contents; 1 and "1" still match.
function comparable(value: unknown): string {
  if (typeof value === "object" && value !== null) return JSON.stringify(value);
  return String((value ?? "") as string | number | boolean);
}

const sameValue = (a: unknown, b: unknown) => comparable(a) === comparable(b);

// The fields that load options, the ones a named parent makes cascading. The
// editor leaves the parent's name behind when a field takes another type.
const CASCADES = new Set(["cascading-select", "select", "multi-select"]);
const parentOf = (field: FormFieldDef) =>
  CASCADES.has(field.parameterType) ? field.parentParameterName : undefined;

/**
 * What a seeding hands the cascade: the fields' starting values from the
 * dashboard, which of them this change brought, and which fields the editor
 * gave another parent or type.
 */
interface Offer {
  dashboard: Record<string, unknown>;
  brought: Set<string>;
  edited?: Set<string>;
}

/** The value a child takes under its settled parent; nothing if it keeps its own. */
function replacement(
  { parameterName: name, parameterType }: FormFieldDef,
  parent: string,
  before: Record<string, unknown>,
  next: Record<string, unknown>,
  touched?: Set<string>,
  offer?: Offer,
): { value: unknown } | undefined {
  const orphan =
    parameterType === "cascading-select" && comparable(next[parent]) === "";
  const kept =
    !offer?.edited?.has(name) && sameValue(before[parent], next[parent]);
  const fits = offer?.brought.has(name)
    ? sameValue(next[parent], offer.dashboard[parent])
    : undefined;
  // Just taken from the dashboard, where it sits under another parent.
  const stray = fits === false && !touched?.has(name);
  if (!orphan && kept && !stray) return undefined;
  return { value: !orphan && fits ? offer?.dashboard[name] : undefined };
}

/**
 * The one cascade rule, applied to each field after its parent (#2779):
 * - a cascading field under an empty parent holds nothing;
 * - a child whose parent changed from `before` to `after`, or that the editor
 *   `edited` to another parent or type, takes the dashboard value that change
 *   brought, else nothing;
 * - a dashboard value for a child holds only under the dashboard's parent.
 * A parent that is not a field of the form is the dashboard's: no rule applies.
 * Either way the value is no longer the viewer's, so the child leaves `touched`.
 */
export function cascade(
  fields: FormFieldDef[],
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  touched?: Set<string>,
  offer?: Offer,
): Record<string, unknown> {
  const next = { ...after };
  const byName = new Map(fields.map((f) => [f.parameterName, f]));
  const settled = new Set<string>();
  const settle = (field: FormFieldDef) => {
    const { parameterName: name } = field;
    const parent = parentOf(field);
    // Marked before the parent is visited, so a loop of parents ends.
    if (!parent || settled.has(name)) return;
    settled.add(name);
    const above = byName.get(parent);
    if (!above) return;
    settle(above);
    const replaced = replacement(field, parent, before, next, touched, offer);
    if (!replaced) return;
    next[name] = replaced.value;
    touched?.delete(name);
  };
  for (const field of fields) settle(field);
  return next;
}

/** What the last seeding saw, so the next one can tell what moved. */
export interface FormSeed {
  fields: FormFieldDef[];
  dashboardValues: Record<string, unknown>;
}

/**
 * The fields' values after the dashboard parameters or the field definitions
 * change. An untouched field follows its parameter when that parameter's own
 * value moved, and an untouched slider follows its bounds; every other value on
 * screen stays, an emptied one too (a moved slider's clamped into new bounds,
 * #2858). Then the cascade rule has the last word (#2779).
 */
export function seedFormValues(
  prev: Record<string, unknown>,
  seen: FormSeed,
  now: FormSeed,
  touched: Set<string>,
): Record<string, unknown> {
  const { fields, dashboardValues } = now;
  const start = startingValues(fields, dashboardValues);
  const fieldsSeen = new Map(seen.fields.map((f) => [f.parameterName, f]));
  const moved = new Set(
    fields
      .map((f) => f.parameterName)
      .filter(
        (name) =>
          dashboardValues[name] !== undefined &&
          // Strict, unlike the cascade: a database may tell 1 from "1".
          JSON.stringify(seen.dashboardValues[name]) !==
            JSON.stringify(dashboardValues[name]),
      ),
  );

  const next: Record<string, unknown> = {};
  // The fields this change brought a value: moved, new to the form or retyped.
  const brought = new Set<string>();
  const edited = new Set<string>();
  for (const field of fields) {
    const { parameterName: name, parentParameterName: parent } = field;
    const old = fieldsSeen.get(name) ?? field;
    const retyped = old.parameterType !== field.parameterType;
    // Edited: the old value belongs to the old parent, or has the old type's
    // shape.
    if (retyped || old.parentParameterName !== parent) edited.add(name);
    const isNew = !Object.hasOwn(prev, name);
    if (moved.has(name) || isNew || retyped) brought.add(name);
    // A restarted field holds nothing of the viewer's: it follows again.
    if (isNew || retyped) touched.delete(name);
    const rebounded = boundsChanged(old, field);
    const restarts =
      isNew ||
      retyped ||
      ((moved.has(name) || rebounded) && !touched.has(name));
    next[name] = nextValue(field, restarts, rebounded, start[name], prev[name]);
  }
  const offer = { dashboard: start, brought, edited };
  return cascade(fields, prev, next, touched, offer);
}

/** Build the params object to send to the write-query API. */
export function buildFormParams(
  fields: FormFieldDef[],
  localValues: Record<string, unknown>,
): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (const field of fields) {
    const v = localValues[field.parameterName];
    if (v === undefined || v === null || v === "") {
      if (!field.required) {
        // Optional field: pass null so the query runs with null for this param
        if (field.parameterType === "date-range") {
          params[`param_${field.parameterName}_from`] = null;
          params[`param_${field.parameterName}_to`] = null;
        } else if (field.parameterType === "number-range") {
          params[`param_${field.parameterName}_min`] = null;
          params[`param_${field.parameterName}_max`] = null;
        } else {
          params[`param_${field.parameterName}`] = null;
          if (field.parameterType === "date-relative") {
            params[`param_${field.parameterName}_from`] = null;
            params[`param_${field.parameterName}_to`] = null;
          }
        }
      }
      continue;
    }
    if (
      field.parameterType === "date-range" &&
      typeof v === "object" &&
      v !== null
    ) {
      const r = v as { from?: string; to?: string };
      if (!r.from && !r.to) {
        // Empty date-range object — treat same as null
        if (!field.required) {
          params[`param_${field.parameterName}_from`] = null;
          params[`param_${field.parameterName}_to`] = null;
        }
      } else {
        if (r.from) params[`param_${field.parameterName}_from`] = r.from;
        if (r.to) params[`param_${field.parameterName}_to`] = r.to;
      }
    } else if (field.parameterType === "number-range" && Array.isArray(v)) {
      params[`param_${field.parameterName}_min`] = v[0];
      params[`param_${field.parameterName}_max`] = v[1];
    } else {
      params[`param_${field.parameterName}`] = v;
      // The key stays for saved forms that store it; the range it means as of
      // this submit comes with it, as a Relative Date selector provides (#2779).
      if (field.parameterType === "date-relative") {
        const { from, to } = resolveRelativePreset(v as RelativeDatePreset);
        params[`param_${field.parameterName}_from`] = from || null;
        params[`param_${field.parameterName}_to`] = to || null;
      }
    }
  }
  return params;
}

/**
 * Every parameter a submit of these fields can send, named as buildFormParams
 * names them. The write route binds a saved form's submit to these (#1831).
 */
export function formParamNames(fields: FormFieldDef[]): Set<string> {
  // ponytail: a blank optional field sends each of its parameters as null, so
  // buildFormParams over no values names them all: one naming rule, not two.
  const optional = fields.map((field) => ({ ...field, required: false }));
  return new Set(Object.keys(buildFormParams(optional, {})));
}
