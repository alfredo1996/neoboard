"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button, Input } from "@neoboard/components";
import {
  DescribeError,
  generateQuery,
  useDescribeAvailable,
  type GeneratedQuery,
} from "@/hooks/use-generate-query";

/** What a sentence sends; the Build window's row says it too (#2663). */
export const DESCRIBE_HELP =
  "Sends your sentence and this connection's model (names and descriptions, no data) to the workspace's model provider.";

const NO_PROVIDER =
  "No model provider is set for this workspace. An admin sets one in Settings → Model provider.";

/** The one note under the row that Describe and Build both point at. */
export const OVERRIDE_ID = "describe-override-note";

/** The reason Describe (and Build, when it shows) is off on a widget's own Database (#2665). */
export const overrideNote = (database: string, withBuild: boolean) =>
  withBuild
    ? `Build and Describe work on the connection’s default database; this widget runs on “${database}”. Clear Database to use them.`
    : `Describe works on the connection’s default database; this widget runs on “${database}”. Clear Database to describe.`;

const buildNote = (database: string) =>
  `Build works on the connection’s default database; this widget runs on “${database}”. Clear Database to build.`;

export interface DescribeRowProps {
  readonly connectionId: string;
  /** The widget's own database; "" is the connection's default (#2665). */
  readonly database: string;
  readonly chartType: string;
  /** The editor takes the query; nothing runs. */
  readonly onWritten: (query: string, terms: GeneratedQuery["terms"]) => void;
  /** Beside Write query: the editor's Build… button (#2664). */
  readonly actions?: ReactNode;
  /** True when `actions` holds Build: one note then speaks for both. */
  readonly withBuild?: boolean;
}

/**
 * One sentence in, one query written into the editor (#2418). Read queries
 * only, so a Form widget has no row. Cancel and unmounting abort the call.
 */
export function DescribeRow({
  connectionId,
  database,
  chartType,
  onWritten,
  actions,
  withBuild = false,
}: DescribeRowProps) {
  const { data: available } = useDescribeAvailable(chartType !== "form");
  const [sentence, setSentence] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);

  // A call is for one connection, one database and one chart type: when any
  // changes, or the editor closes, it is abandoned and its answer dropped
  // (#2418, #2665).
  useEffect(
    () => () => {
      controller.current?.abort();
      // An earlier failure is about the old target, and would hide the
      // override reason (#2665).
      setError(null);
    },
    [connectionId, database, chartType],
  );

  if (chartType === "form") return null;

  const noProvider = available === false;
  const noConnection = !connectionId;
  // The model is the default database's: no sentence for another one (#2665).
  const overridden = !!database;
  const disabled = noProvider || noConnection || overridden;
  let help = DESCRIBE_HELP;
  if (noProvider) help = NO_PROVIDER;
  if (noConnection) help = "Choose a connection first.";
  if (overridden) {
    // With no provider, Clearing Database would not enable Describe: say only
    // what it restores (Build), then the provider reason.
    if (!noProvider) help = overrideNote(database, withBuild);
    else if (withBuild) help = `${buildNote(database)} ${NO_PROVIDER}`;
  }
  const describedBy = overridden ? OVERRIDE_ID : undefined;

  function write() {
    if (pending || disabled || !sentence.trim()) return;
    const ctl = new AbortController();
    controller.current = ctl;
    setPending(true);
    setError(null);
    generateQuery({ connectionId, database, chartType, sentence }, ctl.signal)
      .then((out) => {
        if (!ctl.signal.aborted) onWritten(out.query, out.terms);
      })
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        setError(
          e instanceof DescribeError
            ? e.message
            : "Describe could not write a query. Try again.",
        );
      })
      .finally(() => {
        if (controller.current === ctl) {
          controller.current = null;
          setPending(false);
        }
      });
  }

  return (
    <div className="space-y-1.5" data-testid="describe-row">
      <div className="flex gap-2">
        <Input
          aria-label="Describe the chart you want"
          placeholder="Describe the chart you want…"
          value={sentence}
          maxLength={500}
          disabled={disabled}
          aria-describedby={describedBy}
          onChange={(e) => setSentence(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              write();
            }
          }}
        />
        {pending ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => controller.current?.abort()}
          >
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            Cancel
          </Button>
        ) : (
          <Button
            type="button"
            disabled={disabled || !sentence.trim()}
            aria-describedby={describedBy}
            onClick={write}
          >
            Write query
          </Button>
        )}
        {actions}
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : (
        <p id={describedBy} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
    </div>
  );
}
