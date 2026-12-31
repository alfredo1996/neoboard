"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button, Input } from "@neoboard/components";
import {
  DescribeError,
  fillPicks,
  generateQuery,
  useDescribeAvailable,
  type FilledPicks,
  type GeneratedQuery,
  type Misfit,
} from "@/hooks/use-generate-query";
import type { MisfitReason } from "@/lib/ai/fill-picks";

/** What a sentence sends (#2663). */
export const DESCRIBE_HELP =
  "Sends your sentence and this connection's model (names and descriptions, no data) to the workspace's AI provider.";

/** Why Build cannot say it, in its own words: the provider's are never shown. */
const REASONS: Record<MisfitReason, string> = {
  not_in_model: "The Model doesn’t have it.",
  either_or: "Build can only combine filters with “and”.",
  absent: "Build can’t look for what is missing.",
  partial_text: "Build compares whole values, not part of a text.",
  relative_date: "Build takes fixed dates, not ones relative to today.",
  computed: "Build shows stored values, not calculated ones.",
  measure_condition: "Build can’t filter on a counted or summed number.",
  relationship_itself:
    "Build can’t use a relationship’s own properties, kind or count.",
  too_long: "Build follows up to 3 relationships and takes up to 3 filters.",
  other: "",
};

/** `untouched`: the picks are as they were when the sentence was sent. */
function MisfitText({
  part,
  reason,
  untouched,
}: Readonly<Misfit & { untouched: boolean }>) {
  return (
    <p className="min-w-0 flex-1 basis-80 [overflow-wrap:anywhere]">
      {part ? (
        <>
          Build can’t do this part: <strong>“{part}”</strong>.
        </>
      ) : (
        "This sentence doesn’t fit what Build can do."
      )}
      {REASONS[reason] && ` ${REASONS[reason]}`}
      {untouched && " Nothing was changed."}
    </p>
  );
}

/** The call in flight, if any: the window holds "Use this query" for it. */
export type SentencePending = "fill" | "write" | null;

export interface SentenceRowProps {
  readonly connectionId: string;
  readonly chartType: string;
  /** The picks as they are; a new object after any change. */
  readonly picks: object;
  readonly pending: SentencePending;
  readonly onPending: (pending: SentencePending) => void;
  /** The picks on screen are a sentence's, untouched; null otherwise. */
  readonly filled: { unsaidRows: boolean; canUndo: boolean } | null;
  readonly onFill: (answer: FilledPicks, sentence: string) => void;
  readonly onUndo: () => void;
  readonly onWritten: (query: string, terms: GeneratedQuery["terms"]) => void;
}

/** What the row has to say about the last sentence, if it filled nothing. */
interface Note {
  /** The judged sentence is what "Write it as a query" sends. */
  misfit?: Misfit & { sentence: string; picks: object };
  error?: string;
}

/**
 * The sentence field at the top of the Build window (#2663): a sentence fills
 * the picks, for the author to check. No provider, no row.
 */
export function SentenceRow({
  connectionId,
  chartType,
  picks,
  pending,
  onPending,
  filled,
  onFill,
  onUndo,
  onWritten,
}: SentenceRowProps) {
  const { data: available } = useDescribeAvailable();
  const [sentence, setSentence] = useState("");
  // Where focus goes when what held it disables or leaves itself.
  const field = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState<Note>({});
  const controller = useRef<AbortController | null>(null);

  // A call is for one connection and one chart type: when either changes, or
  // the window closes, it is abandoned and its answer dropped.
  useEffect(
    () => () => {
      controller.current?.abort();
      setNote({});
    },
    [connectionId, chartType],
  );

  if (!available) return null;

  /** One request at a time: only an answer still awaited reaches `onAnswer`. */
  function send<T>(
    kind: "fill" | "write",
    call: (signal: AbortSignal) => Promise<T>,
    onAnswer: (answer: T) => void,
    fallback: string,
  ) {
    const ctl = new AbortController();
    controller.current = ctl;
    onPending(kind);
    call(ctl.signal)
      .then((out) => {
        if (!ctl.signal.aborted) onAnswer(out);
      })
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        const error = e instanceof DescribeError ? e.message : fallback;
        setNote((n) => ({ ...n, error }));
      })
      .finally(() => {
        if (controller.current === ctl) {
          controller.current = null;
          onPending(null);
        }
      });
  }

  const asked = (words: string) => ({
    connectionId,
    database: "",
    chartType,
    sentence: words,
  });

  function fill() {
    const words = sentence.trim();
    if (pending || !words) return;
    setNote({});
    send(
      "fill",
      (signal) => fillPicks(asked(words), signal),
      (out) => {
        if ("misfit" in out) {
          setNote({ misfit: { ...out.misfit, sentence: words, picks } });
          return;
        }
        // A fill takes the pick lines away while their options are read again.
        // Focus that went with them would fall to the dialog.
        const focused = document.activeElement;
        flushSync(() => onFill(out, words));
        if (!focused?.isConnected) field.current?.focus();
      },
      "The picks could not be filled. Try again.",
    );
  }

  function write(words: string) {
    setNote((n) => ({ misfit: n.misfit }));
    send(
      "write",
      (signal) => generateQuery(asked(words), signal),
      (out) => onWritten(out.query, out.terms),
      "Describe could not write a query. Try again.",
    );
  }

  const { misfit, error } = note;
  let line = <span>{DESCRIBE_HELP}</span>;
  // A second fill's line is new text again, so a screen reader says it.
  if (filled && pending !== "fill") {
    line = (
      <span className="text-foreground">
        Filled from your sentence. Check the picks before you use the query.
        {filled.unsaidRows &&
          " It names no number of rows, so up to 1,000 are taken."}
      </span>
    );
  }

  return (
    <div className="space-y-2 border-b px-6 py-3" data-testid="build-sentence">
      <div className="flex gap-2">
        <Input
          ref={field}
          aria-label="Describe the chart you want"
          placeholder="Describe the chart in a sentence, and check what it picks…"
          maxLength={500}
          value={sentence}
          onChange={(e) => setSentence(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              fill();
            }
          }}
        />
        {pending ? (
          <Button
            type="button"
            variant="secondary"
            aria-label={
              pending === "fill" ? "Cancel filling" : "Cancel writing"
            }
            // The second click of a double click on "Fill the picks" lands here.
            onClick={(e) => {
              if (e.detail <= 1) controller.current?.abort();
            }}
          >
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            Cancel
          </Button>
        ) : (
          <Button
            type="button"
            variant="secondary"
            disabled={!sentence.trim()}
            onClick={fill}
          >
            Fill the picks
          </Button>
        )}
      </div>
      {misfit && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-amber-600/50 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
          <MisfitText {...misfit} untouched={misfit.picks === picks} />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!!pending}
            onClick={() => {
              field.current?.focus();
              write(misfit.sentence);
            }}
          >
            Write it as a query
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {/* The way back stays beside a misfit and an error. */}
      <p
        className="text-xs text-muted-foreground empty:!mt-0"
        aria-live="polite"
      >
        {!misfit && !error && line}
        {filled?.canUndo && (
          <Button
            type="button"
            variant="link"
            className="ml-1 h-auto p-0 text-xs font-semibold underline"
            onClick={() => {
              field.current?.focus();
              onUndo();
            }}
          >
            Bring back my picks
          </Button>
        )}
      </p>
    </div>
  );
}
