"use client";

import { useEffect, useMemo } from "react";
import { AlertCircle } from "lucide-react";
import { Spinner } from "@neoboard/components";
import { CardContainer } from "@/components/card-container";
import { useQueryExecution } from "@/hooks/use-query-execution";
import {
  allReferencedParamsReady,
  extractReferencedParams,
  useResolvedParameterValues,
} from "@/hooks/use-widget-query";
import { PREVIEW_ROW_LIMIT } from "../use-auto-preview";

export interface BuildPreviewProps {
  readonly connectionId: string;
  readonly chartType: string;
  readonly chartOptions: Record<string, unknown>;
  /** The built text; null while the picks make none yet. */
  readonly query: string | null;
  /** A filter holds a typed text: no row may mean it was not typed whole. */
  readonly textFilter: boolean;
}

/**
 * The real chart, run on the built query (#2664). Like the editor's preview it
 * waits while a selector the query uses has no value, and shows 25 rows.
 */
export function BuildPreview({
  connectionId,
  chartType,
  chartOptions,
  query,
  textFilter,
}: BuildPreviewProps) {
  const values = useResolvedParameterValues();
  const exec = useQueryExecution();
  const ready = query !== null && allReferencedParamsReady(query, values);
  const { mutate } = exec;

  useEffect(() => {
    if (!query || !ready) return;
    const referenced = extractReferencedParams(query, values);
    mutate({
      connectionId,
      query,
      params: Object.keys(referenced).length ? referenced : undefined,
      rowLimit: PREVIEW_ROW_LIMIT,
    });
    // `mutate` is stable; the run follows the text and the selectors' values.
  }, [connectionId, query, ready, values, mutate]);

  // The result on screen: a mutation keeps its last one after the query goes.
  const shown = ready ? exec.data : undefined;
  const empty = Array.isArray(shown?.data) && shown.data.length === 0;

  const widget = useMemo(
    () => ({
      id: "build-preview",
      chartType,
      connectionId,
      query: query ?? "",
      settings: { chartOptions },
    }),
    [chartType, connectionId, query, chartOptions],
  );

  let body;
  if (query === null) {
    body = <Note>Pick what the chart is about to see it here.</Note>;
  } else if (!ready) {
    body = <Note testId="build-waiting-params">Waiting for parameters…</Note>;
  } else if (exec.isError && !exec.data) {
    body = (
      <Note>
        <AlertCircle
          className="mr-2 inline h-4 w-4 text-destructive"
          aria-hidden
        />
        {exec.error?.message ?? "The query failed."}
      </Note>
    );
  } else if (shown) {
    body = (
      <CardContainer
        widget={widget}
        inertClicks
        previewData={shown.data}
        previewResultId={shown.resultId}
        previewConnectorType={shown.connectorType}
      />
    );
  } else {
    body = (
      <div className="flex h-full items-center justify-center">
        <Spinner size="sm" />
      </div>
    );
  }

  return (
    <div
      className="flex min-h-[240px] flex-1 flex-col rounded-lg border bg-card"
      data-testid="build-preview"
    >
      {/* A widget card's own content padding: a table pulls itself 8px out. */}
      <div className="min-h-0 flex-1 px-4 pb-4 pt-3">{body}</div>
      {textFilter && empty && (
        <p className="px-4 pb-2 text-sm text-muted-foreground">
          Text filters match the whole value, capitals included.
        </p>
      )}
      <p className="border-t px-3 py-1 text-[11px] text-muted-foreground">
        Preview shows up to {PREVIEW_ROW_LIMIT} rows
        {Number.isFinite(shown?.serverDurationMs) &&
          ` · ${Math.round(shown?.serverDurationMs ?? 0)} ms`}
      </p>
    </div>
  );
}

function Note({
  children,
  testId,
}: Readonly<{ children: React.ReactNode; testId?: string }>) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <p className="text-sm text-muted-foreground" data-testid={testId}>
        {children}
      </p>
    </div>
  );
}
