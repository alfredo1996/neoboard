import { create } from "zustand";
import type { ExplorationSnapshot, GraphLayout } from "@neoboard/components";

interface GraphWidgetState {
  /** What the graph holds, so another copy of it opens the same (#2788). */
  exploration?: ExplorationSnapshot;
  /** The layout picked in the graph's own toolbar. */
  layout?: GraphLayout;
  /** The widget's saved layout at the time of that pick: a newer setting wins. */
  layoutSetting?: GraphLayout;
  /** Where NVL last settled each node, so an expanded copy opens from it (#1509). */
  positions?: Record<string, { x: number; y: number }>;
  captionMap?: Record<string, string>;
  /**
   * Server-generated resultId from the last query execution: a hash of what
   * was asked (connection, database, query, params, row limit), not of the
   * rows returned (computeResultId). Used to detect when the widget runs a
   * different query, so stale exploration state is discarded instead of being
   * shown on top of the new query's data.
   */
  resultId?: string;
}

interface GraphWidgetStore {
  states: Record<string, GraphWidgetState>;
  setState: (widgetId: string, s: Partial<GraphWidgetState>) => void;
}

export const useGraphWidgetStore = create<GraphWidgetStore>((set) => ({
  states: {},
  setState: (widgetId, s) =>
    set((prev) => ({
      states: {
        ...prev.states,
        [widgetId]: {
          ...prev.states[widgetId],
          ...s,
        },
      },
    })),
}));
