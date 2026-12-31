import type { DashboardLayoutV2, DashboardWidget } from "@/lib/db/schema";
import type { Selector } from "./build-state";

const NAME = /^\w+$/;

/**
 * A cascading select sends one value, as a select does. A date selector by
 * month or by year sends no day, so it is a kind of its own.
 */
const selectorKind = (type: unknown, granularity: unknown) => {
  if (typeof type !== "string") return "select";
  if (type === "date" && (granularity === "month" || granularity === "year")) {
    return `date-${granularity}`;
  }
  return type === "cascading-select" ? "select" : type;
};

/** One selector widget as a filter may name it, or none when it cannot be. */
function selectorOf(w: DashboardWidget): Selector | undefined {
  if (w.chartType !== "parameter-select") return undefined;
  const opts = (w.settings?.chartOptions ?? {}) as Record<string, unknown>;
  const { parameterName, parameterType, granularity } = opts;
  if (typeof parameterName !== "string" || !NAME.test(parameterName)) {
    return undefined;
  }
  const title = w.settings?.title;
  return {
    name: parameterName,
    title: typeof title === "string" && title ? title : parameterName,
    kind: selectorKind(parameterType, granularity),
  };
}

/**
 * The dashboard's selector widgets, as a filter may name them (#2664). A name
 * the builder cannot write as `$param_<name>` is left out, and a selector the
 * dashboard holds twice appears once. Without a layout (the Widget Library)
 * they are unknown, not none.
 */
export function collectSelectors(layout: DashboardLayoutV2 | undefined) {
  if (!layout) return undefined;
  const seen = new Map<string, Selector>();
  for (const page of layout.pages) {
    for (const w of page.widgets) {
      const s = selectorOf(w);
      if (s && !seen.has(s.name)) seen.set(s.name, s);
    }
  }
  return [...seen.values()];
}

/** A range filter sets two parameters, not one under its own name. */
const PARAMETERS: Record<string, readonly string[]> = {
  "date-range": ["_from", "_to"],
  "date-relative": ["_from", "_to"],
  "number-range": ["_min", "_max"],
};

/** The filters as the chat names them to the AI (#2845): `$param_<name>`. */
export function filterNames(selectors: readonly Selector[] | undefined) {
  return (selectors ?? []).flatMap((s) =>
    (PARAMETERS[s.kind] ?? [""]).map((suffix) => s.name + suffix),
  );
}
