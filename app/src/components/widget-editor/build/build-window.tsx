"use client";

import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@neoboard/components";
import type { FilledPicks } from "@/hooks/use-generate-query";
import { useOntology } from "@/hooks/use-ontology";
import {
  OPTIONS_KEY,
  useBuilderOptions,
  useBuiltQuery,
} from "@/hooks/use-query-builder";
import { useSettled } from "@/hooks/use-settled";
import { saidIn } from "@/lib/ai/said";
import {
  emptyState,
  fromPicks,
  holdsTypedQuery,
  holdsTypedText,
  isUnfinished,
  modelGraph,
  extendsPath,
  reconcile,
  shapesFor,
  toPicks,
  type BuildState,
  type FilterDraft,
  type Selector,
} from "@/lib/query-builder/build-state";
import { useWidgetEditorStore } from "@/stores/widget-editor-store";
import { BuildLines } from "./build-lines";
import { BuildMap } from "./build-map";
import { BuildPreview } from "./build-preview";
import { SentenceRow, type SentencePending } from "./sentence-row";

/** How long after the last keystroke the preview runs (#2837). */
const TYPING_PAUSE_MS = 400;

export interface BuildWindowProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly connectionId: string;
  readonly connectionName: string;
  readonly chartType: string;
  /** The dashboard's selectors, as filters may name them; absent without one. */
  readonly selectors: Selector[] | undefined;
}

/**
 * The Build window (#2664): the connection's Model drawn as a graph to click,
 * three short lines, and the real chart on the query they write. Cancel
 * changes nothing; "Use this query" puts the text in the editor and saves the
 * picks with the widget.
 */
export function BuildWindow({ open, onOpenChange, ...rest }: BuildWindowProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="full"
        className="flex h-[min(90vh,780px)] max-w-[1200px] flex-col gap-0 overflow-hidden p-0"
      >
        {open && <Body {...rest} onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

interface Picked {
  draft: BuildState;
  /** The number of rows is a sentence's 1,000: it named none (#2663). */
  ourRows: boolean;
}

interface Board extends Picked {
  /** Set while the last fill's picks are untouched; `before`: the hand's. */
  filled: { before: Picked | null } | null;
  /** Filters whose value the AI chose. Never saved. */
  guessed: ReadonlySet<FilterDraft>;
}

/**
 * A sentence's picks replace all of them. What is kept is what the author last
 * made or edited: a fill over an untouched fill replaces nothing of theirs.
 */
function filledBy(
  { draft, ourRows, filled, guessed }: Board,
  { picks, unsaidRows }: FilledPicks,
  sentence: string,
): Board {
  const next = fromPicks(picks);
  const chosen = next.filters.filter(
    (f) => f.value !== undefined && !saidIn(sentence, f.value),
  );
  const mine = draft.path ? { draft, ourRows } : null;
  return {
    draft: next,
    ourRows: unsaidRows,
    filled: { before: filled ? filled.before : mine },
    guessed: new Set([...guessed, ...chosen]),
  };
}

/** A mark stays on a filter while its field and value do (#2663). */
function carried(
  guessed: ReadonlySet<FilterDraft>,
  prev: FilterDraft[],
  next: FilterDraft[],
) {
  const same = next.filter((f) =>
    prev.some(
      (p) =>
        guessed.has(p) &&
        p.step === f.step &&
        p.field === f.field &&
        p.value === f.value,
    ),
  );
  return new Set([...guessed, ...same]);
}

const undone = (board: Board): Board =>
  board.filled?.before
    ? { ...board, ...board.filled.before, filled: null }
    : board;

/** Why the map is empty, when it is not that the Model holds no entity. */
function modelNote(loaded: boolean, failed: boolean) {
  if (loaded) return undefined;
  return failed ? "The Model could not be loaded." : "Loading the Model…";
}

function Body({
  connectionId,
  connectionName,
  chartType,
  selectors,
  onClose,
}: Readonly<
  Omit<BuildWindowProps, "open" | "onOpenChange"> & { onClose: () => void }
>) {
  const editorQuery = useWidgetEditorStore((s) => s.query);
  const saved = useWidgetEditorStore((s) => s.builder);
  const chartOptions = useWidgetEditorStore((s) => s.chartOptions);
  const writeBuilt = useWidgetEditorStore((s) => s.writeBuilt);
  const writeDescribed = useWidgetEditorStore((s) => s.writeDescribed);
  const [board, setBoard] = useState<Board>(() => ({
    draft: saved?.state ?? emptyState(),
    ourRows: false,
    filled: null,
    guessed: new Set(),
  }));
  const { draft, ourRows, filled, guessed } = board;
  const queryClient = useQueryClient();
  const [showText, setShowText] = useState(false);
  const [pending, setPending] = useState<SentencePending>(null);
  // Was the last change a keystroke? Then the build waits for the typing to end.
  const [typing, setTyping] = useState(false);

  const { data: ontology, isError: ontologyFailed } = useOntology(connectionId);
  const graph = useMemo(() => modelGraph(ontology?.terms ?? []), [ontology]);
  const optionsQuery = useBuilderOptions(connectionId, draft.path, true);
  // While an answer for the path just left is on screen, nothing is
  // reconciled with it and nothing is built from it.
  const answer =
    optionsQuery.isPlaceholderData || optionsQuery.isError
      ? undefined
      : optionsQuery.data;
  const state = useMemo(
    () => (answer ? reconcile(draft, answer, chartType) : draft),
    [draft, answer, chartType],
  );
  // A connector may offer no shape this chart can be fed (a graph needs the
  // path itself): nothing is built, and the window says so.
  const cannotDraw =
    !!answer && shapesFor(chartType, answer.steps).length === 0;
  const picks = useMemo(
    () =>
      answer && !cannotDraw ? toPicks(state, answer.path, selectors) : null,
    [answer, cannotDraw, state, selectors],
  );
  const settled = useSettled(picks, TYPING_PAUSE_MS);
  const asked = typing ? settled : picks;
  const built = useBuiltQuery(connectionId, asked);
  const query = built.data?.query ?? null;
  const replaces = holdsTypedQuery(editorQuery, saved?.query ?? null);

  // Never save a query while a filter is unfinished, or an older value's, nor
  // drop a sentence that is still on its way.
  const blocked =
    pending !== null ||
    query === null ||
    isUnfinished(state, answer?.path, selectors) ||
    JSON.stringify(asked) !== JSON.stringify(picks);

  // Only a keystroke waits: every other change builds at once.
  const update = (next: BuildState, typed = false) => {
    setTyping(typed);
    setBoard((b) => ({
      draft: next,
      ourRows: b.ourRows && next.rows === b.draft.rows,
      filled: null,
      guessed: carried(b.guessed, b.draft.filters, next.filters),
    }));
  };
  // An answer arrives late: it works on the picks as they are then.
  const fill = (answered: FilledPicks, sentence: string) => {
    setTyping(false);
    // The Model may have changed since the options were read, and a stale
    // answer would swap a filled pick. Until the new one, nothing is built.
    void queryClient.resetQueries({ queryKey: OPTIONS_KEY });
    setBoard((b) => filledBy(b, answered, sentence));
  };
  const change = (patch: Partial<BuildState>, typed?: boolean) =>
    update({ ...state, ...patch }, typed);
  const use = () => {
    if (query === null) return;
    writeBuilt(query, state);
    onClose();
  };

  // What fills the picks column: why nothing can be drawn, the picks, or a wait.
  const lines = () => {
    if (cannotDraw) {
      return (
        <p className="text-sm text-muted-foreground">
          This connection cannot draw a {chartType} from a path, so Build has
          nothing to write for it. Choose another chart type, or write the
          query.
        </p>
      );
    }
    if (answer && state.path) {
      return (
        <BuildLines
          state={state}
          options={answer}
          chartType={chartType}
          selectors={selectors}
          guessed={guessed}
          onChange={change}
        />
      );
    }
    if (optionsQuery.isError) return null;
    return (
      <p className="text-sm text-muted-foreground">
        {draft.path
          ? "Loading what this path offers…"
          : "Pick an entity on the map to begin."}
      </p>
    );
  };

  return (
    <>
      <div className="flex items-baseline gap-3 border-b px-6 py-4">
        <DialogTitle className="text-base font-semibold">
          Build a query
        </DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          {connectionName}
        </DialogDescription>
      </div>
      <SentenceRow
        connectionId={connectionId}
        chartType={chartType}
        picks={draft}
        pending={pending}
        onPending={setPending}
        filled={filled && { unsaidRows: ourRows, canUndo: !!filled.before }}
        onFill={fill}
        onUndo={() => setBoard(undone)}
        onWritten={(text, terms) => {
          writeDescribed(text, terms);
          onClose();
        }}
      />
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[1.05fr_1fr]">
        {/* No minimum of its own: the row is at least what the card holds. */}
        <div className="flex min-w-0 flex-col p-4">
          <BuildMap
            graph={graph}
            path={draft.path}
            emptyNote={modelNote(!!ontology, ontologyFailed)}
            // The answer for the path just left offers the wrong steps.
            options={answer}
            // A new path shifts every step, so what was picked on the old
            // one is chosen again (by default). Filters name steps by number:
            // they stay only on a path that extends the old one.
            onPath={(path) =>
              update({
                ...state,
                path,
                measure: null,
                group: null,
                fields: [],
                filters: extendsPath(draft.path, path) ? state.filters : [],
                // A sentence's 1,000 rows do not follow to a new start.
                rows:
                  ourRows && path?.start !== draft.path?.start
                    ? null
                    : state.rows,
              })
            }
          />
        </div>
        <div className="flex min-h-0 min-w-0 flex-col gap-3 border-l bg-page-ground p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Your chart</h3>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={showText}
              disabled={query === null}
              onClick={() => setShowText((v) => !v)}
            >
              Show the query
            </Button>
          </div>
          {optionsQuery.isError && draft.path && (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 p-3 text-sm"
            >
              <p>
                The Model no longer matches these picks:{" "}
                {optionsQuery.error.message}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => update(emptyState())}
              >
                Start over
              </Button>
            </div>
          )}
          {lines()}
          {built.isError && (
            <p role="alert" className="text-sm text-destructive">
              {built.error.message}
            </p>
          )}
          {showText && query !== null && (
            <pre
              className="max-h-32 shrink-0 overflow-auto rounded-md border bg-card p-3 text-xs"
              data-testid="build-query-text"
            >
              {query}
            </pre>
          )}
          <BuildPreview
            connectionId={connectionId}
            chartType={chartType}
            chartOptions={chartOptions}
            query={query}
            textFilter={holdsTypedText(state, answer?.path)}
          />
        </div>
      </div>
      <div className="flex items-center justify-between gap-3 border-t px-6 py-3">
        {replaces ? (
          <p
            className="flex items-center gap-2 rounded-md border border-amber-600/50 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300"
            data-testid="build-replace-warning"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
            The editor holds a query you typed. This replaces it; “Restore the
            query from before” in the editor brings it back.
          </p>
        ) : (
          <span />
        )}
        <div className="flex shrink-0 gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={blocked} onClick={use}>
            {replaces ? "Replace my query" : "Use this query"}
          </Button>
        </div>
      </div>
    </>
  );
}
