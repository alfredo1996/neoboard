import { create } from "zustand";
import type { ParamSeed } from "@/lib/parameter/apply-param-defaults";
import { filterClearNames } from "@/lib/parameter/dashboard-filters";

/**
 * The 8 parameter widget types supported by the parameter selector system.
 * - text: free-text input, no DB query
 * - select: single-select dropdown from DB query (label + value columns)
 * - multi-select: multi-select dropdown from DB query
 * - date: single date picker, sets ISO string parameter
 * - date-range: sets `{name}_from` and `{name}_to`
 * - date-relative: preset buttons (Today, Last 7 days, etc.)
 * - number-range: dual-handle slider, sets `{name}_min` and `{name}_max`
 * - cascading-select: re-fetches options when parent parameter changes
 */
export type ParameterType =
  | "text"
  | "select"
  | "multi-select"
  | "date"
  | "date-range"
  | "date-relative"
  | "number-range"
  | "cascading-select";

/**
 * Source of the parameter value — kept extensible for enterprise features
 * like cross-dashboard and URL-sourced parameters.
 */
export type ParameterSource =
  | "click-action"
  | "selector-widget"
  | "url"
  | "cross-dashboard"
  // Seeded from a parameter widget's configured Default value on load (#1421).
  // Distinct from "selector-widget": the user never picked this.
  | "default";

export interface ParameterEntry {
  value: unknown;
  source: string; // widget title that set it
  field: string; // which data field was clicked / parameter name for selectors
  /** Discriminates the 8 widget types; defaults to 'text' for click-action entries */
  type: ParameterType;
  /** Machine-readable source classification */
  sourceType: ParameterSource;
  /** The widget ID that set this parameter — enables scroll-to-source on tag click. */
  sourceWidgetId?: string;
  /**
   * What the selector showed for this value ("All continents" for "%"); several
   * selections joined with ", ". Written with the value, so it is dropped by
   * any later write that names none. Display only: never used in a query (#2334).
   */
  label?: string;
}

interface ParameterState {
  parameters: Record<string, ParameterEntry>;
  setParameter: (
    name: string,
    value: unknown,
    source: string,
    field: string,
    type?: ParameterType,
    sourceType?: ParameterSource,
    sourceWidgetId?: string,
  ) => void;
  /** Patches the label of a parameter that is set; a later `setParameter` drops it. */
  setParameterLabel: (name: string, label: string) => void;
  /** Atomically set multiple parameters in a single state update (no intermediate renders). */
  setParametersBatch: (
    entries: Array<{
      name: string;
      value: unknown;
      source: string;
      field: string;
      type?: ParameterType;
      sourceType?: ParameterSource;
      sourceWidgetId?: string;
    }>,
  ) => void;
  clearParameter: (name: string) => void;
  /** Resets to "as designed": drops everything set, then re-seeds the defaults (#1851). */
  clearAll: () => void;
  /** Clears one filter and its range companions; a configured default comes back (#1851). */
  resetFilter: (id: string) => void;
  /** The dashboard's configured defaults, the one source `clearAll` and the load seed share. */
  defaultSeeds: ParamSeed[];
  setDefaultSeeds: (seeds: ParamSeed[]) => void;
  /**
   * Parameters whose selector says "Empty means no filter" (#2628), with their
   * range companions, each with the word it reads while empty ("All", "Any
   * time"). Unset, they are ready and bind `null`, not wait.
   */
  optionalNames: ReadonlyMap<string, string>;
  setOptionalNames: (names: ReadonlyMap<string, string>) => void;
  /**
   * Of those, the ones that send an empty value, `""` or `[]`, instead of
   * `null` (#2683): what an imported NeoDash selector's queries test for.
   */
  optionalEmpties: ReadonlyMap<string, "" | never[]>;
  setOptionalEmpties: (empties: ReadonlyMap<string, "" | never[]>) => void;
  /** Seeds every default whose parameter is not already set. */
  seedDefaults: () => void;
  /** Save current parameters to localStorage for the given dashboard. */
  saveToDashboard: (dashboardId: string) => void;
  /** Restore parameters from localStorage for the given dashboard. Clears current state first. */
  restoreFromDashboard: (dashboardId: string) => void;
}

const STORAGE_PREFIX = "nb-params:";

/**
 * Coerce a value to the expected type. Returns the coerced value,
 * or undefined if the value can't be coerced (caller should reject).
 */
function coerceValue(
  value: unknown,
  type: ParameterType,
): { ok: true; value: unknown } | { ok: false; reason: string } {
  switch (type) {
    case "number-range": {
      // Number-range is a tuple by definition; accepting a scalar would let
      // a malformed payload slip past coercion and silently fall back to
      // defaults downstream. Companion `{name}_min` / `{name}_max` params
      // are still set as scalars by ParamNumberRange, but those are typed
      // independently (text/number) — not under the `number-range` branch.
      if (Array.isArray(value)) {
        if (value.length !== 2)
          return { ok: false, reason: "number-range must be [min, max]" };
        const min = Number(value[0]);
        const max = Number(value[1]);
        if (!Number.isFinite(min) || !Number.isFinite(max))
          return { ok: false, reason: "number-range values must be numeric" };
        return { ok: true, value: [min, max] };
      }
      return {
        ok: false,
        reason: `Invalid number-range value: expected [min, max] tuple, got ${typeof value}`,
      };
    }
    case "date":
    case "date-relative": {
      if (typeof value === "string") return { ok: true, value };
      if (value instanceof Date)
        return { ok: true, value: value.toISOString() };
      if (typeof value === "number")
        return { ok: true, value: new Date(value).toISOString() };
      return {
        ok: false,
        reason: `Invalid ${type} value: expected string or Date`,
      };
    }
    case "date-range": {
      if (typeof value === "string") return { ok: true, value };
      // Validate object shape: must have from and to as strings
      if (
        typeof value === "object" &&
        value !== null &&
        "from" in value &&
        "to" in value
      ) {
        const obj = value as { from: unknown; to: unknown };
        if (typeof obj.from === "string" && typeof obj.to === "string")
          return { ok: true, value };
        return { ok: false, reason: "date-range from/to must be strings" };
      }
      return {
        ok: false,
        reason: "Invalid date-range value: expected {from, to} or string",
      };
    }
    case "multi-select": {
      if (Array.isArray(value)) return { ok: true, value };
      // Accept scalar as single-element array
      if (
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
      )
        return { ok: true, value: [value] };
      return { ok: false, reason: "multi-select value must be an array" };
    }
    default:
      // text, select, cascading-select — accept as-is
      return { ok: true, value };
  }
}

/** `parameters` plus every seed whose name is in `names` (all when omitted) and not already set. */
function withSeeds(
  parameters: Record<string, ParameterEntry>,
  seeds: ParamSeed[],
  names?: ReadonlySet<string>,
): Record<string, ParameterEntry> {
  const next = { ...parameters };
  for (const seed of seeds) {
    if (next[seed.name] !== undefined || (names && !names.has(seed.name)))
      continue;
    const result = coerceValue(seed.value, seed.type);
    if (!result.ok) continue;
    next[seed.name] = {
      value: result.value,
      source: "Default value",
      field: seed.name,
      type: seed.type,
      sourceType: "default",
      sourceWidgetId: seed.widgetId,
    };
  }
  return next;
}

export const useParameterStore = create<ParameterState>((set, get) => ({
  parameters: {},

  setParameter: (
    name,
    value,
    source,
    field,
    type = "text",
    sourceType = "click-action",
    sourceWidgetId?,
  ) => {
    const result = coerceValue(value, type);
    if (!result.ok) {
      console.warn(
        `[parameter-store] Type mismatch for "${name}" (${type}):`,
        result.reason,
      );
      return;
    }
    set((state) => ({
      parameters: {
        ...state.parameters,
        [name]: {
          value: result.value,
          source,
          field,
          type,
          sourceType,
          sourceWidgetId,
        },
      },
    }));
  },

  setParameterLabel: (name, label) =>
    set((state) => {
      const entry = state.parameters[name];
      if (!entry || entry.label === label) return state;
      return {
        parameters: { ...state.parameters, [name]: { ...entry, label } },
      };
    }),

  setParametersBatch: (entries) => {
    set((state) => {
      const next = { ...state.parameters };
      for (const entry of entries) {
        const result = coerceValue(entry.value, entry.type ?? "text");
        if (!result.ok) {
          console.warn(
            `[parameter-store] Type mismatch for "${entry.name}" (${entry.type}):`,
            result.reason,
          );
          continue;
        }
        next[entry.name] = {
          value: result.value,
          source: entry.source,
          field: entry.field,
          type: entry.type ?? "text",
          sourceType: entry.sourceType ?? "click-action",
          sourceWidgetId: entry.sourceWidgetId,
        };
      }
      return { parameters: next };
    });
  },

  clearParameter: (name) =>
    set((state) => {
      const next = { ...state.parameters };
      delete next[name];
      return { parameters: next };
    }),

  optionalNames: new Map<string, string>(),
  setOptionalNames: (names) => set({ optionalNames: names }),
  optionalEmpties: new Map<string, "" | never[]>(),
  setOptionalEmpties: (empties) => set({ optionalEmpties: empties }),

  defaultSeeds: [],
  setDefaultSeeds: (seeds) =>
    set((state) => {
      // A saved edit can change a default while the dashboard is open: entries
      // still tagged "default" follow the new seeds; what someone set stays.
      const stale = new Set<string>();
      const kept: Record<string, ParameterEntry> = {};
      for (const [k, e] of Object.entries(state.parameters)) {
        if (e.sourceType === "default") stale.add(k);
        else kept[k] = e;
      }
      return {
        defaultSeeds: seeds,
        parameters: withSeeds(kept, seeds, stale),
      };
    }),

  seedDefaults: () =>
    set((state) => ({
      parameters: withSeeds(state.parameters, state.defaultSeeds),
    })),

  clearAll: () =>
    set((state) => ({ parameters: withSeeds({}, state.defaultSeeds) })),

  resetFilter: (id) =>
    set((state) => {
      const names = new Set(filterClearNames(id));
      const kept = Object.fromEntries(
        Object.entries(state.parameters).filter(([k]) => !names.has(k)),
      );
      return { parameters: withSeeds(kept, state.defaultSeeds, names) };
    }),

  saveToDashboard: (dashboardId) => {
    const { parameters } = get();
    const key = `${STORAGE_PREFIX}${dashboardId}`;
    try {
      if (Object.keys(parameters).length > 0) {
        localStorage.setItem(key, JSON.stringify(parameters));
      } else {
        localStorage.removeItem(key);
      }
    } catch {
      // localStorage may throw on quota exceeded (e.g. Safari Private Mode).
      // Silently degrade — parameters will not persist across navigation.
      console.warn(
        "[parameter-store] Failed to save parameters to localStorage",
      );
    }
  },

  restoreFromDashboard: (dashboardId) => {
    // The optional names are the previous dashboard's until the workspace
    // installs this one's (#2628): never let them gate this dashboard's queries.
    set({ optionalNames: new Map(), optionalEmpties: new Map() });
    try {
      const stored = localStorage.getItem(`${STORAGE_PREFIX}${dashboardId}`);
      if (!stored) {
        set({ parameters: {} });
        return;
      }
      const parsed: unknown = JSON.parse(stored);
      // Reject anything that isn't a plain object — tampered localStorage
      // values could otherwise inject arbitrary shapes into the store and
      // reach query/url substitution.
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        set({ parameters: {} });
        return;
      }
      const safe: Record<string, ParameterEntry> = {};
      for (const [name, raw] of Object.entries(
        parsed as Record<string, unknown>,
      )) {
        if (!raw || typeof raw !== "object") continue;
        const entry = raw as Partial<ParameterEntry>;
        // Untouched defaults are re-seeded from the current layout instead.
        if (entry.sourceType === "default") continue;
        if (
          typeof entry.source !== "string" ||
          typeof entry.field !== "string" ||
          typeof entry.type !== "string"
        ) {
          continue;
        }
        const result = coerceValue(entry.value, entry.type as ParameterType);
        if (!result.ok) continue;
        safe[name] = {
          value: result.value,
          source: entry.source,
          field: entry.field,
          type: entry.type as ParameterType,
          sourceType:
            (entry.sourceType as ParameterSource | undefined) ?? "click-action",
          sourceWidgetId: entry.sourceWidgetId,
        };
      }
      set({ parameters: safe });
    } catch {
      set({ parameters: {} });
    }
  },
}));

/**
 * Returns just name→value for query substitution.
 * Uses a cached reference that only changes when parameter values
 * actually change, avoiding unnecessary downstream re-renders.
 *
 * The cache is held in a closure (not module scope) so tests can reset
 * via `resetDeriveValuesCache()` and the cache survives HMR reloads of
 * other modules.
 */
function createDeriveValues() {
  let cachedValues: Record<string, unknown> = {};
  let cachedParametersRef: Record<string, ParameterEntry> | null = null;
  return {
    derive(
      parameters: Record<string, ParameterEntry>,
    ): Record<string, unknown> {
      if (parameters === cachedParametersRef) return cachedValues;
      const next: Record<string, unknown> = {};
      for (const [k, e] of Object.entries(parameters)) {
        next[k] = e.value;
      }
      if (cachedParametersRef !== null && shallowEqual(cachedValues, next)) {
        cachedParametersRef = parameters;
        return cachedValues;
      }
      cachedParametersRef = parameters;
      cachedValues = next;
      return next;
    },
    reset() {
      cachedValues = {};
      cachedParametersRef = null;
    },
  };
}

const deriveValuesInstance = createDeriveValues();

/** Visible for testing. */
export function deriveValues(
  parameters: Record<string, ParameterEntry>,
): Record<string, unknown> {
  return deriveValuesInstance.derive(parameters);
}

/** Test-only: clear the derive-values memo cache between cases. */
export function resetDeriveValuesCache(): void {
  deriveValuesInstance.reset();
}

/**
 * Structural equality for the small `name → value` records that
 * `deriveValues` produces. Falls back to element-wise compare for tuple
 * values (number-range = `[min, max]`, multi-select = `string[]`) so the
 * memo doesn't bust on every render just because a new array reference
 * was produced upstream.
 */
function valueEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }
  return false;
}

/** Visible for testing. */
export function shallowEqual(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!valueEqual(a[key], b[key])) return false;
  }
  return true;
}

export function useParameterValues(): Record<string, unknown> {
  return useParameterStore((s) => deriveValues(s.parameters));
}
