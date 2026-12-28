"use client";

import { useMemo } from "react";
import { DescribeRow } from "./describe-row";
import { BuildButton, showsBuild } from "./build/build-launcher";
import type { Selector } from "@/lib/query-builder/build-state";
import { useWidgetEditorStore } from "@/stores/widget-editor-store";
import {
  AlertCircle,
  Info,
  RefreshCw,
  Clock,
  Maximize2,
  Minimize2,
  Network,
} from "lucide-react";
import {
  Alert,
  AlertDescription,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  Button,
  Popover,
  PopoverTrigger,
  PopoverContent,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  type QueryEditorHandle,
} from "@neoboard/components";
import { FileCode } from "lucide-react";
import type { ChartType } from "@/lib/plugin/chart-helpers";
import { useConnectionSchema } from "@/hooks/use-schema";
import { useEditorTerms, useOntology } from "@/hooks/use-ontology";
import { useConcepts } from "@/hooks/use-concepts";
import { parameterCompletions } from "@/lib/ontology/concept-wiring";
import { useSchemaStore } from "@/stores/schema-store";
import { QUERY_HINTS } from "@/lib/query/query-hints";
import { QueryEditor } from "./lazy-query-editor";

function formatTimeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return min + "m ago";
  const hr = Math.floor(min / 60);
  if (hr < 24) return hr + "h ago";
  const days = Math.floor(hr / 24);
  return days + "d ago";
}

export { QUERY_HINTS };

interface LanguageContent {
  placeholder: string;
  templates: { label: string; query: string }[];
  /** Hint examples, each written in this language. */
  examples: Partial<Record<ChartType, string>>;
}

/**
 * What the editor offers for a query LANGUAGE, never a connector type (#1900).
 * A language not listed here gets no templates, no examples and a placeholder
 * that names it, never another language's content (#2066).
 */
const LANGUAGE_CONTENT: Record<string, LanguageContent> = {
  cypher: {
    placeholder: "MATCH (n) RETURN n.name AS name, n.born AS value LIMIT 10",
    templates: [
      {
        label: "Top N by count",
        query:
          "MATCH (n)\nRETURN labels(n)[0] AS label, count(*) AS count\nORDER BY count DESC\nLIMIT 10",
      },
      {
        label: "Time series",
        query:
          "MATCH (e)\nRETURN e.date AS date, count(*) AS value\nORDER BY date",
      },
      { label: "Full scan", query: "MATCH (n)\nRETURN n\nLIMIT 25" },
      {
        label: "Relationships",
        query: "MATCH (a)-[r]->(b)\nRETURN a, r, b\nLIMIT 25",
      },
    ],
    examples: {
      bar: "RETURN genre, count(*) AS films",
      line: "RETURN month, revenue, expenses",
      pie: "RETURN category, count(*) AS total",
      "single-value": "RETURN count(n) AS total",
      graph: "MATCH (a)-[r]->(b) RETURN a, r, b",
      map: "RETURN lat, lng, name",
      json: "RETURN properties(n) AS data",
      form: "CREATE (n:Person {name: $param_name, email: $param_email})",
    },
  },
  sql: {
    placeholder: "SELECT * FROM users LIMIT 10",
    templates: [
      {
        label: "Top N by count",
        query:
          "SELECT column_name, COUNT(*) AS count\nFROM table_name\nGROUP BY column_name\nORDER BY count DESC\nLIMIT 10",
      },
      {
        label: "Time series",
        query:
          "SELECT date_column AS date, COUNT(*) AS value\nFROM table_name\nGROUP BY date_column\nORDER BY date",
      },
      { label: "Full scan", query: "SELECT *\nFROM table_name\nLIMIT 25" },
    ],
    examples: { table: "SELECT * FROM orders LIMIT 100" },
  },
};

function contentFor(lang: string): LanguageContent | undefined {
  // Own keys only: a language named "constructor" is not in the table.
  return Object.hasOwn(LANGUAGE_CONTENT, lang)
    ? LANGUAGE_CONTENT[lang]
    : undefined;
}

function placeholderFor(lang: string, content?: LanguageContent): string {
  if (content) return content.placeholder;
  return lang ? `Write a ${lang} query` : "Write a query";
}

function queryHintFor(
  chartType: string,
  content?: LanguageContent,
): string | undefined {
  const words = QUERY_HINTS[chartType as ChartType];
  const example = content?.examples[chartType as ChartType];
  if (!words || !example) return words;
  return `${words}\nExample: ${example}`;
}

export interface QueryEditorPanelProps {
  /** When omitted, the Ctrl/Cmd+Enter run shortcut is disabled (e.g. form widgets). */
  onRun?: () => void;
  /** Query language ("cypher", "sql", or "" for plain text) — never a connector type; see `editorLanguageForConnector`. */
  editorLanguage: string;
  /** When true, shows a running/loading indicator on the query editor. */
  running?: boolean;
  /** Ends the running query: the maximized editor's Run turns into Stop (#2445). */
  onStop?: () => void;
  /** Stop shows only once the run has been pending long enough (#2445). */
  stoppable?: boolean;
  /** #1374 — when true the editor is expanded and the preview pane is unmounted. */
  maximized?: boolean;
  /** When omitted, the expand/collapse toggle is not rendered. */
  onToggleMaximized?: () => void;
  /** #1693 — shows the Model button, which opens the model in the side pane. */
  onOpenModel?: () => void;
  /** #1693 — the model is showing, so the Model button reads as pressed. */
  modelShown?: boolean;
  /** #1693 — the editor's insert handle, for the model to put a name at the cursor. */
  editorRef?: React.Ref<QueryEditorHandle>;
  /**
   * #2664 — the Build… button. Absent, or `supported` false (a connection
   * whose connector has no builder), and there is no button.
   */
  build?: {
    supported: boolean;
    connectionName: string;
    selectors: Selector[] | undefined;
  };
  /**
   * #2665 — the database the widget really runs on. The modal passes "" for a
   * connection with per-card databases off, which ignores the stored one.
   * Absent, the stored value.
   */
  database?: string;
}

export function QueryEditorPanel({
  onRun,
  editorLanguage,
  running,
  onStop,
  stoppable,
  maximized = false,
  onToggleMaximized,
  onOpenModel,
  modelShown = false,
  editorRef,
  build,
  database: databaseProp,
}: QueryEditorPanelProps) {
  const chartType = useWidgetEditorStore((s) => s.chartType);
  // Describe and Build ask for what the editor opened with until a type is
  // picked: the one drawn changes by itself, with each result (#2847).
  const askedType = useWidgetEditorStore((s) =>
    s.typeNotPicked ? s.openingType : s.chartType,
  );
  const query = useWidgetEditorStore((s) => s.query);
  const onQueryChange = useWidgetEditorStore((s) => s.setQuery);
  const connectionId = useWidgetEditorStore((s) => s.connectionId);
  const storedDatabase = useWidgetEditorStore((s) => s.database);
  const database = databaseProp ?? storedDatabase;
  const queryHistory = useWidgetEditorStore((s) => s.queryHistory);
  // The last Describe's note lives in the store, so it outlasts this panel's
  // unmounting when the user visits Style or Behavior (#2418).
  const note = useWidgetEditorStore((s) => s.describeNote);
  const writeDescribed = useWidgetEditorStore((s) => s.writeDescribed);
  const restoreDescribed = useWidgetEditorStore((s) => s.restoreDescribed);
  // Prefetch schema for autocompletion. The hook caches for 10 min
  // and also writes to the Zustand store for synchronous reads.
  const { isFetching, refreshSchema } = useConnectionSchema(connectionId);
  // The schema and the terms describe the connection's default database
  // (#2686): on another one they would offer names that are not there.
  const onOtherDatabase = !!database;
  const storedSchema = useSchemaStore((s) => s.getSchema(connectionId));
  const editorTerms = useEditorTerms(connectionId);
  const schema = onOtherDatabase ? undefined : storedSchema;
  const terms = onOtherDatabase ? undefined : editorTerms;
  const { data: concepts } = useConcepts({ live: false });
  // Every term, not the meaningful ones: a side is offered only while its
  // entity and key are among them (#2552).
  const { data: ontology } = useOntology(connectionId);
  const parameters = useMemo(
    () =>
      onOtherDatabase
        ? []
        : parameterCompletions(concepts ?? [], connectionId, ontology?.terms),
    [concepts, connectionId, ontology, onOtherDatabase],
  );
  const content = contentFor(editorLanguage);
  const templates = content?.templates ?? [];
  const hint = queryHintFor(chartType, content);

  const tools = (
    <>
      {hint && (
        <Tooltip>
          {/* #1283: an <svg> is not focusable, so this tooltip's focus
                handlers could never fire and the query hint was pointer-only.
                A real button carries the same tooltip and reaches keyboards. */}
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Query hint"
              className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              <Info className="h-3.5 w-3.5 text-muted-foreground cursor-help shrink-0" />
            </button>
          </TooltipTrigger>
          <TooltipContent
            side="top"
            className="max-w-sm text-xs whitespace-pre-line"
          >
            {hint}
          </TooltipContent>
        </Tooltip>
      )}
      {connectionId && (
        <>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-5 w-5"
                onClick={() => refreshSchema()}
                disabled={isFetching}
                aria-label="Refresh schema"
              >
                <RefreshCw
                  className={`h-3 w-3 ${isFetching ? "animate-spin" : ""}`}
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" className="text-xs">
              Refresh schema for autocompletion
            </TooltipContent>
          </Tooltip>
          {!query && templates.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-5 gap-1 px-1.5 text-xs text-muted-foreground"
                >
                  <FileCode className="h-3 w-3" />
                  Templates
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {templates.map((t) => (
                  <DropdownMenuItem
                    key={t.label}
                    onSelect={() => onQueryChange(t.query)}
                  >
                    {t.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {queryHistory.length > 0 && (
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-5 gap-1 px-1.5 text-xs text-muted-foreground"
                  aria-label="Query history"
                >
                  <Clock className="h-3 w-3" />
                  History
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="w-80 max-h-64 overflow-y-auto p-0"
              >
                <div className="px-3 py-2 border-b">
                  <p className="text-xs font-medium text-muted-foreground">
                    Previous queries
                  </p>
                </div>
                {queryHistory.map((entry, i) => (
                  <button
                    key={entry.savedAt + i}
                    type="button"
                    className="w-full text-left px-3 py-2 hover:bg-accent text-xs border-b last:border-b-0 transition-colors"
                    onClick={() => onQueryChange(entry.query)}
                  >
                    <code className="block truncate text-[11px]">
                      {entry.query.split("\n")[0]}
                    </code>
                    <span className="text-muted-foreground text-[10px]">
                      {formatTimeAgo(entry.savedAt)}
                    </span>
                  </button>
                ))}
              </PopoverContent>
            </Popover>
          )}
        </>
      )}
      {onOpenModel && (
        <Tooltip>
          <TooltipTrigger asChild>
            {/* aria-disabled, not disabled: the button stays focusable, so a
                keyboard user reaches the tooltip that says why. */}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-5 gap-1 px-1.5 text-xs text-muted-foreground aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              onClick={connectionId ? onOpenModel : undefined}
              aria-disabled={!connectionId}
              aria-pressed={modelShown}
            >
              <Network className="h-3 w-3" aria-hidden />
              Model
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">
            {connectionId
              ? "Browse the connection's model and insert names"
              : "Choose a connection to browse its model"}
          </TooltipContent>
        </Tooltip>
      )}
      {/* #1374 — lives in the *editor* header, not the preview header: the
            preview header disappears when maximized, which would leave no way
            back (and #1372 adds its own toggle there). */}
      {onToggleMaximized && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-5 w-5"
              onClick={onToggleMaximized}
              aria-pressed={maximized}
              aria-label={maximized ? "Collapse editor" : "Expand editor"}
            >
              {maximized ? (
                <Minimize2 className="h-3 w-3" />
              ) : (
                <Maximize2 className="h-3 w-3" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">
            {maximized
              ? "Restore the preview alongside the editor"
              : "Hide the preview and give the editor the full modal width"}
          </TooltipContent>
        </Tooltip>
      )}
    </>
  );

  return (
    <div className="space-y-1.5">
      <DescribeRow
        connectionId={connectionId}
        database={database}
        chartType={askedType}
        onWritten={writeDescribed}
        withBuild={!!build && showsBuild(build.supported, askedType)}
        actions={
          build && showsBuild(build.supported, askedType) ? (
            <BuildButton
              connectionId={connectionId}
              connectionName={build.connectionName}
              chartType={askedType}
              database={database}
              selectors={build.selectors}
            />
          ) : undefined
        }
      />
      <span id="editor-query-label" className="sr-only">
        Query
      </span>
      {!connectionId && query.trim() && (
        <Alert
          className="border-amber-500/50 text-amber-700 dark:text-amber-400 [&>svg]:text-amber-600 dark:[&>svg]:text-amber-400"
          data-testid="no-connector-warning"
        >
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            Select a connection to enable syntax highlighting and query
            execution.
          </AlertDescription>
        </Alert>
      )}
      <QueryEditor
        ref={editorRef}
        value={query}
        aria-labelledby="editor-query-label"
        onChange={onQueryChange}
        onRun={onRun}
        // The preview has the Run; while the editor hides it, the Run comes
        // here. Cmd/Ctrl+Enter runs either way (#2388).
        showRun={maximized && !!onRun}
        toolbar={tools}
        running={running}
        onStop={onStop}
        stoppable={stoppable}
        language={editorLanguage}
        schema={schema}
        terms={terms}
        parameters={parameters}
        placeholder={placeholderFor(editorLanguage, content)}
        // The query box grows with its text to 320px, then scrolls inside; it is
        // the only nested scroller (#2388). Expanded, it is half the
        // viewport: the pane around it is the one scroller, and the dialog is a
        // fixed height, so the old 70vh would push Run out of view.
        className={
          maximized
            ? "[&_.cm-editor]:min-h-[50vh] [&_.cm-editor]:max-h-[50vh]"
            : "[&_.cm-editor]:max-h-[320px]"
        }
      />
      {/* Mounted before the note, so a screen reader announces it (#2664). */}
      <output className="block empty:!m-0">
        {note && (
          <div
            className="rounded-md bg-accent px-3 py-2 text-xs text-accent-foreground"
            data-testid="describe-note"
          >
            {note.built
              ? "Written from your picks in Build."
              : "Written from your description."}
            {note.terms.length > 0 && (
              <>
                {" "}
                From the model:{" "}
                <strong>{note.terms.map((t) => t.key).join(", ")}</strong>.
              </>
            )}{" "}
            {note.built ? "" : "Read it before you run it."}
            {note.previous !== null && (
              <>
                {" "}
                <button
                  type="button"
                  className="font-semibold underline"
                  onClick={restoreDescribed}
                >
                  {note.built
                    ? "Restore the query from before"
                    : "Restore previous query"}
                </button>
              </>
            )}
          </div>
        )}
      </output>
    </div>
  );
}
