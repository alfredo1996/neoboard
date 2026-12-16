import type { DashboardLayoutV2 } from "@/lib/db/schema";
import type { Selector } from "./build-state";

const NAME = /^[A-Za-z0-9_]+$/;

/** A cascading select sends one value, as a select does. */
const selectorKind = (type: unknown) => {
  if (typeof type !== "string") return "select";
  return type === "cascading-select" ? "select" : type;
};

/**
 * The dashboard's selector widgets, as a filter may name them (#2664). A name
 * the builder cannot write as `$param_<name>` is left out, and a selector the
 * dashboard holds twice appears once.
 */
export function collectSelectors(layout: DashboardLayoutV2 | undefined) {
  const seen = new Map<string, Selector>();
  for (const page of layout?.pages ?? []) {
    for (const w of page.widgets) {
      if (w.chartType !== "parameter-select") continue;
      const opts = (w.settings?.chartOptions ?? {}) as Record<string, unknown>;
      const { parameterName, parameterType } = opts;
      if (typeof parameterName !== "string" || !NAME.test(parameterName)) {
        continue;
      }
      if (seen.has(parameterName)) continue;
      const title = w.settings?.title;
      seen.set(parameterName, {
        name: parameterName,
        title: typeof title === "string" && title ? title : parameterName,
        kind: selectorKind(parameterType),
      });
    }
  }
  return [...seen.values()];
}
