"use client";

import { useContext, useMemo } from "react";
import { useParams } from "next/navigation";
import { QueryClientContext } from "@tanstack/react-query";
import { useDashboardStore } from "@/stores/dashboard-store";
import {
  findSavedWidget,
  savedQueryText,
  type SavedQueryRef,
} from "@/lib/query/saved-query-ref";
import type { DashboardLayout } from "@/lib/db/schema";

/**
 * The reference that stands for a widget's query (#2477), or undefined when
 * the query must travel as text: outside a dashboard page, or when the widget
 * is not saved as it runs. Saved means the stored layout holds the widget on
 * the same connection and database with the same query text; another widget's
 * unsaved edit does not matter. The stored layout is the store's copy, or,
 * with no unsaved edits, the fetched dashboard: a refetch renders the cards
 * one effect before the store takes it, and a reader may send no text (#1794).
 * With unsaved edits the cache may still hold the pre-save layout.
 * `current.query` is the text being run: the widget's query, or with `seed` the
 * seed's text.
 */
export function useSavedQueryRef(
  widgetId: string | undefined,
  current: { connectionId?: string; database?: string; query?: string },
  seed?: SavedQueryRef["seed"],
): SavedQueryRef | undefined {
  // Dashboards render under /[id] and /[id]/edit; null outside the app router.
  const dashboardId = useParams<{ id?: string }>()?.id;
  const { connectionId, database, query } = current;
  const fieldId = seed?.fieldId;
  const isSeed = !!seed;
  const holds = (layout: DashboardLayout | null | undefined) => {
    if (!widgetId || !query || !connectionId) return false;
    const w = findSavedWidget(layout, widgetId, connectionId);
    return (
      !!w &&
      (w.database || undefined) === (database || undefined) &&
      savedQueryText(w, isSeed ? { fieldId } : undefined) === query
    );
  };
  // Not `useQueryClient`, which throws where no provider is.
  const queryClient = useContext(QueryClientContext);
  const inStore = useDashboardStore((s) => holds(s.savedLayout));
  const dirty = useDashboardStore((s) => s._dirty);
  const saved =
    inStore ||
    (!dirty &&
      holds(
        queryClient?.getQueryData<{ layoutJson?: DashboardLayout }>([
          "dashboards",
          dashboardId,
        ])?.layoutJson,
      ));
  return useMemo(() => {
    if (!saved || !dashboardId || !widgetId) return undefined;
    return isSeed
      ? { dashboardId, widgetId, seed: { fieldId } }
      : { dashboardId, widgetId };
  }, [saved, dashboardId, widgetId, isSeed, fieldId]);
}
