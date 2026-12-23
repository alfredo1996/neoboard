import type { DashboardLayoutV2 } from "@/lib/db/schema";
import { isParamUnset } from "@/lib/parameter/is-param-unset";
import { emptyChipWord } from "@/lib/parameter/date-chip-text";
import { filterClearNames } from "@/lib/parameter/dashboard-filters";
import { decodeItem } from "@/lib/shared/url-params";
import type { ParameterType } from "@/stores/parameter-store";

/**
 * A parameter widget's configured "Default value", with enough of the widget's
 * own configuration to seed the store correctly.
 *
 * `type` and `rangeMin` are here because the caller needs them and only the
 * widget knows them. Before #1517 this helper returned a bare
 * `name -> value` map, so every default was applied as `"text"`: a
 * `number-range` never got its `{name}_min` / `{name}_max` companions — the
 * only thing its queries actually read — and a `multi-select` default reached
 * the store as a scalar where an array was expected.
 */
export interface ParamDefault {
  /** Parameter name, without the `param_` prefix. */
  name: string;
  /** Editor text (`n:1999` marked as in a link), or what an import wrote. */
  value: unknown;
  /** The widget's parameter type, used to coerce and to seed companions. */
  type: ParameterType;
  /** The widget that configured it — lets the parameter chip link back. */
  widgetId: string;
  /** Lower bound for `number-range`, used as the `_min` companion. */
  rangeMin?: number;
}

/**
 * The configured default for one widget, or `null` if it has none.
 * Split out of the page/widget walk so neither half carries the other's
 * branching.
 */
function readWidgetDefault(
  widget: DashboardLayoutV2["pages"][number]["widgets"][number],
): ParamDefault | null {
  if (widget.chartType !== "parameter-select") return null;
  const opts = (widget.settings?.chartOptions ?? {}) as Record<string, unknown>;
  const name = opts.parameterName as string | undefined;
  const value = opts.defaultValue;
  // 0 and false are real defaults; only absent, empty or [] means none (#2380).
  if (!name || isParamUnset(value)) return null;

  const type = (opts.parameterType as ParameterType | undefined) ?? "select";
  if (type !== "number-range") {
    return { name, value, type, widgetId: widget.id };
  }
  const min = Number(opts.rangeMin);
  return {
    name,
    value,
    type,
    widgetId: widget.id,
    rangeMin: Number.isFinite(min) ? min : 0,
  };
}

/**
 * Extract default parameter values from parameter-select widgets in the layout.
 * Returns one entry per widget that has a non-empty default, in page order.
 */
export function extractParamDefaults(
  layout: DashboardLayoutV2,
): ParamDefault[] {
  return layout.pages
    .flatMap((page) => page.widgets)
    .map(readWidgetDefault)
    .filter((entry): entry is ParamDefault => entry !== null);
}

function selectorOptions(layout: DashboardLayoutV2): Record<string, unknown>[] {
  return layout.pages
    .flatMap((page) => page.widgets)
    .filter((w) => w.chartType === "parameter-select")
    .map((w) => (w.settings?.chartOptions ?? {}) as Record<string, unknown>);
}

/** `[child, parent]` for every selector that names a parent parameter. */
export function extractCascades(layout: DashboardLayoutV2): [string, string][] {
  return selectorOptions(layout).flatMap(
    ({ parameterName: child, parentParameterName: parent }) =>
      typeof child === "string" && typeof parent === "string" && child && parent
        ? [[child, parent] as [string, string]]
        : [],
  );
}

/**
 * Every parameter whose selector has "Empty means no filter" on (#2628), each
 * with the word it reads empty (`emptyChipWord`), with its range companions (`_from`/`_to`, `_min`/`_max`): all of them bind `null`
 * when unset. A saved selector with no `optional` reads as off.
 */
export function extractOptionalNames(
  layout: DashboardLayoutV2,
): Map<string, string> {
  const selectors = selectorOptions(layout);
  // A name a selector of its own defines is not a companion, whatever it ends
  // in: a required `period_from` stays required beside an optional `period`.
  const defined = new Set(
    selectors.flatMap((o) =>
      typeof o.parameterName === "string" ? [o.parameterName] : [],
    ),
  );
  // Two selectors may share a name (on two pages): required wins, so a name is
  // optional only when every selector defining it is.
  const required = new Set(
    selectors.flatMap((o) =>
      o.optional !== true && typeof o.parameterName === "string"
        ? filterClearNames(o.parameterName)
        : [],
    ),
  );
  const names = new Map<string, string>();
  for (const opts of selectors) {
    const name = opts.parameterName;
    if (opts.optional !== true || typeof name !== "string") continue;
    const word = emptyChipWord(opts.parameterType, layout.settings?.locale);
    for (const n of filterClearNames(name)) {
      if (!required.has(n) && (n === name || !defined.has(n)))
        names.set(n, word);
    }
  }
  return names;
}

/** The empty values an optional selector can send instead of `null` (#2683). */
const EMPTY_FOR_TYPE: Record<string, () => "" | never[]> = {
  select: () => "",
  text: () => "",
  "multi-select": () => [],
};

/**
 * The empty value a selector sends while unset (#2683): `""` for select and
 * text, `[]` for multi-select, and only the one its current type takes, so a
 * `""` left on a selector changed to multi-select, or anything an imported
 * file puts there, reads as none (`null`).
 */
export function emptyValueOf(
  opts: Record<string, unknown>,
): "" | never[] | undefined {
  const type =
    typeof opts.parameterType === "string" ? opts.parameterType : "select";
  const make = EMPTY_FOR_TYPE[type];
  if (!make) return undefined;
  const want = make();
  const got = opts.emptyValue;
  const same = Array.isArray(want)
    ? Array.isArray(got) && got.length === 0
    : got === want;
  return same ? want : undefined;
}

/**
 * Optional parameters that send an empty value in place of `null` (#2683),
 * set by the NeoDash importer. Two selectors of one name must agree, else the
 * name stays `null`; a selector with optional off is not in `extractOptionalNames`.
 */
export function extractOptionalEmpties(
  layout: DashboardLayoutV2,
): Map<string, "" | never[]> {
  const optional = extractOptionalNames(layout);
  const found = new Map<string, "" | never[] | undefined>();
  for (const opts of selectorOptions(layout)) {
    const name = opts.parameterName;
    if (opts.optional !== true || typeof name !== "string") continue;
    if (!optional.has(name)) continue;
    const e = emptyValueOf(opts);
    const prev = found.get(name);
    const agree =
      !found.has(name) || JSON.stringify(prev) === JSON.stringify(e);
    found.set(name, agree ? e : undefined);
  }
  return new Map(
    [...found].filter((x): x is [string, "" | never[]] => x[1] !== undefined),
  );
}

/** One store entry to seed, in the order `setParameter` should be called. */
export interface ParamSeed {
  name: string;
  value: unknown;
  type: ParameterType;
  widgetId: string;
}

/**
 * Expand configured defaults into the store entries they imply.
 *
 * Kept separate from the effect that writes them so the mapping is unit
 * testable — a client component's body is invisible to coverage, and this is
 * where the whole of #1517 lives.
 *
 * A `number-range` expands to three entries: the `[min, max]` tuple that
 * positions the slider, plus the `{name}_min` / `{name}_max` scalars its
 * queries actually read. The editor offers a single Default value, which is
 * taken as the UPPER bound with `rangeMin` as the lower — the reading every
 * seeded showcase relies on (`LIMIT $param_x_max`). A default that is not a
 * finite number is dropped rather than seeded as NaN.
 *
 * Every other type yields a single entry under its real type, so the store's
 * own coercion runs — a `multi-select` scalar becomes a one-element array
 * instead of staying a string.
 */
export function expandParamDefaults(defaults: ParamDefault[]): ParamSeed[] {
  return defaults.flatMap((d): ParamSeed[] => {
    // A marked default keeps its type with no option loaded (#2158).
    const value = typeof d.value === "string" ? decodeItem(d.value) : d.value;
    if (d.type !== "number-range") {
      return [{ name: d.name, value, type: d.type, widgetId: d.widgetId }];
    }
    const min = d.rangeMin ?? 0;
    const max = Number(value);
    if (!Number.isFinite(max)) return [];
    return [
      {
        name: d.name,
        value: [min, max],
        type: "number-range" as const,
        widgetId: d.widgetId,
      },
      {
        name: `${d.name}_min`,
        value: min,
        type: "text" as const,
        widgetId: d.widgetId,
      },
      {
        name: `${d.name}_max`,
        value: max,
        type: "text" as const,
        widgetId: d.widgetId,
      },
    ];
  });
}
