"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button, Input } from "@neoboard/components";
import {
  DescribeError,
  generateQuery,
  useDescribeAvailable,
  type GeneratedQuery,
} from "@/hooks/use-generate-query";

const NO_PROVIDER =
  "No model provider is set for this workspace. An admin sets one in Settings → Model provider.";

export interface DescribeRowProps {
  readonly connectionId: string;
  readonly chartType: string;
  /** The editor takes the query; nothing runs. */
  readonly onWritten: (query: string, terms: GeneratedQuery["terms"]) => void;
}

/**
 * One sentence in, one query written into the editor (#2418). Read queries
 * only, so a Form widget has no row. Cancel and unmounting abort the call.
 */
export function DescribeRow({
  connectionId,
  chartType,
  onWritten,
}: DescribeRowProps) {
  const { data: available } = useDescribeAvailable(chartType !== "form");
  const [sentence, setSentence] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  if (chartType === "form") return null;

  const noProvider = available === false;
  const noConnection = !connectionId;
  const disabled = noProvider || noConnection;
  const help = noConnection
    ? "Choose a connection first."
    : noProvider
      ? NO_PROVIDER
      : null;

  async function write() {
    if (pending || disabled || !sentence.trim()) return;
    const ctl = new AbortController();
    controller.current = ctl;
    setPending(true);
    setError(null);
    try {
      const out = await generateQuery(
        { connectionId, chartType, sentence },
        ctl.signal,
      );
      onWritten(out.query, out.terms);
    } catch (e) {
      if (ctl.signal.aborted) return;
      setError(
        e instanceof DescribeError
          ? e.message
          : "Describe could not write a query. Try again.",
      );
    } finally {
      if (controller.current === ctl) {
        controller.current = null;
        setPending(false);
      }
    }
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
            onClick={write}
          >
            Write query
          </Button>
        )}
      </div>
      {help ? (
        <p className="text-xs text-muted-foreground">{help}</p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Sends your sentence and this connection&apos;s model (names and
          descriptions, no data) to the workspace&apos;s model provider.
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
