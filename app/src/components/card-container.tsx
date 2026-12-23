"use client";

import { useWidgetRunStore } from "@/stores/widget-run-store";
import { useWidgetQuery } from "@/hooks/use-widget-query";
import { useSavedQueryRef } from "@/hooks/use-saved-query-ref";
import { useClickAction } from "@/hooks/use-click-action";
import {
  substituteMarkdownParams,
  useCardParams,
} from "@/hooks/use-card-params";
import { resolveWidgetCacheOptions } from "@/lib/query/resolve-cache-options";
import {
  connectorMismatch,
  getChartConfig,
  supportsColumnMapping as chartSupportsColumnMapping,
} from "@/lib/plugin/chart-helpers";
import type {
  ColumnMapping,
  ConnectorCapabilities,
} from "@/lib/plugin/chart-helpers";
import type { DashboardWidget, StylingConfig } from "@/lib/db/schema";
import type { ParameterSourceMap } from "@/lib/parameter/collect-parameter-names";
import type { ColorScaleConfig } from "@neoboard/components";
import { waitingText as waitingTextFor } from "@/lib/widget/waiting-text";
import { filterNameOf, paramLabel } from "@/lib/parameter/param-label";
import { ParameterSourceMapContext } from "@/components/parameters/parameter-source-map-context";
import {
  useParameterStore,
  useParameterValues,
} from "@/stores/parameter-store";
import { interpolateTitle } from "@/lib/widget/interpolate-title";
import { scrollAndHighlight } from "@/lib/widget/scroll-to-widget";
import {
  extractColumnNames,
  resolveStylingConfig,
} from "@/lib/widget/card-utils";
import { CardRefreshContext } from "./card-refresh-context";
import React, {
  useContext,
  useMemo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { AlertCircle, CircleStop, Clock, Play, Square } from "lucide-react";
import {
  QueueFullError,
  ClientQueueTimeoutError,
  QueryTimeoutError,
  ConnectorUnavailableError,
} from "@/lib/api/api-client";
import { hintForConnectionErrorCode } from "@/lib/connector/connection-error-classifier";
import { useConnectionStatusStore } from "@/stores/connection-status-store";
import {
  Skeleton,
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Popover,
  PopoverTrigger,
  PopoverContent,
  EmptyState,
  ColumnMappingOverlay,
  ParamLabelScope,
  substituteParamsInUrl,
} from "@neoboard/components";
import { ChartRenderer } from "./chart-renderer";
import { WidgetErrorState } from "./widget-error-state";
import { highlightedNames } from "@/lib/widget/highlighted-names";

/** Chart types that support column mapping overlays. */
function supportsColumnMapping(type: string): boolean {
  return chartSupportsColumnMapping(type);
}

interface CardContainerProps {
  widget: DashboardWidget;
  /** When provided, renders the chart from this data without executing a query. */
  previewData?: unknown;
  /** resultId from the query execution — passed through to chart components
   *  that need to detect when the widget runs a different query (e.g. graph
   *  widget); it hashes what was asked, not the rows returned. */
  previewResultId?: string;
  /** The connector that ran the preview query (#2061). */
  previewConnectorType?: string;
  /**
   * When true, the column mapping overlay is rendered for supported chart types.
   * The overlay allows in-place axis reassignment without re-running the query.
   */
  isEditMode?: boolean;
  /**
   * Called when the user changes the column mapping via the overlay.
   * The caller is responsible for persisting the updated settings.
   */
  onWidgetSettingsChange?: (settings: Record<string, unknown>) => void;
  /** TanStack Query refetchInterval — periodically re-executes the widget query. */
  refetchInterval?: number | false;
  /** Called when a click action navigates to a different page. Optionally scrolls to a widget. */
  onNavigateToPage?: (pageId: string, scrollToWidgetId?: string) => void;
  /** When true, graph widgets trigger a fit-to-viewport after mount. */
  autoFit?: boolean;
  /** Optional suffix appended to the widget ID used for graph store keys.
   *  Prevents store conflicts when two CardContainers render the same widget
   *  (e.g. normal view + fullscreen dialog). */
  widgetIdSuffix?: string;
  /** Maps parameter names to the widgets that set them (for clickable badges). */
  parameterSourceMap?: ParameterSourceMap;
  /** The page this card sits on, so a waiting text says "above" only for a source here (#2232). */
  currentPageId?: string;
  /** What the widget's connection can do (#2137). Unset: nothing ruled out. */
  connector?: ConnectorCapabilities;
  /**
   * The editor's preview shows which cells and marks run an action, but a click
   * in it must set no parameter and open no page (#2406).
   */
  inertClicks?: boolean;
}

const noopClick = () => {};

// extractColumnNames imported from @/lib/widget/card-utils

/**
 * Renders a parameter badge in the "Waiting for parameters" section.
 * When source widgets exist, shows a clickable badge with a popover listing
 * which widgets set that parameter and enabling navigation to them.
 */
function MissingParamBadge({
  name,
  parameterSourceMap,
  onNavigateToPage,
}: Readonly<{
  name: string;
  parameterSourceMap?: ParameterSourceMap;
  onNavigateToPage?: (pageId: string, scrollToWidgetId?: string) => void;
}>) {
  const sources = parameterSourceMap?.[name];
  const label = paramLabel(name, parameterSourceMap);

  if (!sources || sources.length === 0) {
    return (
      <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
        {label}
      </span>
    );
  }

  function handleNavigateToWidget(pageId: string, widgetId: string) {
    // Try same-page scroll first
    if (scrollAndHighlight(widgetId)) return;
    // Cross-page navigation
    onNavigateToPage?.(pageId, widgetId);
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground hover:bg-accent cursor-pointer transition-colors"
        >
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-3" align="center">
        <p className="text-xs font-medium text-muted-foreground mb-2">
          Set by {sources.length} widget{sources.length !== 1 ? "s" : ""}
        </p>
        <ul className="space-y-1">
          {sources.map((source) => (
            <li key={`${source.pageId}-${source.widgetId}`}>
              <button
                type="button"
                className="w-full text-left rounded px-2 py-1.5 text-sm hover:bg-accent transition-colors"
                onClick={() =>
                  handleNavigateToWidget(source.pageId, source.widgetId)
                }
              >
                <span className="font-medium">{source.widgetTitle}</span>
                <span className="text-muted-foreground text-xs ml-1">
                  ({source.pageTitle})
                </span>
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The connector cannot be reached (#1678). Rendered both when this widget's
 * own query came back CONNECTOR_UNAVAILABLE and when a sibling on the same
 * connection did while this one is still gated on a parameter — so the
 * whole dashboard names the connector at once instead of one card saying
 * "unavailable" and the rest "waiting".
 */
function ConnectorUnavailable({
  hint,
  detail,
  onRetry,
}: Readonly<{
  hint: string;
  /** The driver's own words — shown to editors, who can fix the connection. */
  detail?: string;
  onRetry?: () => void;
}>) {
  return (
    <WidgetErrorState
      heading="Connector unavailable"
      hint={hint}
      detail={detail}
      onRetry={onRetry}
    />
  );
}

/** A failure that is not the query's fault: the message and a Retry. */
function RetryNotice({
  title,
  onRetry,
  children,
}: Readonly<{
  title: string;
  onRetry: () => void;
  children: React.ReactNode;
}>) {
  return (
    <div className="p-4">
      <Alert>
        <Clock className="h-4 w-4" />
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription className="space-y-2">
          <p>{children}</p>
          <Button variant="secondary" size="sm" onClick={onRetry}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  );
}

/** What a card says once the retries of a 503 are spent. */
function backpressureCopy(error: QueueFullError | ClientQueueTimeoutError) {
  if (error instanceof QueueFullError) {
    return {
      title: "Server busy",
      sentence: "The server is handling too many queries right now.",
    };
  }
  // The queue's own timeout, or a transient failure of the connector (#2781).
  return error.queued
    ? {
        title: "Server timed out",
        sentence: "This query waited too long in the queue.",
      }
    : {
        title: "Query did not complete",
        sentence: "The database did not finish this query. Try again.",
      };
}

/**
 * ponytail: one global threshold (#2446); a per-connection value only if
 * customers ask. The owner chose an automatic Stop over a per-widget setting.
 */
const STOP_AFTER_MS = 5000;

/** The loading card; past STOP_AFTER_MS it offers Stop beside the loading text. */
function LoadingCard({
  title,
  onStop,
}: Readonly<{ title: string; onStop: () => void }>) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), STOP_AFTER_MS);
    return () => clearTimeout(t);
  }, []);
  return (
    <div data-loading="true" className="space-y-3 p-4">
      <div aria-busy="true" className="space-y-3">
        <Skeleton className="h-3 w-2/5" />
        <Skeleton className="h-28 w-full" />
      </div>
      <div className="flex items-center justify-between gap-3">
        <output className="block text-xs text-muted-foreground">
          Loading {title || "this widget"}…
        </output>
        {slow && (
          <Button
            variant="secondary"
            size="sm"
            className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
            onClick={onStop}
          >
            <Square className="h-3 w-3 fill-current" aria-hidden />
            Stop
          </Button>
        )}
      </div>
    </div>
  );
}

/** What a stopped card shows (#2446), laid out like ConnectorUnavailable. */
function StoppedCard({ onRunAgain }: Readonly<{ onRunAgain: () => void }>) {
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-1.5 overflow-hidden p-3 text-center">
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <CircleStop
          className="h-4 w-4 shrink-0 text-muted-foreground"
          data-testid="stopped-icon"
          aria-hidden
        />
        Stopped
      </p>
      <p className="max-w-sm text-xs text-muted-foreground">
        The query was stopped before it finished.
      </p>
      <Button
        variant="secondary"
        size="sm"
        className="mt-1 h-7 shrink-0 px-2.5 text-xs"
        onClick={onRunAgain}
        autoFocus // Stop unmounts the focused button; keep keyboard users here
      >
        Run again
      </Button>
    </div>
  );
}

/**
 * CardContainer: Fetches query results and renders the appropriate chart.
 * Uses React Query caching so queries are deduplicated across view->edit navigation.
 *
 * When `isEditMode` is true and the chart type is bar/line/pie, a lightweight
 * column mapping overlay is rendered at the bottom of the card, letting users
 * reassign axis columns without re-running the query.
 */
export function CardContainer({
  widget,
  previewData,
  previewResultId,
  previewConnectorType,
  isEditMode = false,
  onWidgetSettingsChange,
  refetchInterval,
  onNavigateToPage,
  autoFit,
  widgetIdSuffix,
  parameterSourceMap,
  currentPageId,
  connector,
  inertClicks = false,
}: Readonly<CardContainerProps>) {
  const onRefreshingChange = useContext(CardRefreshContext);
  const effectiveWidgetId = widgetIdSuffix
    ? `${widget.id}--${widgetIdSuffix}`
    : widget.id;
  const chartConfig = getChartConfig(widget.chartType);
  const {
    handleChartClick: liveChartClick,
    hasClickAction,
    clickableColumns,
  } = useClickAction(widget, onNavigateToPage);
  const handleChartClick = inertClicks ? noopClick : liveChartClick;
  const ws = widget.settings ?? {};

  // Parameter-select, form, markdown, and iframe widgets are self-contained (no auto-query).
  const isParameterWidget = widget.chartType === "parameter-select";
  const isFormWidget = widget.chartType === "form";
  const isContentOnly =
    widget.chartType === "markdown" || widget.chartType === "iframe";
  const mismatch = connectorMismatch(widget.chartType, connector);

  const chartOptions = useMemo(
    () => (ws.chartOptions ?? {}) as Record<string, unknown>,
    [ws.chartOptions],
  );

  const { staleTime, gcTime } = useMemo(
    () => resolveWidgetCacheOptions(widget.settings),
    [widget.settings],
  );

  // ── Manual Run mode ──────────────────────────────────────────────────────
  // When `manualRun` is enabled in chart options, the query starts disabled.
  // The user must click "Run Query" once. After that first run, parameter
  // changes automatically re-execute the query (different queryKey = fresh
  // fetch in TanStack Query), so no overlay re-appears.
  const isManualRun = chartOptions.manualRun === true;
  const hasEverRun = useWidgetRunStore((s) => s.ran[widget.id] === true);
  const markRan = useWidgetRunStore((s) => s.markRan);

  // Only fire the query when there's no previewData — useWidgetQuery handles
  // caching so navigating view->edit won't re-run the same query.
  // Parameter-select and form widgets skip query execution entirely.
  // A widget saved as it runs asks for its query by reference (#2477).
  const savedRef = useSavedQueryRef(widget.id, widget);
  const queryInput =
    previewData !== undefined ||
    mismatch !== null ||
    isParameterWidget ||
    isFormWidget ||
    isContentOnly
      ? null
      : {
          connectionId: widget.connectionId,
          query: widget.query,
          params: widget.params as Record<string, unknown> | undefined,
          database: widget.database,
          savedRef,
        };
  const manualEnabled = isManualRun ? hasEverRun : true;
  const { missingParams: missingNames, ...widgetQuery } = useWidgetQuery(
    queryInput,
    {
      staleTime,
      gcTime,
      refetchInterval,
      enabled: manualEnabled,
    },
  );

  // A range's two companions are one filter to wait for.
  const missingParams = [
    ...new Set(missingNames.map((n) => filterNameOf(n, parameterSourceMap))),
  ];

  // Before paint, so the frame never shows the new title over the old rows.
  const refreshing = widgetQuery.isPlaceholderData;
  useLayoutEffect(() => {
    onRefreshingChange?.(refreshing);
  }, [refreshing, onRefreshingChange]);

  // What the other widgets have learned about their connections (#1678). A
  // widget that never gets to run — gated on a parameter whose seed query is
  // on a dead connector — has no error of its own to show, so it borrows the
  // verdict on the connector it is waiting on: its own, or the one behind a
  // parameter it is missing (a selector on a dead connection feeds widgets on
  // healthy ones too).
  const connectionStatuses = useConnectionStatusStore((s) => s.statuses);
  const connectionErrors = useConnectionStatusStore((s) => s.errors);
  const ownConnectionDead = connectionStatuses[widget.connectionId] === "error";
  const deadConnectionId = ownConnectionDead
    ? widget.connectionId
    : missingParams
        .flatMap((name) => parameterSourceMap?.[name] ?? [])
        .find((src) => connectionStatuses[src.connectionId] === "error")
        ?.connectionId;

  // Resolve the current column mapping from widget settings.
  const columnMapping = useMemo<ColumnMapping>(() => {
    const raw = ws.columnMapping;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      return raw as ColumnMapping;
    }
    return {};
  }, [ws.columnMapping]);

  // Determine whether to show the overlay.
  const showOverlay =
    isEditMode &&
    supportsColumnMapping(widget.chartType) &&
    !!onWidgetSettingsChange;

  const handleMappingChange = useCallback(
    (newMapping: ColumnMapping) => {
      if (!onWidgetSettingsChange) return;
      onWidgetSettingsChange({
        ...widget.settings,
        columnMapping: newMapping,
      });
    },
    [onWidgetSettingsChange, widget.settings],
  );

  // Resolve styling config (new format or migrated from legacy)
  const allParamValues = useParameterValues();
  const cardParams = useCardParams();
  const paramEntries = useParameterStore((s) => s.parameters);
  // Subscribed, so the title re-reads when a selector turns optional (#2628).
  const optionalParams = useParameterStore((s) => s.optionalNames);
  const resolvedStylingConfig = useMemo<StylingConfig | undefined>(
    () =>
      resolveStylingConfig(
        ws.stylingConfig as StylingConfig | undefined,
        chartOptions.colorThresholds as string | undefined,
      ),
    [ws.stylingConfig, chartOptions],
  );

  // Resolve color scales config
  const conditionalFormatting = ws.conditionalFormatting as
    { colorScales?: ColorScaleConfig[] } | undefined;
  const colorScales = conditionalFormatting?.colorScales;

  if (!chartConfig) {
    return (
      <EmptyState
        title="Unknown chart type"
        description={`Chart type "${widget.chartType}" is not supported.`}
        className="py-6"
      />
    );
  }

  // Not a control that fails on submit or a query that cannot draw (#2137).
  if (mismatch) {
    return (
      <EmptyState
        title="Incompatible connection"
        description={mismatch}
        className="py-6"
      />
    );
  }

  // One empty state for every query-backed widget, applied before validate and
  // transform on both paths. Left to themselves the plugins disagree: single-
  // value prints 0, the ECharts charts paint a canvas title no screen reader
  // can read, table and graph each say something different (#1584).
  const hasNoRows = (rows: unknown) =>
    chartConfig.capabilities.requiresQuery &&
    Array.isArray(rows) &&
    rows.length === 0;
  // The widget's own emptyMessage (#2335) wins for every chart type; blank or
  // non-string falls back to the generic text.
  const customEmpty =
    typeof chartOptions.emptyMessage === "string"
      ? chartOptions.emptyMessage.trim()
      : "";
  const noDataState = (
    <EmptyState
      role="status"
      title={customEmpty || "No data"}
      description={customEmpty ? undefined : "No data returned from the query."}
      className="py-6"
    />
  );

  // Use preview data directly if provided
  if (previewData !== undefined) {
    if (hasNoRows(previewData)) return noDataState;
    const validationError =
      chartConfig.validate?.(previewData, columnMapping) ?? null;
    if (validationError) {
      return (
        <EmptyState
          title="Incompatible data format"
          description={validationError}
          className="py-6"
        />
      );
    }
    let mappedData: unknown;
    let transformError: string | null = null;
    try {
      mappedData = (chartConfig.transformWithMapping ?? chartConfig.transform)(
        previewData,
        columnMapping,
      );
    } catch (err) {
      console.error(
        "Chart transform failed for " + widget.chartType + ":",
        err,
      );
      mappedData = previewData;
      transformError = "Data transform failed — showing raw data";
    }
    const availableColumns = extractColumnNames(previewData);
    return (
      <div className="h-full w-full flex flex-col">
        {transformError && (
          <div className="px-3 py-1 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-400 text-xs">
            {transformError}
          </div>
        )}
        <div className="flex-1 min-h-0">
          <ChartRenderer
            // A map keeps the author's pan and zoom across new rows, so a
            // changed query needs a fresh one to be fitted (#2773). The other
            // charts redraw from their data and keep what was set on them.
            key={chartConfig.type === "map" ? previewResultId : undefined}
            type={chartConfig.type}
            data={mappedData}
            settings={chartOptions}
            styling={{
              rules: resolvedStylingConfig?.rules,
              paramValues: allParamValues,
              colorScales,
            }}
            interaction={
              hasClickAction
                ? {
                    onChartClick: handleChartClick,
                    clickableColumns,
                    highlighted: highlightedNames(
                      mappedData,
                      ws,
                      allParamValues,
                    ),
                  }
                : undefined
            }
            meta={{
              connectionId: widget.connectionId,
              widgetId: effectiveWidgetId,
              resultId: previewResultId,
              connectorType: previewConnectorType,
              autoFit,
            }}
          />
        </div>
        {showOverlay && (
          <ColumnMappingOverlay
            chartType={chartConfig.type as "bar" | "line" | "pie"}
            availableColumns={availableColumns}
            mapping={columnMapping}
            onMappingChange={handleMappingChange}
          />
        )}
      </div>
    );
  }

  // The title the card header shows, parameters substituted: a selector's
  // label (#2232) and the loading line's subject (#2224).
  const rawTitle = widget.settings?.title;
  const widgetTitle =
    typeof rawTitle === "string"
      ? interpolateTitle(
          rawTitle,
          paramEntries,
          (n) =>
            paramLabel(filterNameOf(n, parameterSourceMap), parameterSourceMap),
          optionalParams,
        ).trim()
      : "";

  // Parameter-select widgets are self-contained — skip query lifecycle
  if (isParameterWidget) {
    // The card header already names the selector; its label goes to screen
    // readers and the placeholder asks for it (#2232).
    const parentName = chartOptions.parentParameterName;
    const parentLabel =
      typeof parentName === "string" && parentName
        ? paramLabel(parentName, parameterSourceMap)
        : undefined;
    const selector = (
      <ParameterSourceMapContext.Provider value={parameterSourceMap}>
        <ChartRenderer
          type={chartConfig.type}
          data={null}
          settings={chartOptions}
          meta={{
            connectionId: widget.connectionId,
            database: widget.database,
            widgetId: effectiveWidgetId,
            savedWidgetId: widget.id,
          }}
        />
      </ParameterSourceMapContext.Provider>
    );
    return (
      <div className="h-full w-full flex flex-col">
        <div className="flex-1 min-h-0">
          {widgetTitle || parentLabel ? (
            <ParamLabelScope
              label={widgetTitle || undefined}
              parentLabel={parentLabel}
            >
              {selector}
            </ParamLabelScope>
          ) : (
            selector
          )}
        </div>
      </div>
    );
  }

  // Form widgets render their own inputs — no data query needed
  if (isFormWidget) {
    return (
      <div className="h-full w-full flex flex-col">
        <div className="flex-1 min-h-0">
          <ChartRenderer
            type={chartConfig.type}
            data={null}
            settings={widget.settings as Record<string, unknown>}
            meta={{
              connectionId: widget.connectionId,
              database: widget.database,
              // The id the dashboard stores the form under, in the fullscreen
              // copy too: a submit names it to the write route (#1824).
              widgetId: widget.id,
              query: widget.query,
            }}
          />
        </div>
      </div>
    );
  }

  // Content-only widgets (markdown, iframe) — no query, just render with settings.
  // Substitute $param_xxx placeholders in content/url so markdown and iframe
  // widgets can reference dashboard parameters without executing a query.
  if (isContentOnly) {
    const resolvedContentOptions: Record<string, unknown> = { ...chartOptions };
    if (typeof chartOptions.content === "string") {
      resolvedContentOptions.content = substituteMarkdownParams(
        chartOptions.content,
        cardParams,
      );
    }
    if (typeof chartOptions.url === "string") {
      resolvedContentOptions.url = substituteParamsInUrl(
        chartOptions.url,
        cardParams,
      );
    }
    return (
      <div className="h-full w-full flex flex-col">
        <div className="flex-1 min-h-0">
          <ChartRenderer
            type={chartConfig.type}
            data={null}
            settings={resolvedContentOptions}
            meta={{ widgetId: effectiveWidgetId }}
          />
        </div>
      </div>
    );
  }

  // ── Manual Run overlay ──────────────────────────────────────────────────
  // When manualRun is enabled and the user hasn't clicked "Run Query" yet,
  // show an overlay button instead of the loading skeleton.
  if (isManualRun && !hasEverRun) {
    return (
      <div
        className="flex h-full items-center justify-center p-6"
        data-testid="manual-run-overlay"
      >
        <div className="text-center space-y-3">
          <p className="text-sm text-muted-foreground">
            Query execution is paused.
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => markRan(widget.id)}
          >
            <Play className="mr-2 h-4 w-4" />
            Run Query
          </Button>
        </div>
      </div>
    );
  }

  if (widgetQuery.isPending && widgetQuery.stopped) {
    return <StoppedCard onRunAgain={() => widgetQuery.refetch()} />;
  }

  // When enabled:false, TanStack Query returns isPending:true + fetchStatus:"idle".
  // Show a friendly placeholder instead of the loading skeleton so the user
  // isn't confused. Distinguish between missing connection and missing parameters.
  if (widgetQuery.isPending && widgetQuery.fetchStatus === "idle") {
    // Missing connectionId — the widget hasn't been linked to a data source yet.
    if (!widget.connectionId) {
      return (
        <EmptyState
          title="No connection configured"
          description="Select a connection in the widget settings to start querying data."
          className="py-6"
        />
      );
    }

    // Missing query text — the widget has a connection but no query.
    if (!widget.query) {
      return (
        <EmptyState
          title="No query configured"
          description="Add a query in the widget settings."
          className="py-6"
        />
      );
    }

    // The parameter this widget waits for will never arrive if its seed
    // query runs on a connector a sibling has already found dead (#1678).
    // Name the connector; "Waiting for parameters…" here was a lie that only
    // a page reload could dispel. No Retry: the query is disabled, and the
    // sibling that discovered the failure owns the retry.
    if (deadConnectionId) {
      return (
        <ConnectorUnavailable
          hint={
            connectionErrors[deadConnectionId] ??
            hintForConnectionErrorCode("network")
          }
        />
      );
    }

    // Genuine unresolved $param_xxx placeholders — show parameter badges.
    const waitingText = waitingTextFor(
      missingParams,
      parameterSourceMap,
      currentPageId,
    );
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="text-center space-y-2">
          <p className="text-sm text-muted-foreground">{waitingText}</p>
          {missingParams.length > 0 && (
            <div className="flex flex-wrap justify-center gap-1.5">
              {missingParams.map((name) => (
                <MissingParamBadge
                  key={name}
                  name={name}
                  parameterSourceMap={parameterSourceMap}
                  onNavigateToPage={onNavigateToPage}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // Still in flight on a connection a sibling has already found dead: say
  // what the siblings say, not "loading" (#1888). The request keeps running,
  // and its first success clears the flag.
  if (widgetQuery.isPending && ownConnectionDead) {
    return (
      <ConnectorUnavailable
        hint={
          connectionErrors[widget.connectionId] ??
          hintForConnectionErrorCode("network")
        }
      />
    );
  }

  if (widgetQuery.isPending) {
    return <LoadingCard title={widgetTitle} onStop={widgetQuery.stop} />;
  }

  if (widgetQuery.isError) {
    // The connector itself is unreachable (#1678). Never retried by
    // shouldRetryWidgetQuery: the dashboard re-probes the connection by itself
    // every DEAD_CONNECTOR_TTL_MS (#2167), and this Retry is the immediate way.
    if (widgetQuery.error instanceof ConnectorUnavailableError) {
      return (
        <ConnectorUnavailable
          hint={hintForConnectionErrorCode(widgetQuery.error.reason)}
          detail={isEditMode ? widgetQuery.error.message : undefined}
          onRetry={() => widgetQuery.refetch()}
        />
      );
    }
    // The statement ran out of time (#2781): run once, and say so.
    if (widgetQuery.error instanceof QueryTimeoutError) {
      const { afterSeconds } = widgetQuery.error;
      return (
        <RetryNotice
          title="Query timed out"
          onRetry={() => widgetQuery.refetch()}
        >
          {afterSeconds === undefined
            ? "The query timed out."
            : `The query timed out after ${afterSeconds} s.`}
        </RetryNotice>
      );
    }
    const backpressure =
      widgetQuery.error instanceof QueueFullError ||
      widgetQuery.error instanceof ClientQueueTimeoutError;
    // A queue timeout the scheduler handed the overflow widgets on a connection a
    // sibling has already found dead: shouldRetryWidgetQuery refused the
    // retry, and the card says what its siblings say, not "Server timed out".
    if (backpressure && ownConnectionDead) {
      return (
        <ConnectorUnavailable
          hint={
            connectionErrors[widget.connectionId] ??
            hintForConnectionErrorCode("network")
          }
          onRetry={() => widgetQuery.refetch()}
        />
      );
    }
    // Backpressure states — retries already exhausted at this point, but
    // render a softer message (not "Query Failed") with a manual retry
    // button so the user understands it's a transient server-load issue.
    if (backpressure) {
      const { title, sentence } = backpressureCopy(
        widgetQuery.error as QueueFullError | ClientQueueTimeoutError,
      );
      return (
        <RetryNotice title={title} onRetry={() => widgetQuery.refetch()}>
          {sentence}
        </RetryNotice>
      );
    }
    return (
      <div className="p-4">
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Query Failed</AlertTitle>
          <AlertDescription className="space-y-1">
            {isEditMode ? (
              // Editors can fix the query, so they get the raw driver error and
              // the query text to debug with.
              <>
                <p>{widgetQuery.error.message}</p>
                <p
                  className="text-xs font-mono opacity-70 truncate"
                  title={widget.query}
                >
                  {widget.query}
                </p>
              </>
            ) : (
              // Viewers (incl. readers on someone else's dashboard) get a clean
              // message — the raw DB driver error leaks engine/dialect/schema
              // fragments and is useless to someone who can't edit (#1050).
              <>
                <p>This widget couldn&apos;t load its data. Try again.</p>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => widgetQuery.refetch()}
                >
                  Retry
                </Button>
              </>
            )}
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  if (!widgetQuery.data) return noDataState;

  const rawData = widgetQuery.data.data;
  if (hasNoRows(rawData)) return noDataState;
  const validationError =
    chartConfig.validate?.(rawData, columnMapping) ?? null;
  if (validationError) {
    return (
      <EmptyState
        title="Incompatible data format"
        description={validationError}
        className="py-6"
      />
    );
  }

  let mappedData: unknown;
  let liveTransformError: string | null = null;
  try {
    mappedData = (chartConfig.transformWithMapping ?? chartConfig.transform)(
      rawData,
      columnMapping,
    );
  } catch (err) {
    console.error("Chart transform failed for " + widget.chartType + ":", err);
    mappedData = rawData;
    liveTransformError = "Data transform failed — showing raw data";
  }
  const availableColumns = extractColumnNames(rawData);

  return (
    <div className="h-full w-full flex flex-col">
      {liveTransformError && (
        <div className="px-3 py-1 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-400 text-xs">
          {liveTransformError}
        </div>
      )}
      {widgetQuery.data?.truncated && (
        <div className="px-3 py-1.5 text-xs text-muted-foreground bg-muted/50 border-b flex items-center gap-1.5">
          <span>&#9888;</span>
          <span>
            Showing first {(widgetQuery.data.rowLimit ?? 0).toLocaleString()}{" "}
            rows. Refine your query to see all results.
          </span>
        </div>
      )}
      <div className="flex-1 min-h-0">
        <ChartRenderer
          // A new result remounts the chart: its table page, map bounds and
          // graph layout reset as they did behind the skeleton (#2369).
          key={widgetQuery.data.resultId}
          type={chartConfig.type}
          data={mappedData}
          settings={chartOptions}
          styling={{
            rules: resolvedStylingConfig?.rules,
            paramValues: allParamValues,
            colorScales,
          }}
          interaction={
            hasClickAction
              ? {
                  onChartClick: handleChartClick,
                  clickableColumns,
                  highlighted: highlightedNames(mappedData, ws, allParamValues),
                }
              : undefined
          }
          meta={{
            connectionId: widget.connectionId,
            database: widget.database,
            widgetId: effectiveWidgetId,
            resultId: widgetQuery.data.resultId,
            connectorType: widgetQuery.data.connectorType,
            autoFit,
          }}
        />
      </div>
      {showOverlay && (
        <ColumnMappingOverlay
          chartType={chartConfig.type as "bar" | "line" | "pie"}
          availableColumns={availableColumns}
          mapping={columnMapping}
          onMappingChange={handleMappingChange}
        />
      )}
    </div>
  );
}
