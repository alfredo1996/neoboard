"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button, Input } from "@neoboard/components";
import { DESCRIBE_HELP } from "../describe-row";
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

function misfitText({ part, reason }: Misfit) {
  const what = part
    ? `Build can’t do this part: “${part}”.`
    : "This sentence doesn’t fit what Build can do.";
  return [what, REASONS[reason], "Nothing was changed."]
    .filter(Boolean)
    .join(" ");
}

export interface SentenceRowProps {
  readonly connectionId: string;
  readonly chartType: string;
  /** The picks on screen are a sentence's, untouched; null otherwise. */
  readonly filled: { unsaidRows: boolean; canUndo: boolean } | null;
  readonly onFill: (answer: FilledPicks, sentence: string) => void;
  readonly onUndo: () => void;
  readonly onWritten: (query: string, terms: GeneratedQuery["terms"]) => void;
}

/** What the row has to say about the last sentence, if it filled nothing. */
interface Note {
  /** The judged sentence is what "Write it as a query" sends. */
  misfit?: Misfit & { sentence: string };
  error?: string;
}

/**
 * The sentence field at the top of the Build window (#2663): a sentence fills
 * the picks, for the author to check. No provider, no row.
 */
export function SentenceRow({
  connectionId,
  chartType,
  filled,
  onFill,
  onUndo,
  onWritten,
}: SentenceRowProps) {
  const { data: available } = useDescribeAvailable();
  const [sentence, setSentence] = useState("");
  const [pending, setPending] = useState<"fill" | "write" | null>(null);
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
    setPending(kind);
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
          setPending(null);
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
          setNote({ misfit: { ...out.misfit, sentence: words } });
        } else onFill(out, words);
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
  if (filled) {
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
            onClick={() => controller.current?.abort()}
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
          <p className="min-w-0 flex-1 basis-80">{misfitText(misfit)}</p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!!pending}
            onClick={() => write(misfit.sentence)}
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
      {!misfit && !error && (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {line}
          {filled?.canUndo && (
            <Button
              type="button"
              variant="link"
              className="ml-1 h-auto p-0 text-xs font-semibold underline"
              onClick={onUndo}
            >
              Bring back my picks
            </Button>
          )}
        </p>
      )}
    </div>
  );
}
