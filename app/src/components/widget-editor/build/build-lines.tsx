"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { Button, Input } from "@neoboard/components";
import type { FilterOp, MeasureFn, ValueType } from "@neoboard/connection";
import { typedValueProblem } from "@neoboard/connector-sdk/values";
import {
  defaultRows,
  FILTER_OP_LABELS,
  MAX_FILTER_LINES,
  MAX_LIST_FIELDS,
  fittingSelectors,
  selectorReason,
  sentValue,
  shapesFor,
  type BuildState,
  type FilterDraft,
  type OptionsAnswer,
  type Selector,
  type SortKey,
  type StepAnswer,
} from "@/lib/query-builder/build-state";
import { Choice, type ChoiceOption } from "./choice";
import { ValueBox } from "./value-box";

export interface BuildLinesProps {
  readonly state: BuildState;
  readonly options: OptionsAnswer;
  readonly chartType: string;
  /** Absent where there is no dashboard (the Widget Library). */
  readonly selectors: Selector[] | undefined;
  /** Filters whose value the AI chose; an edited filter is a new one (#2663). */
  readonly guessed?: ReadonlySet<FilterDraft>;
  /** `typing`: a keystroke, which the preview waits out before it runs. */
  readonly onChange: (patch: Partial<BuildState>, typing?: boolean) => void;
}

const FN_WORD: Record<MeasureFn, string> = {
  count: "Count",
  sum: "Sum",
  avg: "Average",
  min: "Smallest",
  max: "Largest",
};

const SHAPE_WORD = {
  fields: "A list of fields",
  measureByGroup: "A measure by a group",
} as const;

const SORT_WORDS: ReadonlyArray<ChoiceOption & { value: SortKey }> = [
  { value: "largest", label: "Largest first" },
  { value: "smallest", label: "Smallest first" },
  { value: "az", label: "Name A to Z" },
  { value: "za", label: "Name Z to A" },
];

/** The entity's name at a step; a repeated entity says which time. */
function stepLabel(path: StepAnswer[], i: number) {
  const name = path[i].displayName || path[i].entity;
  const repeats = path.filter((s) => s.entity === path[i].entity).length > 1;
  return repeats ? `${name} (${i + 1})` : name;
}

const fieldLabel = (path: StepAnswer[], step: number, field: string) => {
  const f = path[step]?.fields.find((x) => x.field === field);
  return `${stepLabel(path, step)} · ${f?.displayName || field}`;
};

function fieldChoices(
  path: StepAnswer[],
  keep: (f: StepAnswer["fields"][number]) => boolean,
): ChoiceOption[] {
  return path.flatMap((s, step) =>
    s.fields.filter(keep).map((f) => ({
      value: JSON.stringify([step, f.field]),
      label: fieldLabel(path, step, f.field),
    })),
  );
}

const parseRef = (v: string) => {
  const [step, field] = JSON.parse(v) as [number, string];
  return { step, field };
};

function measureChoices(options: OptionsAnswer): ChoiceOption[] {
  const { path, steps } = options;
  return path.flatMap((s, step) => {
    const out: ChoiceOption[] = [];
    if (s.count && steps.measures.includes("count")) {
      out.push({
        value: JSON.stringify(["count", step, ""]),
        label: `Count of ${stepLabel(path, step)}`,
      });
    }
    for (const f of s.fields) {
      for (const fn of f.measures) {
        if (!steps.measures.includes(fn)) continue;
        out.push({
          value: JSON.stringify([fn, step, f.field]),
          label: `${FN_WORD[fn]} of ${fieldLabel(path, step, f.field)}`,
        });
      }
    }
    return out;
  });
}

function ShowLine({
  state,
  options,
  chartType,
  onChange,
}: Readonly<
  Pick<BuildLinesProps, "state" | "options" | "chartType" | "onChange">
>) {
  const { path } = options;
  const shapes = shapesFor(chartType, options.steps);
  const m = state.measure;
  const measure = m ? JSON.stringify([m.fn, m.step, m.field]) : "";
  const measureList = (
    <Choice
      label="Measure"
      className="min-w-48"
      value={measure}
      options={measureChoices(options)}
      onChange={(v) => {
        const [fn, step, field] = JSON.parse(v) as [MeasureFn, number, string];
        onChange({ measure: { fn, step, field } });
      }}
    />
  );
  return (
    <>
      {shapes.length > 1 && (
        <Choice
          label="What to show"
          className="min-w-44"
          value={state.shape}
          options={shapes.map((s) => ({
            value: s,
            label: SHAPE_WORD[s as keyof typeof SHAPE_WORD],
          }))}
          onChange={(v) => onChange({ shape: v as BuildState["shape"] })}
        />
      )}
      {state.shape === "path" && <span>The path itself</span>}
      {state.shape === "measure" && measureList}
      {state.shape === "measureByGroup" && (
        <>
          {measureList}
          <span className="text-muted-foreground">by</span>
          <Choice
            label="Group by"
            className="min-w-44"
            value={
              state.group
                ? JSON.stringify([state.group.step, state.group.field])
                : ""
            }
            options={fieldChoices(path, (f) => f.group)}
            onChange={(v) => onChange({ group: parseRef(v) })}
          />
        </>
      )}
      {state.shape === "fields" && (
        <FieldsPick state={state} path={path} onChange={onChange} />
      )}
    </>
  );
}

function FieldsPick({
  state,
  path,
  onChange,
}: Readonly<{
  state: BuildState;
  path: StepAnswer[];
  onChange: BuildLinesProps["onChange"];
}>) {
  const choices = fieldChoices(path, (f) => f.group);
  const set = (i: number, v: string) =>
    onChange({
      fields: state.fields.map((f, j) => (j === i ? parseRef(v) : f)),
    });
  return (
    <>
      {state.fields.map((f, i) => (
        <span
          key={`${f.step}-${f.field}-${i}`}
          className="flex items-center gap-1"
        >
          <Choice
            label={`Field ${i + 1}`}
            className="min-w-40"
            value={JSON.stringify([f.step, f.field])}
            options={choices}
            onChange={(v) => set(i, v)}
          />
          {state.fields.length > 1 && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Remove field ${i + 1}`}
              onClick={() =>
                onChange({ fields: state.fields.filter((_, j) => j !== i) })
              }
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </Button>
          )}
        </span>
      ))}
      {state.fields.length < MAX_LIST_FIELDS && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            const next = choices.find(
              (c) =>
                !state.fields.some(
                  (f) => c.value === JSON.stringify([f.step, f.field]),
                ),
            );
            if (next)
              onChange({ fields: [...state.fields, parseRef(next.value)] });
          }}
        >
          + Add a field
        </Button>
      )}
    </>
  );
}

const WANTS: Record<ValueType, string> = {
  number: "Type a number, with a point for decimals: 7.5",
  text: "Type a text",
  date: "Pick a date",
  boolean: "Pick true or false",
};
const HOW: Partial<Record<ValueType, string>> = {
  text: "Compared exactly, capitals included.",
  date: "Compared by day: the time of day does not count.",
};
const IGNORED = "Until then the chart ignores this filter.";

/** The line under a typed filter: what is missing, or how it is compared. */
function valueHint(type: ValueType, value: string): string {
  const sent = sentValue(type, value);
  const problem = sent ? typedValueProblem(type, sent) : undefined;
  if (sent && !problem) return HOW[type] ?? "";
  // A text is refused for a reason worth saying; the rest say what to type.
  const wants = problem && type === "text" ? `A text ${problem}` : WANTS[type];
  return `${wants}. ${IGNORED}`;
}

/** The line under a selector filter: which selectors fit, and if one is due. */
function selectorHint(
  label: string,
  valueType: ValueType | undefined,
  parameter: string,
  selectors: Selector[] | undefined,
): string {
  if (!selectors) {
    return parameter
      ? ""
      : "There is no dashboard here, so there is no selector to choose.";
  }
  if (parameter && !selectors.some((s) => s.name === parameter)) {
    return `The selector “${parameter}” is no longer on this dashboard. Until you choose another or remove this filter, the chart ignores it.`;
  }
  const { fits } = fittingSelectors(valueType, selectors);
  if (fits.length === 0) {
    return `No selector on this dashboard sends a value ${label} can be compared with.`;
  }
  const reason = selectorReason(label, valueType, selectors);
  return fits.some((s) => s.name === parameter)
    ? reason
    : `${reason} Until you choose one, the chart ignores this filter.`;
}

function FilterRow({
  index,
  filter,
  options,
  selectors,
  guessed,
  onSet,
  onRemove,
}: Readonly<{
  guessed: boolean;
  index: number;
  filter: FilterDraft;
  options: OptionsAnswer;
  selectors: Selector[] | undefined;
  onSet: (next: FilterDraft, typing?: boolean) => void;
  onRemove: () => void;
}>) {
  const { path } = options;
  const field = path[filter.step]?.fields.find((f) => f.field === filter.field);
  const { fits } = fittingSelectors(field?.valueType, selectors);
  const n = index + 1;
  // With no dashboard to list them, the saved parameter is the one option.
  const offered =
    !selectors && filter.parameter
      ? [{ name: filter.parameter, title: filter.parameter, kind: "" }]
      : fits;
  // No value can be typed unless the connector says it can write one.
  const typedType = options.steps.typedValues ? field?.valueType : undefined;
  const selecting = !typedType || !!filter.selector || !!filter.parameter;
  const hint = () => {
    if (!field?.filter) {
      return `The field “${filter.field}” is no longer available to filter on. Until you choose another or remove this filter, the chart ignores it.`;
    }
    return selecting
      ? selectorHint(
          fieldLabel(path, filter.step, filter.field),
          field.valueType,
          filter.parameter,
          selectors,
        )
      : valueHint(typedType, filter.value ?? "");
  };
  const line = filter.field ? hint() : "";
  const guessedId = guessed ? `build-filter-${n}-guessed` : undefined;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <Choice
          label={`Filter ${n} field`}
          className="min-w-36 flex-1"
          value={
            filter.field ? JSON.stringify([filter.step, filter.field]) : ""
          }
          options={fieldChoices(path, (f) => f.filter)}
          onChange={(v) => {
            // A selector that fitted the old field may not fit the new one.
            const ref = parseRef(v);
            const type = path[ref.step]?.fields.find(
              (f) => f.field === ref.field,
            )?.valueType;
            const keep = fittingSelectors(type, selectors).fits.some(
              (s) => s.name === filter.parameter,
            );
            onSet({
              ...filter,
              ...ref,
              parameter: keep ? filter.parameter : "",
              value: undefined,
            });
          }}
        />
        <Choice
          label={`Filter ${n} comparison`}
          className="w-16"
          value={filter.op}
          options={FILTER_OP_LABELS.map(([value, label]) => ({ value, label }))}
          onChange={(v) => onSet({ ...filter, op: v as FilterOp })}
        />
        {/* The value and its remove wrap together, never the X alone. */}
        <div className="flex min-w-56 flex-[2] items-center gap-1">
          <ValueBox
            n={n}
            valueType={typedType}
            filter={filter}
            fits={offered}
            onSet={onSet}
            describedBy={guessedId}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0"
            aria-label={`Remove filter ${n}`}
            onClick={onRemove}
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </Button>
        </div>
      </div>
      {line && <p className="mt-1 text-xs text-muted-foreground">{line}</p>}
      {guessedId && (
        <p
          id={guessedId}
          className="mt-1 text-xs font-medium text-amber-800 dark:text-amber-300"
        >
          Chosen by the AI, check it.
        </p>
      )}
    </div>
  );
}

function WhereLine({
  state,
  options,
  selectors,
  guessed,
  onChange,
}: Readonly<
  Pick<
    BuildLinesProps,
    "state" | "options" | "selectors" | "guessed" | "onChange"
  >
>) {
  if (!options.steps.filter) return null;
  const first = options.path.flatMap((s, step) =>
    s.fields.filter((f) => f.filter).map((f) => ({ step, field: f.field })),
  )[0];
  const add = () =>
    first &&
    onChange({
      filters: [...state.filters, { ...first, op: "=", parameter: "" }],
    });
  const set = (i: number, next: FilterDraft, typing?: boolean) =>
    onChange(
      { filters: state.filters.map((f, j) => (j === i ? next : f)) },
      typing,
    );

  let body;
  // A saved filter is still shown, so that it can be removed.
  const nothingToAdd = !selectors?.length && !options.steps.typedValues;
  if (nothingToAdd && state.filters.length === 0) {
    body = (
      <p className="text-sm text-muted-foreground">
        {selectors
          ? "This dashboard has no selector to filter with. Add a selector widget first."
          : "Filters on this connection follow a dashboard's selector, and there is no dashboard here."}
      </p>
    );
  } else if (state.filters.length === 0) {
    body = (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={add}
        disabled={!first}
      >
        + Add a filter
      </Button>
    );
  } else {
    body = (
      <div className="w-full space-y-2">
        {state.filters.map((f, i) => (
          <FilterRow
            key={`${i}-${f.step}-${f.field}`}
            index={i}
            filter={f}
            options={options}
            selectors={selectors}
            guessed={!!guessed?.has(f)}
            onSet={(next, typing) => set(i, next, typing)}
            onRemove={() =>
              onChange({ filters: state.filters.filter((_, j) => j !== i) })
            }
          />
        ))}
        {state.filters.length < MAX_FILTER_LINES && (
          <Button type="button" variant="ghost" size="sm" onClick={add}>
            + Add a filter
          </Button>
        )}
      </div>
    );
  }
  return <Line name="Where">{body}</Line>;
}

function SortLine({
  state,
  options,
  onChange,
}: Readonly<Pick<BuildLinesProps, "state" | "options" | "onChange">>) {
  const { steps } = options;
  const sorts = state.shape === "measureByGroup" && steps.sort;
  const rows = state.shape !== "measure" && steps.rows;
  if (!sorts && !rows) return null;
  return (
    <Line name="Sort">
      {sorts && (
        <Choice
          label="Sort"
          className="min-w-40"
          value={state.sort}
          options={SORT_WORDS}
          onChange={(v) => onChange({ sort: v as SortKey })}
        />
      )}
      {rows && (
        <RowsInput
          key={state.shape}
          rows={state.rows ?? defaultRows(state.shape)}
          onRows={(n) => onChange({ rows: n })}
        />
      )}
    </Line>
  );
}

function RowsInput({
  rows,
  onRows,
}: Readonly<{ rows: number; onRows: (n: number) => void }>) {
  // Typed text, and the count it was typed for: a count changed from outside
  // (a sentence, #2663) shows itself. Nothing is copied into state on render,
  // where a queued blur could put the old count back.
  const [typed, setTyped] = useState<{ text: string; of: number } | null>(null);
  const text = typed?.of === rows ? typed.text : String(rows);
  return (
    <>
      <Input
        aria-label="Rows"
        inputMode="numeric"
        className="w-20"
        value={text}
        onChange={(e) => {
          const { value } = e.target;
          // The whole input: "1e3" is not 1, and 10001 is not accepted.
          const n = /^\d{1,5}$/.test(value) ? Number(value) : 0;
          const taken = n >= 1 && n <= 10_000;
          setTyped({ text: value, of: taken ? n : rows });
          if (taken) onRows(n);
        }}
        // What was typed but not accepted gives way to the accepted count.
        onBlur={() => setTyped(null)}
      />
      <span className="text-muted-foreground">rows</span>
    </>
  );
}

function Line({
  name,
  children,
}: Readonly<{ name: string; children: React.ReactNode }>) {
  return (
    <div className="flex items-start gap-3">
      <span className="w-12 shrink-0 pt-2 text-sm font-semibold">{name}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-sm">
        {children}
      </div>
    </div>
  );
}

/** Show, Where and Sort: the three short lines above the chart (#2664). */
export function BuildLines({
  state,
  options,
  chartType,
  selectors,
  guessed,
  onChange,
}: BuildLinesProps) {
  return (
    <div className="space-y-3">
      <Line name="Show">
        <ShowLine
          state={state}
          options={options}
          chartType={chartType}
          onChange={onChange}
        />
      </Line>
      <WhereLine
        state={state}
        options={options}
        selectors={selectors}
        guessed={guessed}
        onChange={onChange}
      />
      <SortLine state={state} options={options} onChange={onChange} />
    </div>
  );
}
