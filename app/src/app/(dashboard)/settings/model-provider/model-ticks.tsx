"use client";

import { useEffect, useRef, useState } from "react";
import { Checkbox, Label, LoadingButton, Tag } from "@neoboard/components";
import { unwrapResponse } from "@/lib/api/api-client";
import { ModelName, repeatedNames } from "@/components/model-name";
import type { ModelChoice } from "@/lib/ai/provider";

interface ModelTicksProps {
  /** The ticked models, the default first. */
  readonly ticked: readonly ModelChoice[];
  /** The list is the saved provider's: a typed key waits for Save. */
  readonly unsaved: boolean;
  readonly onChange: (ticked: ModelChoice[]) => void;
  /** What a load answered: a ticked model may have a new name. */
  readonly onListed: (listed: ModelChoice[]) => void;
}

/** Which of the endpoint's models the chat offers (#2854). */
export function ModelTicks({
  ticked,
  unsaved,
  onChange,
  onListed,
}: ModelTicksProps) {
  const [listed, setListed] = useState<ModelChoice[]>();
  const [cut, setCut] = useState(false);
  // Our own request failed: that says nothing of the endpoint.
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  // A changed endpoint removes this list: a late answer is about the old one.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function load() {
    setLoading(true);
    setFailed(false);
    try {
      const data = await unwrapResponse<{
        models: ModelChoice[];
        cut: boolean;
      }>(await fetch("/api/model-provider/models"));
      if (!mounted.current) return;
      setListed(data.models);
      setCut(data.cut);
      onListed(data.models);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  // A ticked model the endpoint no longer lists stays, so it can be unticked.
  const listedIds = new Set(listed?.map((m) => m.id));
  const rows = [
    ...(listed ?? []),
    ...ticked.filter((m) => !listedIds.has(m.id)),
  ];
  const tickedIds = new Set(ticked.map((m) => m.id));
  const repeated = repeatedNames(rows);

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Models offered in the chat</p>
      <p className="text-xs text-muted-foreground">
        With none ticked, the model above is used. The first one ticked is the
        default.
      </p>
      <LoadingButton
        type="button"
        variant="secondary"
        size="sm"
        loading={loading}
        loadingText="Loading..."
        disabled={unsaved}
        onClick={() => void load()}
      >
        Load models
      </LoadingButton>
      {unsaved && (
        <p className="text-xs text-muted-foreground">
          Save first: the list comes from the saved provider.
        </p>
      )}
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          The list could not be loaded. Try again.
        </p>
      )}
      {cut && (
        <output className="block text-sm">
          The endpoint lists more than 1,000 models: only the first 1,000 are
          shown.
        </output>
      )}
      {!failed && listed?.length === 0 && (
        <output className="block text-sm">
          {ticked.length === 0
            ? "This endpoint does not list its models. The model above is used."
            : "This endpoint did not list its models just now. The ticked ones are still offered."}
        </output>
      )}
      {rows.length > 0 && (
        <ul className="max-h-64 space-y-1.5 overflow-y-auto rounded-md border border-input p-2.5">
          {rows.map((model) => {
            const name = model.name ?? model.id;
            return (
              <li
                key={model.id}
                aria-label={name}
                className="flex items-center gap-2"
              >
                <Checkbox
                  id={`model-${model.id}`}
                  checked={tickedIds.has(model.id)}
                  onCheckedChange={(on) =>
                    onChange(
                      on === true
                        ? [...ticked, model]
                        : ticked.filter((m) => m.id !== model.id),
                    )
                  }
                />
                <Label
                  htmlFor={`model-${model.id}`}
                  className="min-w-0 font-normal"
                >
                  <ModelName
                    id={model.id}
                    name={name}
                    repeated={repeated.has(name)}
                  />
                </Label>
                {ticked[0]?.id === model.id && <Tag>Default</Tag>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
