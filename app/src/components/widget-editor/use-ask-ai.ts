"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { askChart, DescribeError } from "@/hooks/use-generate-query";
import { useQueryExecution } from "@/hooks/use-query-execution";
import { getMissingParamNames } from "@/hooks/use-widget-query";
import type { ChartType } from "@/lib/plugin/chart-helpers";
import { toRecords } from "@/plugins/transforms/shared-utils";
import {
  useWidgetEditorStore,
  type ChatTurn,
  type ChatWritten,
} from "@/stores/widget-editor-store";

/** Rows a chat answer's run takes; the reply says when they were cut. */
const CHAT_ROW_LIMIT = 1_000;

type RunInput = Parameters<ReturnType<typeof useQueryExecution>["mutate"]>[0];
type RunResult = NonNullable<ReturnType<typeof useQueryExecution>["data"]>;

export interface ShownRun extends RunResult {
  connectionId: string;
  /** When it was sent: the preview shows whichever run is the newer. */
  at: number;
}

interface UseAskAiOptions {
  open: boolean;
  connectionId: string;
  database: string;
  /** The dashboard's filter names. */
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
 * the database refuses changes nothing.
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
  const [result, setResult] = useState<ShownRun>();
  // A connection's Model that is too large to send stays so.
  const [tooLarge, setTooLarge] = useState<{ id: string; message: string }>();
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
      setResult(undefined);
    },
    [open, connectionId, database, stop],
  );

  function runAnswer(id: number, written: ChatWritten, followUp: boolean) {
    const { applyChatAnswer, setChatReply } = useWidgetEditorStore.getState();
    const apply = (rows: unknown) =>
      applyChatAnswer(written, { rows, followUp, feedable });
    const names = getMissingParamNames(written.query, paramValues);
    if (names.length > 0) {
      apply(undefined);
      setChatReply(id, { ...written, kind: "waiting", names });
      return;
    }
    const input = buildRunInput(written.query);
    if (!input) return;
    const at = Date.now();
    setChatReply(id, { ...written, kind: "running" });
    run.mutate(
      { ...input, rowLimit: CHAT_ROW_LIMIT },
      {
        onSuccess: (ran) => {
          adoptRun(input);
          apply(ran.data);
          setResult({ ...ran, connectionId, at });
          setChatReply(id, {
            ...written,
            kind: "drawn",
            rows: toRecords(ran.data).length,
            truncated: !!ran.truncated,
          });
        },
        onError: (e) =>
          setChatReply(
            id,
            e.name === "AbortError"
              ? { kind: "failed", message: "Stopped." }
              : { ...written, kind: "refused", error: e.message },
          ),
      },
    );
  }

  function ask(words: string) {
    const editor = useWidgetEditorStore.getState();
    const id = Date.now();
    const followUp = !!editor.query.trim();
    const ctl = new AbortController();
    controller.current = ctl;
    editor.addChatTurn({ id, words, reply: { kind: "asking" } });
    askChart(
      {
        connectionId,
        database: "",
        chartType: editor.chartType,
        picked: !editor.typeNotPicked,
        query: editor.query,
        filters,
        sentence: words,
      },
      ctl.signal,
    )
      .then((answer) => {
        if (ctl.signal.aborted) return;
        if ("cannot" in answer) {
          editor.setChatReply(id, { kind: "cannot", why: answer.cannot });
          return;
        }
        runAnswer(id, answer, followUp);
      })
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        const known = e instanceof DescribeError ? e : undefined;
        const message = known?.message ?? "The question got no answer.";
        if (known?.reason === "model_too_large") {
          setTooLarge({ id: connectionId, message });
        }
        editor.setChatReply(id, { kind: "failed", message });
      });
  }

  function askAgain(turn: ChatTurn) {
    useWidgetEditorStore.getState().dropChatTurn(turn.id);
    ask(turn.words);
  }

  return {
    turns,
    ask,
    askAgain,
    stop,
    stopRun: run.stop,
    running: run.isPending,
    result: result?.connectionId === connectionId ? result : undefined,
    tooLarge:
      tooLarge && tooLarge.id === connectionId ? tooLarge.message : undefined,
  };
}
