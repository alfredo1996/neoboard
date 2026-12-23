"use client";

import React, { useState, useEffect, useRef } from "react";
import { emptyValueOf } from "@/lib/parameter/apply-param-defaults";
import { useWidgetEditorStore } from "@/stores/widget-editor-store";
import { useParameterStore } from "@/stores/parameter-store";
import { normalizeParamName } from "@/lib/parameter/normalize-param-name";
import {
  buildSeedExtraParams,
  useCascadeParent,
  useSeedParams,
} from "@/components/parameters/use-seed-query-options";
import {
  Calendar,
  Type,
  ListFilter,
  SlidersHorizontal,
  GitBranch,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  Button,
  Label,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Field,
} from "@neoboard/components";
import { QueryEditor } from "./lazy-query-editor";

// ── Parameter type mapping helpers ──────────────────────────────────
//
// `ParamUIType` is the editor's UX-facing taxonomy: each value corresponds
// to a top-level dropdown choice. It's intentionally narrower than the
// runtime `parameterType` — `"date"` collapses 3 sub-modes into one
// selector + a sub-radio, and `"select"` collapses single vs multi via a
// checkbox. Cascading is likewise a *configuration* of `select` (it names a
// parent parameter), not a type of its own (#1360).
export type ParamUIType = "date" | "freetext" | "select" | "number-range";
export type DateSubType = "single" | "range" | "relative";

export function resolveInternalParamType(
  ui: ParamUIType,
  dateSub: DateSubType,
  multi: boolean,
): string {
  if (ui === "date") {
    return dateSub === "range"
      ? "date-range"
      : dateSub === "relative"
        ? "date-relative"
        : "date";
  }
  if (ui === "freetext") return "text";
  if (ui === "number-range") return "number-range";
  return multi ? "multi-select" : "select";
}

export function reverseParamTypeMapping(t: string): {
  uiType: ParamUIType;
  dateSub: DateSubType;
  multi: boolean;
} {
  switch (t) {
    case "date":
      return { uiType: "date", dateSub: "single", multi: false };
    case "date-range":
      return { uiType: "date", dateSub: "range", multi: false };
    case "date-relative":
      return { uiType: "date", dateSub: "relative", multi: false };
    case "text":
      return { uiType: "freetext", dateSub: "single", multi: false };
    case "multi-select":
      return { uiType: "select", dateSub: "single", multi: true };
    case "number-range":
      return { uiType: "number-range", dateSub: "single", multi: false };
    default:
      // Includes the retired `cascading-select`, which reopens as the plain
      // select it always was — its `parentParameterName` lives in
      // chartOptions and is preserved (#1360).
      return { uiType: "select", dateSub: "single", multi: false };
  }
}

const paramTypeMeta: Record<ParamUIType, { label: string; Icon: LucideIcon }> =
  {
    date: { label: "Date Picker", Icon: Calendar },
    freetext: { label: "Freetext", Icon: Type },
    select: { label: "Select", Icon: ListFilter },
    "number-range": { label: "Number Range", Icon: SlidersHorizontal },
  };

const paramTypes = Object.keys(paramTypeMeta) as ParamUIType[];

/**
 * Debounced seed query input — local draft state + 300ms debounce before
 * syncing to chartOptions to prevent excessive re-renders on every keystroke.
 */
function SeedQueryInput({
  value,
  onChange,
  placeholder,
  language,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  language: string;
}) {
  const [draft, setDraft] = useState(value);
  // Track the prop value so we can detect external updates (e.g. a parent
  // resetting it) and resync the draft *during render*, per
  // https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes
  const [prevValue, setPrevValue] = useState(value);
  if (value !== prevValue) {
    setPrevValue(value);
    setDraft(value);
  }
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (draft === value) return;
    const timer = setTimeout(() => {
      onChangeRef.current(draft);
    }, 300);
    return () => clearTimeout(timer);
  }, [draft, value]);

  return (
    <QueryEditor
      aria-labelledby="seed-query-label"
      value={draft}
      onChange={setDraft}
      language={language}
      placeholder={placeholder}
      showRun={false}
      className="[&_.cm-editor]:min-h-[80px] [&_.cm-editor]:max-h-[320px]"
    />
  );
}

export interface SeedQueryExecutionState {
  isPending: boolean;
  isError: boolean;
  error: Error | null;
  mutate: (args: {
    connectionId: string;
    query: string;
    database?: string;
    params?: Record<string, unknown>;
  }) => void;
}

export interface ParameterConfigSectionProps {
  seedQueryExecution: SeedQueryExecutionState;
  seedPreviewOptions: { value: string; label: string }[] | null;
  /** Editing a Widget Library template: no dashboard is open (#1951). */
  isLabMode?: boolean;
  /** The Connection rows of a select filter: they sit before the Seed Query that needs them (#2388). */
  connectionSlot?: React.ReactNode;
  /** The connection's query language ("" = plain text), as the widget query gets it. */
  editorLanguage?: string;
}

/**
 * Why Test Seed Query cannot run a cascading seed query yet, or undefined
 * when it can. The dashboard holds a cascade back for an unset parent and for
 * a list or range one, so the editor does too — and says which (#1951).
 */
function missingParentHint(
  parentParameterName: string | undefined,
  cascade: {
    parentValue: string | undefined;
    nonScalar: boolean;
    parentOptionalEmpty: boolean;
  },
  isLabMode: boolean,
  missingParam?: string,
): string | undefined {
  // An optional parent left empty is ready, as on the dashboard (#2694).
  if (
    parentParameterName &&
    !cascade.parentValue &&
    !cascade.parentOptionalEmpty
  ) {
    if (isLabMode) {
      return `Test Seed Query needs a ${parentParameterName} value, which a dashboard sets`;
    }
    if (cascade.nonScalar) {
      return `A cascade needs a single ${parentParameterName} value; the dashboard's is a list or range`;
    }
    return `Pick a ${parentParameterName} value on the dashboard first`;
  }
  // Another parameter the seed reads (#2682).
  return missingParam
    ? `Pick a ${missingParam} value on the dashboard first`
    : undefined;
}

/** What an empty optional parameter binds, and the test that reads it (#2683). */
function emptyHintOf(param: string, empty: "" | never[] | undefined) {
  if (empty === undefined)
    return { bound: `${param} = null`, test: `${param} IS NULL` };
  if (Array.isArray(empty))
    return { bound: `${param} = []`, test: `size(${param}) = 0` };
  return { bound: `${param} = ''`, test: `${param} = ''` };
}

export function ParameterConfigSection({
  seedQueryExecution,
  seedPreviewOptions,
  isLabMode = false,
  connectionSlot,
  editorLanguage = "",
}: ParameterConfigSectionProps) {
  const paramUIType = useWidgetEditorStore((s) => s.paramUIType);
  const onParamUITypeChange = useWidgetEditorStore((s) => s.setParamUIType);
  const dateSub = useWidgetEditorStore((s) => s.dateSub);
  const onDateSubChange = useWidgetEditorStore((s) => s.setDateSub);
  const multiSelect = useWidgetEditorStore((s) => s.multiSelect);
  const onMultiSelectChange = useWidgetEditorStore((s) => s.setMultiSelect);
  const paramWidgetName = useWidgetEditorStore((s) => s.paramWidgetName);
  const onParamWidgetNameChange = useWidgetEditorStore(
    (s) => s.setParamWidgetName,
  );
  // The consumed token strips a leading param_ so it isn't doubled (#1055).
  const displayParamName = normalizeParamName(paramWidgetName);
  // A range's queries read its bounds, not the parent: name one of them.
  const rangeBound = paramUIType === "number-range" ? "_min" : "";
  const nullParam = `$param_${displayParamName || "name"}${
    paramUIType === "date" && dateSub !== "single" ? "_from" : rangeBound
  }`;
  const chartOptions = useWidgetEditorStore((s) => s.chartOptions);
  const emptyHint = emptyHintOf(nullParam, emptyValueOf(chartOptions));
  const onChartOptionsChange = useWidgetEditorStore((s) => s.setChartOptions);
  const connectionId = useWidgetEditorStore((s) => s.connectionId);
  const database = useWidgetEditorStore((s) => s.database);
  // A cascading seed query references $param_<parent>; the dashboard binds the
  // parent's current value, so Test Seed Query does too, and without one it
  // cannot run. The Widget Library has no dashboard, and the store still holds
  // the last one's values, so there it never binds (#1951).
  const parentParameterName =
    (chartOptions.parentParameterName as string) || undefined;
  const cascade = useCascadeParent(isLabMode ? undefined : parentParameterName);
  const seedQueryText = (chartOptions.seedQuery as string | undefined) ?? "";
  // The other `$param_` values the seed reads; none in the Widget Library.
  const bound = useSeedParams(
    isLabMode ? undefined : seedQueryText,
    parentParameterName,
    (chartOptions.parameterName as string) || undefined,
  );
  const parentHint = missingParentHint(
    parentParameterName,
    cascade,
    isLabMode,
    bound.missing[0],
  );
  // A value of one granularity means nothing in another, so the selector's
  // value and its default are cleared (#2629).
  const changeGranularity = (v: string) => {
    onChartOptionsChange((prev) => ({
      ...prev,
      granularity: v,
      defaultValue: undefined,
    }));
    // The Widget Library has no dashboard: the store holds another one's values.
    if (isLabMode) return;
    const name = normalizeParamName(paramWidgetName);
    for (const key of [name, `${name}_from`, `${name}_to`]) {
      useParameterStore.getState().clearParameter(key);
    }
  };
  return (
    <div className="space-y-4" data-testid="param-config-section">
      {/* Parameter Name opens the section: Save needs it (#2388) */}
      <Field
        label="Parameter Name"
        id="param-widget-name"
        help="Used to reference this parameter in widget queries"
      >
        <Input
          value={paramWidgetName}
          onChange={(e) => onParamWidgetNameChange(e.target.value)}
          placeholder="e.g. country"
        />
      </Field>

      {/* Parameter Type dropdown */}
      <div className="space-y-1.5">
        <Label htmlFor="param-type">Parameter Type</Label>
        <Select
          value={paramUIType}
          onValueChange={(v) => onParamUITypeChange(v as ParamUIType)}
        >
          <SelectTrigger id="param-type" data-testid="param-type-select">
            <SelectValue placeholder="Select parameter type..." />
          </SelectTrigger>
          <SelectContent>
            {paramTypes.map((type) => {
              const m = paramTypeMeta[type];
              const Icon = m.Icon;
              return (
                <SelectItem key={type} value={type}>
                  <span className="flex items-center gap-2">
                    <Icon className="h-4 w-4" />
                    {m.label}
                  </span>
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
      </div>

      {/* Date mode (only for date) */}
      {paramUIType === "date" && (
        <div className="space-y-1.5">
          <Label htmlFor="param-date-mode">Date Mode</Label>
          <Select
            value={dateSub}
            onValueChange={(v) => onDateSubChange(v as DateSubType)}
          >
            <SelectTrigger id="param-date-mode">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="single">Single Date</SelectItem>
              <SelectItem value="range">Date Range</SelectItem>
              <SelectItem value="relative">Relative Date</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}

      {/* Granularity (Single and Range only: Relative has none, #2629) */}
      {paramUIType === "date" && dateSub !== "relative" && (
        <div className="space-y-1.5">
          <Label htmlFor="param-granularity">Granularity</Label>
          <Select
            value={(chartOptions.granularity as string) ?? "day"}
            onValueChange={changeGranularity}
          >
            <SelectTrigger id="param-granularity">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="day">Day</SelectItem>
              <SelectItem value="month">Month</SelectItem>
              <SelectItem value="year">Year</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}

      {/* Multi-select toggle + cascading parent (only for select) */}
      {paramUIType === "select" && (
        <>
          <div className="flex items-center gap-2">
            <Switch
              id="multi-select-toggle"
              checked={multiSelect}
              onCheckedChange={onMultiSelectChange}
            />
            <Label htmlFor="multi-select-toggle" className="text-sm">
              Allow multiple selections
            </Label>
          </div>

          <div className="space-y-1.5" data-testid="param-cascading-config">
            <Label htmlFor="parent-param-name">
              <GitBranch className="h-3.5 w-3.5 inline mr-1.5 -mt-0.5" />
              {/* "Depends On", not "Parent Parameter Name": the latter CONTAINS
                  "Parameter Name", which is the field directly above it. Two
                  labels where one is a substring of the other are ambiguous to
                  a human scanning the form and to any accessible-name lookup —
                  Playwright's getByLabel matched both (#1360). */}
              Depends On{" "}
              <span className="text-muted-foreground font-normal">
                (optional — the parameter that filters this one)
              </span>
            </Label>
            <Input
              id="parent-param-name"
              value={(chartOptions.parentParameterName as string) ?? ""}
              onChange={(e) =>
                onChartOptionsChange((prev) => ({
                  ...prev,
                  parentParameterName: e.target.value,
                }))
              }
              placeholder="e.g. country"
            />
            <p className="text-xs text-muted-foreground">
              Leave empty for a plain select. Set it to cascade: the selector
              stays disabled until the parent has a value, and the seed query
              below can reference it via{" "}
              <code className="bg-muted px-1 rounded">
                $param_
                {(chartOptions.parentParameterName as string) || "parent"}
              </code>
              . The cascade re-runs whenever the parent value changes.
            </p>
          </div>
        </>
      )}

      {/* Number-range bounds (only for number-range) */}
      {paramUIType === "number-range" && (
        <div className="space-y-1.5" data-testid="param-number-range-config">
          <Label>Range Bounds</Label>
          <div className="flex items-center gap-2">
            <Input
              id="range-min"
              type="number"
              aria-label="Range minimum"
              value={(chartOptions.rangeMin as number | undefined) ?? 0}
              onChange={(e) => {
                // Number("") is 0 — clearing the field would commit a value
                // the user never typed (#1292).
                if (e.target.value === "") return;
                onChartOptionsChange((prev) => ({
                  ...prev,
                  rangeMin: Number(e.target.value),
                }));
              }}
              className="w-24"
            />
            <span className="text-xs text-muted-foreground">to</span>
            <Input
              id="range-max"
              type="number"
              aria-label="Range maximum"
              value={(chartOptions.rangeMax as number | undefined) ?? 100}
              onChange={(e) => {
                // Number("") is 0 — clearing the field would commit a value
                // the user never typed (#1292).
                if (e.target.value === "") return;
                onChartOptionsChange((prev) => ({
                  ...prev,
                  rangeMax: Number(e.target.value),
                }));
              }}
              className="w-24"
            />
            <span className="text-xs text-muted-foreground">step</span>
            <Input
              id="range-step"
              type="number"
              aria-label="Range step"
              min={0}
              value={(chartOptions.rangeStep as number | undefined) ?? 1}
              onChange={(e) => {
                // Number("") is 0 — clearing the field would commit a value
                // the user never typed (#1292).
                if (e.target.value === "") return;
                onChartOptionsChange((prev) => ({
                  ...prev,
                  rangeStep: Number(e.target.value),
                }));
              }}
              className="w-20"
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Use <code className="bg-muted px-1 rounded">step</code> ≥ 1 for
            integers, or a fractional value (e.g. 0.1) for floats.
          </p>
        </div>
      )}

      {paramUIType === "select" && connectionSlot}

      {/* Seed Query (select only — the sole option-backed type) */}
      {paramUIType === "select" && (
        <div className="space-y-1.5">
          <Label id="seed-query-label">Seed Query</Label>
          <p className="text-xs text-muted-foreground">
            Use columns named{" "}
            <code className="bg-muted px-1 rounded">value</code> and{" "}
            <code className="bg-muted px-1 rounded">label</code> (recommended),
            or first column = value, second = label
          </p>
          <SeedQueryInput
            value={(chartOptions.seedQuery as string) ?? ""}
            onChange={(v) =>
              onChartOptionsChange((prev) => ({ ...prev, seedQuery: v }))
            }
            placeholder="A query returning value and label columns"
            language={editorLanguage}
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="mt-2"
            disabled={
              !connectionId ||
              !((chartOptions.seedQuery as string | undefined) ?? "").trim() ||
              !!parentHint
            }
            aria-describedby={parentHint ? "seed-parent-hint" : undefined}
            onClick={() => {
              const sq = (chartOptions.seedQuery as string) ?? "";
              if (connectionId && sq.trim()) {
                // Where the dashboard card asks for the options (#1824).
                // The params the dashboard sends before anything is typed:
                // the cascade parent, and param_search when the seed consumes
                // it (#1951, #2043). Same helper, so the two cannot drift.
                const params = buildSeedExtraParams(
                  {
                    ...(parentParameterName ? cascade.parentParams : {}),
                    ...bound.params,
                  },
                  (chartOptions.searchable as boolean | undefined) ?? true,
                  sq,
                  "",
                );
                seedQueryExecution.mutate({
                  connectionId,
                  query: sq,
                  ...(database ? { database } : {}),
                  ...(params ? { params } : {}),
                });
              }
            }}
          >
            {seedQueryExecution.isPending ? "Running..." : "Test Seed Query"}
          </Button>
          {parentHint && (
            <p
              id="seed-parent-hint"
              className="text-xs text-muted-foreground mt-1"
            >
              {parentHint}
            </p>
          )}
          {seedQueryExecution.isError && (
            <p className="text-xs text-destructive mt-1">
              {seedQueryExecution.error?.message}
            </p>
          )}
          {seedPreviewOptions && seedPreviewOptions.length > 0 && (
            <p className="text-xs text-muted-foreground mt-1">
              {seedPreviewOptions.length} option
              {seedPreviewOptions.length !== 1 ? "s" : ""} loaded — see preview
            </p>
          )}
        </div>
      )}

      {/* Empty means no filter (#2628): every selector kind */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <Switch
            id="param-optional"
            checked={chartOptions.optional === true}
            onCheckedChange={(optional) =>
              onChartOptionsChange((prev) => ({
                ...prev,
                optional,
                // Off, it waits again; a switch on later binds null (#2683).
                emptyValue: undefined,
              }))
            }
          />
          <Label htmlFor="param-optional" className="text-sm">
            Empty means no filter
          </Label>
        </div>
        <p className="text-xs text-muted-foreground">
          When empty, widgets run with{" "}
          <code className="bg-muted px-1 rounded">{emptyHint.bound}</code>.
          Write the query as{" "}
          <code className="bg-muted px-1 rounded">{emptyHint.test} OR …</code>
        </p>
      </div>

      {/* Reference hint */}
      {paramWidgetName && (
        <div className="border-t pt-4" data-testid="param-reference-hint">
          <h4 className="text-sm font-medium mb-2">Reference in queries</h4>
          <div className="space-y-1.5 text-xs text-muted-foreground">
            <p>
              Other widgets can use this parameter as:{" "}
              <code className="bg-muted px-1 py-0.5 rounded text-foreground">
                $param_{displayParamName}
              </code>
            </p>
            {paramUIType === "date" &&
              (dateSub === "range" || dateSub === "relative") && (
                <p>
                  Date range sub-parameters:{" "}
                  <code className="bg-muted px-1 py-0.5 rounded text-foreground">
                    $param_{displayParamName}_from
                  </code>
                  ,{" "}
                  <code className="bg-muted px-1 py-0.5 rounded text-foreground">
                    $param_{displayParamName}_to
                  </code>
                </p>
              )}
            {paramUIType === "number-range" && (
              <p>
                Number range sub-parameters:{" "}
                <code className="bg-muted px-1 py-0.5 rounded text-foreground">
                  $param_{displayParamName}_min
                </code>
                ,{" "}
                <code className="bg-muted px-1 py-0.5 rounded text-foreground">
                  $param_{displayParamName}_max
                </code>
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
