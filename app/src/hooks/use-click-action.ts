import { useCallback } from "react";
import { useParameterStore } from "@/stores/parameter-store";
import {
  resolveClickActions,
  deriveClickableColumns,
} from "@/lib/widget/resolve-click-action";
import type { DashboardWidget, ClickAction } from "@/lib/db/schema";

/**
 * Extracts click-action handling from a widget configuration.
 *
 * Returns:
 * - `handleChartClick` — callback to pass to ChartRenderer's `onChartClick`
 * - `hasClickAction` — whether click actions are configured
 * - `clickableColumns` — for tables: which columns are interactive
 */
export function useClickAction(
  widget: DashboardWidget,
  onNavigateToPage?: (pageId: string, scrollToWidgetId?: string) => void,
) {
  const setParametersBatch = useParameterStore((s) => s.setParametersBatch);
  const setParameterLabel = useParameterStore((s) => s.setParameterLabel);

  const handleChartClick = useCallback(
    (point: Record<string, unknown>) => {
      const result = resolveClickActions(widget, point);
      if (!result) return;

      // One rule sets `setParameter`, several set `setParameters`.
      const all =
        result.setParameters ??
        (result.setParameter ? [result.setParameter] : []);
      // The last rule on a parameter wins whole, its chip label included.
      const sets = [...new Map(all.map((p) => [p.parameterName, p])).values()];
      // One click is one write: written rule by rule, a parent set after its
      // child would cascade-clear the child just set (#2780).
      setParametersBatch(
        sets.map((p) => ({
          name: p.parameterName,
          value: p.value,
          source: p.label,
          field: p.sourceField,
          sourceWidgetId: widget.id,
        })),
      );
      for (const p of sets) {
        if (p.chipLabel !== undefined)
          setParameterLabel(p.parameterName, p.chipLabel);
      }

      if (result.navigateToPageId) {
        onNavigateToPage?.(result.navigateToPageId);
      }
    },
    [widget, setParametersBatch, setParameterLabel, onNavigateToPage],
  );

  const ws = widget.settings ?? {};
  const clickAction = ws.clickAction as ClickAction | undefined;
  const hasClickAction = !!clickAction;
  const clickableColumns = deriveClickableColumns(clickAction);

  return { handleChartClick, hasClickAction, clickableColumns };
}
