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

/**
 * What a form's fields hold before anyone touches them: the dashboard parameter
 * of the same name, else a slider's full range (so a submit sends the range it
 * shows), else nothing. The first load and the reset after a submit share it.
 */
export function formInitialValues(
  fields: FormFieldDef[],
  dashboardValues: Record<string, unknown>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const f of fields) {
    let value = dashboardValues[f.parameterName];
    if (value === undefined && f.parameterType === "number-range") {
      value = [f.rangeMin ?? 0, f.rangeMax ?? 100];
    }
    values[f.parameterName] = value;
  }
  return values;
}

// An object (a date range) compares by its contents; 1 and "1" still match.
function comparable(value: unknown): string {
  if (typeof value === "object" && value !== null) return JSON.stringify(value);
  return String((value ?? "") as string | number | boolean);
}

const sameValue = (a: unknown, b: unknown) => comparable(a) === comparable(b);

/**
 * Empties a cascading field whose parent changed between `before` and `after`,
 * unless the same change gave the child a new value: the pair was written
 * together (#2779). Grandchildren follow. A reset writes every field at once
 * and does not come through here.
 */
export function clearOrphans(
  fields: FormFieldDef[],
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, unknown> {
  const next = { ...after };
  const changed = (name: string) => !sameValue(before[name], next[name]);
  let cleared = true;
  while (cleared) {
    cleared = false;
    for (const { parameterName: name, parentParameterName: parent } of fields) {
      if (!parent || next[name] === undefined) continue;
      if (changed(parent) && !changed(name)) {
        next[name] = undefined;
        cleared = true;
      }
    }
  }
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
 * value moved; every other value on screen stays, an emptied one too (#2779).
 * A child left empty by its parent's change leaves `touched`, so it takes a new
 * dashboard value written together with its parent's.
 */
export function seedFormValues(
  prev: Record<string, unknown>,
  seen: FormSeed,
  now: FormSeed,
  touched: Set<string>,
): Record<string, unknown> {
  const { fields, dashboardValues } = now;
  const initial = formInitialValues(fields, dashboardValues);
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

  const next = Object.fromEntries(
    fields.map((field) => {
      const { parameterName: name, parentParameterName: parent } = field;
      const old = fieldsSeen.get(name) ?? field;
      // Re-pointed in the editor: the old value belongs to the old parent.
      if (parent && old.parentParameterName !== parent)
        return [name, undefined];
      // Another type in the editor: the old value has the old type's shape.
      if (old.parameterType !== field.parameterType) {
        return [name, initial[name]];
      }
      const follows = moved.has(name) && !touched.has(name);
      const keeps = !follows && Object.hasOwn(prev, name);
      return [name, keeps ? prev[name] : initial[name]];
    }),
  );

  const settled = clearOrphans(fields, prev, next);
  const parentMoved = (parent: string) =>
    !sameValue(prev[parent], settled[parent]);
  const orphans = fields.filter(
    ({ parameterName: name, parentParameterName: parent }) =>
      parent &&
      settled[name] === undefined &&
      (prev[name] !== undefined || parentMoved(parent)),
  );
  for (const { parameterName: name } of orphans) {
    touched.delete(name);
    if (moved.has(name)) settled[name] = dashboardValues[name];
  }
  return settled;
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
