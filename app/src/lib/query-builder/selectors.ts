import type { DashboardLayoutV2, DashboardWidget } from "@/lib/db/schema";
import type { Selector } from "./build-state";

const NAME = /^\w+$/;

/** A cascading select sends one value, as a select does. */
const selectorKind = (type: unknown) => {
  if (typeof type !== "string") return "select";
  return type === "cascading-select" ? "select" : type;
};

/** One selector widget as a filter may name it, or none when it cannot be. */
function selectorOf(w: DashboardWidget): Selector | undefined {
  if (w.chartType !== "parameter-select") return undefined;
  const opts = (w.settings?.chartOptions ?? {}) as Record<string, unknown>;
  const { parameterName, parameterType } = opts;
  if (typeof parameterName !== "string" || !NAME.test(parameterName)) {
    return undefined;
  }
  const title = w.settings?.title;
  return {
    name: parameterName,
    title: typeof title === "string" && title ? title : parameterName,
    kind: selectorKind(parameterType),
  };
}

/**
 * The dashboard's selector widgets, as a filter may name them (#2664). A name
 * the builder cannot write as `$param_<name>` is left out, and a selector the
 * dashboard holds twice appears once.
 */
export function collectSelectors(layout: DashboardLayoutV2 | undefined) {
  const seen = new Map<string, Selector>();
  for (const page of layout?.pages ?? []) {
    for (const w of page.widgets) {
      const s = selectorOf(w);
      if (s && !seen.has(s.name)) seen.set(s.name, s);
    }
  }
  return [...seen.values()];
}
