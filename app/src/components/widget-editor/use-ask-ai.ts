"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  askChart,
  askSummary,
  DescribeError,
  useOfferedModels,
  useSummariesAllowed,
} from "@/hooks/use-generate-query";
import { useQueryExecution } from "@/hooks/use-query-execution";
import { useStoppable } from "./use-stoppable";
import { getMissingParamNames } from "@/hooks/use-widget-query";
import type { ChartType } from "@/lib/plugin/chart-helpers";
import { queryParameterNames } from "@/lib/parameter/collect-parameter-names";
import { toRecords } from "@/plugins/transforms/shared-utils";
import {
  STOPPED,
  useWidgetEditorStore,
  type ChatTurn,
  type ChatWritten,
} from "@/stores/widget-editor-store";

/** Rows a chat answer's run takes; the reply says when they were cut. */
export const CHAT_ROW_LIMIT = 1_000;

/** Where this browser keeps the model last picked (#2854). */
const MODEL_KEY = "neoboard-ai-model";

/** Storage may be blocked or absent: then the choice lasts as long as the page. */
function rememberedModel(): string | null {
  try {
    return localStorage.getItem(MODEL_KEY);
  } catch {
    return null;
  }
}

/**
 * The offered models and the one in use: the remembered one while it is still
 * ticked, else the first. With one or none there is no choice to make, and no
 * model is sent: the server uses its default.
 */
function useModelChoice() {
  // Only reads the answer: whether to ask at all is the editor's (#2845), and
  // a form or an iframe widget does not.
  const { data: models = [], refetch } = useOfferedModels(false);
  const [picked, setPicked] = useState(rememberedModel);
  const model =
    models.length > 1
      ? (models.find((m) => m.id === picked) ?? models[0]).id
      : undefined;

  function pickModel(id: string) {
    setPicked(id);
    try {
      localStorage.setItem(MODEL_KEY, id);
    } catch {
      // Not kept: see rememberedModel.
    }
  }

  return { models, model, pickModel, refetch };
}

type RunInput = Parameters<ReturnType<typeof useQueryExecution>["mutate"]>[0];
type RunResult = NonNullable<ReturnType<typeof useQueryExecution>["data"]>;

export interface ShownRun extends RunResult {
  /** When it was applied: the preview shows it over any run started before. */
  at: number;
}

interface UseAskAiOptions {
  open: boolean;
  connectionId: string;
  database: string;
  /** The names the dashboard's selectors and click actions set. */
  filters: string[];
  paramValues: Record<string, unknown>;
  /** The chart types the connection can feed. */
  feedable: readonly ChartType[];
  /** The preview's own run of a query, or null when it cannot run. */
  buildRunInput: (query: string) => RunInput | null;
  adoptRun: (input: RunInput) => void;
}

/**
 * The chat's half that acts (#2845): one request per question, the answer's
 * query run read-only through `/api/query`, then taken into the editor. A query
 * that is refused, waits for a filter or returns nothing changes nothing, and
 * neither does an answer to a query the person has changed since. A summary of
 * a reply's rows (#2852) is asked only by `summarise`, on a press.
 */
export function useAskAi({
  open,
  connectionId,
  database,
  filters,
  paramValues,
  feedable,
  buildRunInput,
  adoptRun,
}: UseAskAiOptions) {
  const turns = useWidgetEditorStore((s) => s.chat);
  const run = useQueryExecution();
  const { models, model, pickModel, refetch } = useModelChoice();
  const { data: summaries } = useSummariesAllowed(false);
  const stoppable = useStoppable(run.isPending, run.submittedAt);
  const [result, setResult] = useState<ShownRun>();
  const summarising = useRef(new AbortController());
  const controller = useRef<AbortController | null>(null);
  const stopRun = useRef(run.stop);
  useEffect(() => {
    stopRun.current = run.stop;
  });

  const stop = useCallback(() => {
    controller.current?.abort();
    stopRun.current();
    useWidgetEditorStore.getState().stopChatTurns();
  }, []);

  // A question is for one connection and database of one open editor.
  useEffect(
    () => () => {
      stop();
      summarising.current.abort();
      summarising.current = new AbortController();
      setResult(undefined);
    },
    [open, connectionId, database, stop],
  );

  /**
   * Whether an answer may still be applied to the query it was asked about. A
   * question that is gone says nothing; a changed query shows the answer only.
   */
  function outdated(id: number, written: ChatWritten, asked: string) {
    const s = useWidgetEditorStore.getState();
    const gone = !s.chat.some((t) => t.id === id);
    if (!gone && s.query === asked) return false;
    s.setChatReply(id, { ...written, kind: "unapplied" });
    return true;
  }

  function runAnswer(
    id: number,
    written: ChatWritten,
    {
      followUp,
      asked,
      type,
      typeNotPicked,
    }: {
      followUp: boolean;
      asked: string;
      type: string;
      typeNotPicked: boolean;
    },
  ) {
    const { applyChatAnswer, setChatReply } = useWidgetEditorStore.getState();
    if (outdated(id, written, asked)) return;
    const names = getMissingParamNames(written.query, paramValues);
    if (names.length > 0) {
      setChatReply(id, { ...written, kind: "waiting", names });
      return;
    }
    const input = buildRunInput(written.query);
    if (!input) return;
    setChatReply(id, { ...written, kind: "running" });
    run.mutate(
      { ...input, rowLimit: CHAT_ROW_LIMIT },
      {
        onSuccess: (ran) => {
          if (outdated(id, written, asked)) return;
          const rows = toRecords(ran.data).length;
          if (rows > 0) {
            const now = useWidgetEditorStore.getState();
            adoptRun(input);
            applyChatAnswer(written, {
              rows: ran.data,
              followUp,
              // A type picked after the question was sent is the newer word.
              repicked:
                !now.typeNotPicked && (typeNotPicked || now.chartType !== type),
              feedable,
              id,
            });
            // Stamped now: a run started meanwhile is of the query replaced.
            setResult({ ...ran, at: Date.now() });
          }
          setChatReply(id, {
            ...written,
            kind: "drawn",
            rows,
            truncated: !!ran.truncated,
          });
        },
        onError: (e) =>
          setChatReply(
            id,
            e.name === "AbortError"
              ? { kind: "failed", message: STOPPED }
              : { ...written, kind: "refused", error: e.message },
          ),
      },
    );
  }

  function ask(words: string) {
    const editor = useWidgetEditorStore.getState();
    const id = Date.now();
    const asked = editor.query;
    const { chartType: type, typeNotPicked } = editor;
    const followUp = !!asked.trim();
    const ctl = new AbortController();
    controller.current = ctl;
    editor.addChatTurn({ id, words, reply: { kind: "asking" } });
    // Names only, never values: the answer may use these and no other.
    const names = new Set([...filters, ...queryParameterNames(asked)]);
    askChart(
      {
        connectionId,
        database,
        chartType: editor.chartType,
        picked: !editor.typeNotPicked,
        query: asked,
        filters: [...names].filter((n) => /^\w+$/.test(n)),
        sentence: words,
        ...(model && { model }),
      },
      ctl.signal,
    )
      .then((answer) => {
        if (ctl.signal.aborted) return;
        if ("cannot" in answer) {
          editor.setChatReply(id, { kind: "cannot", why: answer.cannot });
          return;
        }
        runAnswer(id, answer, { followUp, asked, type, typeNotPicked });
      })
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        const known = e instanceof DescribeError ? e : undefined;
        // The ticks changed under an open editor: the picker follows.
        if (known?.reason === "model_not_offered") void refetch();
        editor.setChatReply(id, {
          kind: "failed",
          message: known?.message ?? "The question got no answer.",
          ...(known?.final && { final: true }),
        });
      });
  }

  /** The server runs the query again itself: no rows are sent from here. */
  function summarise({ id, words, reply }: ChatTurn) {
    if (reply.kind !== "drawn") return;
    const { setChatSummary, chartType } = useWidgetEditorStore.getState();
    const input = buildRunInput(reply.query);
    if (!input) {
      setChatSummary(id, {
        kind: "failed",
        message: "A filter the query uses has no value, so nothing was sent.",
      });
      return;
    }
    const { signal } = summarising.current;
    setChatSummary(id, { kind: "asking" });
    askSummary(
      {
        connectionId,
        database,
        chartType,
        sentence: words,
        query: reply.query,
        ...(input.params && { params: input.params }),
        ...(model && { model }),
      },
      signal,
    )
      .then(({ summary, sent, cut, cellsCut }) => {
        if (signal.aborted) {
          setChatSummary(id, undefined);
          return;
        }
        setChatSummary(id, {
          kind: "done",
          text: summary,
          sent,
          cut,
          cellsCut,
        });
      })
      .catch((e: unknown) => {
        if (signal.aborted) {
          setChatSummary(id, undefined);
          return;
        }
        const known = e instanceof DescribeError ? e : undefined;
        // The ticks or the switch changed under an open editor.
        if (
          known?.reason === "model_not_offered" ||
          known?.reason === "summaries_off"
        ) {
          void refetch();
        }
        setChatSummary(id, {
          kind: "failed",
          message: known?.message ?? "The rows could not be summarised.",
        });
      });
  }

  function askAgain(turn: ChatTurn) {
    useWidgetEditorStore.getState().dropChatTurn(turn.id);
    ask(turn.words);
  }

  return {
    models,
    model,
    pickModel,
    turns,
    ask,
    askAgain,
    summaries,
    summarise,
    stop,
    running: run.isPending,
    stoppable,
    result,
    clearResult: () => setResult(undefined),
  };
}
