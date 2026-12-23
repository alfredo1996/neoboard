"use client";

import { useEffect, useRef } from "react";
import { useParameterStore } from "@/stores/parameter-store";
import { extractCascades } from "@/lib/parameter/apply-param-defaults";
import type { DashboardLayoutV2 } from "@/lib/db/schema";
import { scalarParentValue } from "./use-seed-query-options";

/**
 * Clears a child parameter when its parent's value changes, for every cascade
 * in the layout: a selector on a page never opened is not mounted, and its
 * value is cleared all the same (#2780). A cleared child is a change too, so
 * grandchildren follow.
 *
 * `ready` once the dashboard's URL and defaults are in the store: what a
 * dashboard opens with is not a change. Call it after the effects that load them.
 */
export function useCascadingClear(layout: DashboardLayoutV2, ready: boolean) {
  const layoutRef = useRef(layout);
  useEffect(() => {
    layoutRef.current = layout;
  }, [layout]);

  useEffect(() => {
    if (!ready) return;
    return useParameterStore.subscribe((state, prev) => {
      if (state.parameters === prev.parameters) return;
      for (const [child, parent] of extractCascades(layoutRef.current)) {
        const before = scalarParentValue(prev.parameters[parent]?.value);
        const after = scalarParentValue(state.parameters[parent]?.value);
        if (before === after) continue;
        const { parameters, clearParameter } = useParameterStore.getState();
        if (!parameters[child]) continue;
        // One click wrote the child along with its parent: the pair is the click's.
        if (
          state.parameters[child] !== prev.parameters[child] &&
          state.parameters[child]?.sourceType === "click-action"
        )
          continue;
        // Both still on their defaults: the parent only moved because a reset
        // wrote them together, and the child's default is the right pair (#1851).
        if (
          parameters[child].sourceType === "default" &&
          parameters[parent]?.sourceType === "default"
        )
          continue;
        clearParameter(child);
      }
    });
  }, [ready]);
}
