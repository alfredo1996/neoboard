"use client";

import { useState } from "react";
import { Checkbox, Label, LoadingButton, Tag } from "@neoboard/components";
import { unwrapResponse } from "@/lib/api/api-client";
import type { ModelChoice } from "@/lib/ai/provider";

interface ModelTicksProps {
  /** The ticked models, the default first. */
  readonly ticked: readonly ModelChoice[];
  /** The list is the saved provider's: a typed address or key waits for Save. */
  readonly unsaved: boolean;
  readonly onChange: (ticked: ModelChoice[]) => void;
}

/** Which of the endpoint's models the chat offers (#2854). */
export function ModelTicks({ ticked, unsaved, onChange }: ModelTicksProps) {
  const [listed, setListed] = useState<ModelChoice[]>();
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const data = await unwrapResponse<{ models: ModelChoice[] }>(
        await fetch("/api/model-provider/models"),
      );
      setListed(data.models);
    } catch {
      setListed([]);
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
      {listed?.length === 0 && (
        <p role="status" className="text-sm">
          {ticked.length === 0
            ? "This endpoint does not list its models. The model above is used."
            : "This endpoint did not list its models just now. The ticked ones are still offered."}
        </p>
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
                  className="min-w-0 truncate font-normal"
                >
                  {name}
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
