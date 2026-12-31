"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { ArrowUp, ChevronDown, ChevronRight, Square } from "lucide-react";
import {
  Button,
  ChoiceChips,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@neoboard/components";
import { queryParameterNames } from "@/lib/parameter/collect-parameter-names";
import {
  STOPPED,
  useWidgetEditorStore,
  type ChatSummary,
  type ChatTurn,
} from "@/stores/widget-editor-store";
import type { ChartType } from "@/lib/plugin/chart-helpers";
import { MAX_SENTENCE } from "@/lib/ai/generate-query";
import { SUMMARIES_OFF } from "@/lib/ai/summary";
import { ModelName, modelTitle, repeatedNames } from "../model-name";
import { getChartTypeMeta } from "./chart-type-selector";

const SENDS =
  "Sends your words, the query as written (values in it too), filter names and this connection's Model with its descriptions to your AI provider.";
const NEVER = "Never rows or filter values.";
/** Where an admin allows summaries (#2852), a press sends rows. */
const NEVER_UNPRESSED =
  "Never filter values, and rows only when you press Summarise.";

export interface AskAiProps {
  readonly turns: readonly ChatTurn[];
  /** The editor already holds a query: a question changes it. */
  readonly hasQuery: boolean;
  /** Why nothing can be asked; the box is off. */
  readonly blocked?: string;
  /** The types the last reply's rows can be drawn as, while it is shown. */
  readonly drawn: readonly ChartType[];
  readonly chartType: string;
  /** The chat sits below other fields: scroll to it when it is in use. */
  readonly reveal?: boolean;
  /** The ticked models; a picker shows with more than one (#2854). */
  readonly models?: readonly { id: string; name: string }[];
  readonly model?: string;
  readonly onPickModel?: (id: string) => void;
  /** The admin's switch (#2852); undefined while not known. */
  readonly summaries?: boolean;
  /** The last reply's rows are those of the query in the editor. */
  readonly canSummarise?: boolean;
  readonly onSummarise?: (turn: ChatTurn) => void;
  readonly onSend: (words: string) => void;
  readonly onStop: () => void;
  readonly onAskAgain: (turn: ChatTurn) => void;
  readonly onEdit: (id: number, query: string) => void;
  readonly onRestore: (id: number) => void;
  readonly onPickType: (type: string) => void;
}

type Reply = ChatTurn["reply"];
type Written = Extract<Reply, { query: string }>;

const isPending = (reply?: Reply) =>
  reply?.kind === "asking" || reply?.kind === "running";

function rowsText(rows: number, truncated: boolean) {
  if (rows === 0) return "The query ran and returned no rows.";
  const n = rows.toLocaleString("en-US");
  if (truncated) return `${n} rows, cut at ${n}`;
  return rows === 1 ? "1 row" : `${n} rows`;
}

const count = (n: number) => n.toLocaleString("en-US");

/** The line under a summary: what went to the provider (#2852). */
function sentText(
  { sent, cut, cellsCut }: Extract<ChatSummary, { kind: "done" }>,
  { rows, truncated }: Readonly<{ rows: number; truncated: boolean }>,
) {
  let text = sent === 1 ? "Sent 1 row" : `Sent all ${count(sent)} rows`;
  if (cut) {
    const more = truncated ? "more than " : "";
    const total = rows > sent ? ` of ${more}${count(rows)}` : "";
    text = `Sent the first ${count(sent)}${total} rows to your AI provider`;
  }
  return cellsCut
    ? `${text}. Cells longer than 200 characters were cut.`
    : text;
}

const MUTED = "text-xs text-muted-foreground";
const BLOCK =
  "rounded-md bg-muted px-2.5 py-2 font-mono text-xs leading-snug whitespace-pre-wrap break-words";

function QueryBlock({
  reply,
  last,
  onEdit,
}: Readonly<{ reply: Written; last: boolean; onEdit: () => void }>) {
  // A query the editor did not take is what there is to look at.
  const [toggled, setToggled] = useState<boolean>();
  const taken =
    reply.kind === "running" || (reply.kind === "drawn" && reply.rows > 0);
  const open = toggled ?? !taken;
  const Chevron = open ? ChevronDown : ChevronRight;
  const block = useRef<HTMLDivElement>(null);
  // Opened by hand, its end and "Edit this query" come into view.
  useEffect(() => {
    if (toggled) block.current?.scrollIntoView?.({ block: "nearest" });
  }, [toggled]);
  const filters = [...new Set(queryParameterNames(reply.query))];
  const uses = `Uses ${reply.terms.map((t) => t.key).join(", ")}`;
  return (
    <div ref={block} className="min-w-0 space-y-1.5">
      <div className={`flex min-w-0 items-center gap-3 ${MUTED}`}>
        <button
          type="button"
          aria-expanded={open}
          className="inline-flex shrink-0 items-center gap-0.5 font-medium hover:text-foreground"
          onClick={() => setToggled(!open)}
        >
          <Chevron className="h-3.5 w-3.5" aria-hidden />
          Query
        </button>
        {reply.kind === "drawn" && reply.rows > 0 && (
          <span className="shrink-0" data-testid="chat-rows">
            {rowsText(reply.rows, reply.truncated)}
          </span>
        )}
        {filters.length > 0 && (
          <span className="shrink-0">Filter: {filters.join(", ")}</span>
        )}
        {reply.terms.length > 0 && (
          <span className="min-w-0 truncate" title={uses}>
            {uses}
          </span>
        )}
      </div>
      {open && (
        <>
          <pre className={BLOCK}>{reply.query}</pre>
          {last && (
            <button
              type="button"
              className="text-xs font-medium underline"
              onClick={onEdit}
            >
              Edit this query
            </button>
          )}
        </>
      )}
    </div>
  );
}

/** What came of the query the AI wrote. */
function Outcome({ reply }: Readonly<{ reply: Written }>) {
  switch (reply.kind) {
    case "running":
      return <p className={MUTED}>Running the query…</p>;
    case "waiting":
      return (
        <p>
          Waiting for a value in the filter{" "}
          {reply.names.map((n) => `“${n}”`).join(", ")}.
        </p>
      );
    case "refused":
      return (
        <>
          <p className="text-destructive">The database refused this query:</p>
          {/* A database's error can run to a page: it scrolls in its own
              three lines, so the query under it stays in view. */}
          <section
            // A scrollable region must be focusable or keyboard users cannot
            // scroll it (axe scrollable-region-focusable); Sonar's S6845
            // accepts no truthful role here, as in markdown-widget.
            tabIndex={0} // NOSONAR
            aria-label="Database error"
            className={`max-h-[4.125rem] overflow-y-auto ${BLOCK}`}
          >
            {reply.error}
          </section>
          <p className={MUTED}>
            Ask again in other words, or edit the query. The error text is not
            sent to the AI.
          </p>
        </>
      );
    case "unapplied":
      return (
        <p>
          You changed the query while the AI was working, so this answer was not
          applied.
        </p>
      );
    case "drawn":
      return reply.rows === 0 ? <p>{rowsText(0, false)}</p> : null;
  }
}

/** A reply's summary, or the way to ask for one (#2852). */
function Summary({ turn, last, props }: ReplyCardProps) {
  const { reply, summary } = turn;
  if (reply.kind !== "drawn") return null;
  if (summary?.kind === "asking") return <p className={MUTED}>Summarising…</p>;
  if (summary?.kind === "done") {
    return (
      <div className="space-y-1">
        <p className="whitespace-pre-wrap">{summary.text}</p>
        <p className={MUTED}>{sentText(summary, reply)}</p>
      </div>
    );
  }
  const offered = last && props.canSummarise;
  return (
    <>
      {summary && (
        <p role="alert" className="text-destructive">
          {summary.message}
        </p>
      )}
      {offered &&
        props.summaries === false &&
        summary?.message !== SUMMARIES_OFF && (
          <p className={MUTED}>{SUMMARIES_OFF}</p>
        )}
      {offered && props.summaries && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-describedby="ask-ai-summarise-sends"
            onClick={() => props.onSummarise?.(turn)}
          >
            Summarise
          </Button>
          <span id="ask-ai-summarise-sends" className={MUTED}>
            Sends up to 200 rows to your AI provider
          </span>
        </div>
      )}
    </>
  );
}

interface ReplyCardProps {
  readonly turn: ChatTurn;
  readonly last: boolean;
  readonly props: AskAiProps;
}

function AskAgain({ turn, last, props }: ReplyCardProps) {
  if (!last || props.blocked) return null;
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      onClick={() => props.onAskAgain(turn)}
    >
      Ask again
    </Button>
  );
}

function ReplyCard({ turn, last, props }: ReplyCardProps) {
  const { reply } = turn;
  if (reply.kind === "asking") {
    return <p className={MUTED}>Writing the query…</p>;
  }
  if (reply.kind === "cannot") {
    return (
      <>
        {/* The capital is for the screen only. */}
        <p>{reply.why.charAt(0).toUpperCase() + reply.why.slice(1)}</p>
        <p className={MUTED}>Nothing was changed.</p>
      </>
    );
  }
  if (reply.kind === "failed" && reply.message === STOPPED) {
    return (
      <>
        <p className={MUTED}>{reply.message}</p>
        <AskAgain turn={turn} last={last} props={props} />
      </>
    );
  }
  if (reply.kind === "failed") {
    return (
      <>
        <p role="alert" className="text-destructive">
          {reply.message}
        </p>
        {!reply.final && <AskAgain turn={turn} last={last} props={props} />}
      </>
    );
  }
  return (
    <>
      <p>{reply.says}</p>
      <Outcome reply={reply} />
      <Summary turn={turn} last={last} props={props} />
      {last && (
        <ChoiceChips
          label="Drawn as"
          // The chips follow the label on its line and wrap under it.
          className="gap-1.5 [&>[role=radiogroup]]:contents [&_button]:px-2"
          options={props.drawn.map((type) => {
            const { label, Icon } = getChartTypeMeta(type);
            return { value: type, label, icon: Icon };
          })}
          value={props.chartType}
          onChange={props.onPickType}
        />
      )}
      <QueryBlock
        reply={reply}
        last={last}
        onEdit={() => props.onEdit(turn.id, reply.query)}
      />
      {turn.restored && <p className={MUTED}>Previous query restored.</p>}
      {turn.undo?.query.trim() && (
        <button
          type="button"
          className="text-xs font-medium underline"
          onClick={() => props.onRestore(turn.id)}
        >
          Restore previous query
        </button>
      )}
    </>
  );
}

/**
 * The editor's chat (#2845): a question, then changes to its chart. The
 * conversation is shown only; what it asks and runs is `useAskAi`'s.
 */
export function AskAi(props: AskAiProps) {
  const { turns, hasQuery, blocked, reveal, onSend, onStop } = props;
  const words = useWidgetEditorStore((s) => s.chatDraft);
  const setWords = useWidgetEditorStore((s) => s.setChatDraft);
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const pending = isPending(turns.at(-1)?.reply);
  // The newest reply stays in view.
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns, props.drawn.length]);
  useEffect(() => {
    if (reveal) {
      root.current
        ?.closest("[data-group]")
        ?.scrollIntoView?.({ block: "start" });
    }
  }, [reveal, turns.length]);

  // What was pressed leaves the screen or turns into something else.
  const toBox = () => box.current?.focus();
  const chosen = props.models?.find((m) => m.id === props.model);
  const inReply: AskAiProps = {
    ...props,
    onAskAgain: (turn) => {
      props.onAskAgain(turn);
      toBox();
    },
    onRestore: (id) => {
      props.onRestore(id);
      toBox();
    },
  };

  function stop(event: MouseEvent) {
    // Send turns into Stop under the pointer: a double-click must not undo it.
    if (event.detail >= 2) return;
    onStop();
    toBox();
  }

  function send() {
    const sentence = words.trim();
    if (!sentence || pending || blocked) return;
    setWords("");
    onSend(sentence);
    toBox();
  }

  return (
    <div
      ref={root}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
      data-testid="ask-ai"
    >
      <div
        ref={log}
        role="log"
        aria-label="Conversation"
        // Takes what the box and the line under it leave, 160px at least.
        className="flex min-h-40 min-w-0 flex-1 basis-0 flex-col gap-2.5 overflow-y-auto rounded-md border border-rule bg-muted/40 p-3 [&>*]:shrink-0"
      >
        {turns.length === 0 && (
          <p className="m-auto max-w-[300px] text-center text-[13px] leading-relaxed text-muted-foreground">
            {hasQuery
              ? "This chart’s query is loaded. Ask for a change, for example “only the top five”."
              : "Ask a question about this connection. The AI writes the query and the chart is drawn beside it. Then ask for changes."}
          </p>
        )}
        {turns.map((turn) => (
          <div key={turn.id} className="flex min-w-0 flex-col gap-2">
            <p className="ml-auto max-w-[85%] break-words rounded-lg bg-foreground px-3 py-1.5 text-[13px] text-background">
              {turn.words}
            </p>
            <div className="min-w-0 space-y-1.5 break-words rounded-lg border border-rule bg-card px-3 py-2.5 text-[13px]">
              <ReplyCard
                turn={turn}
                last={turn === turns.at(-1)}
                props={inReply}
              />
            </div>
          </div>
        ))}
      </div>
      {blocked && (
        <p
          id="ask-ai-blocked"
          className="rounded-md bg-accent px-3 py-2 text-xs text-accent-foreground"
        >
          {blocked}
        </p>
      )}
      <div className="flex items-end gap-2 rounded-md border border-input bg-card p-1.5 focus-within:ring-1 focus-within:ring-ring">
        <textarea
          ref={box}
          aria-label="Ask for a chart"
          aria-describedby={blocked ? "ask-ai-blocked" : "ask-ai-sends"}
          rows={2}
          maxLength={MAX_SENTENCE}
          value={words}
          disabled={!!blocked}
          placeholder={
            hasQuery ? "Ask for a change to this chart…" : "Ask for a chart…"
          }
          className="min-h-0 min-w-0 flex-1 resize-none bg-transparent px-1.5 py-1 text-[13px] outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
          onChange={(e) => setWords(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing)
              return;
            e.preventDefault();
            send();
          }}
        />
        {props.models && props.models.length > 1 && (
          <Select value={props.model} onValueChange={props.onPickModel}>
            <SelectTrigger
              aria-label="Model"
              // The trigger cuts the name first, and Radix's value takes no hover.
              title={chosen && modelTitle(chosen.id, chosen.name)}
              // A real model id is long: a share of the row at most.
              className="h-9 w-auto max-w-[min(11rem,40%)] shrink-0 gap-1 text-xs [&>span]:truncate"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-w-[min(24rem,90vw)]">
              {props.models.map((m) => (
                <SelectItem
                  key={m.id}
                  value={m.id}
                  className="[&>span:last-child]:min-w-0"
                >
                  <ModelName
                    id={m.id}
                    name={m.name}
                    repeated={repeatedNames(props.models ?? []).has(m.name)}
                  />
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {pending ? (
          <Button
            type="button"
            size="icon"
            variant="secondary"
            aria-label="Stop"
            onClick={stop}
          >
            <Square className="h-3.5 w-3.5 fill-current" aria-hidden />
          </Button>
        ) : (
          <Button
            type="button"
            size="icon"
            aria-label="Send"
            disabled={!words.trim() || !!blocked}
            onClick={send}
          >
            <ArrowUp className="h-4 w-4" aria-hidden />
          </Button>
        )}
      </div>
      <p id="ask-ai-sends" className={MUTED}>
        {SENDS} {props.summaries ? NEVER_UNPRESSED : NEVER}
      </p>
    </div>
  );
}
