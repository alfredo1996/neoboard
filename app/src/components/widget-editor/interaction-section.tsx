"use client";

import type { ReactNode } from "react";
import type { ClickActionRule } from "@/lib/db/schema";
import { useWidgetEditorStore } from "@/stores/widget-editor-store";
import {
  Button,
  CreatableCombobox,
  SegmentedControl,
  SettingRow,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Alert,
  AlertTitle,
  AlertDescription,
} from "@neoboard/components";
import { Info, Plus, Trash2 } from "lucide-react";
import { randomId } from "@/lib/random-id";
import {
  addItemToList,
  removeItemFromList,
  updateItemInList,
} from "./use-accordion-crud";
import { FieldSelectorInput } from "./field-selector-input";
import { conceptsForField } from "@/lib/ontology/concept-wiring";
import type { WiringTerm } from "@/lib/ontology/concept-wiring";
import type { Concept } from "@/hooks/use-concepts";

export interface InteractionSectionProps {
  clickActionCollisions: { widgetId: string; title: string }[];
  pages: { id: string; title: string }[];
  /** The concepts the creator can see (#2485); none when not loaded. */
  concepts?: readonly Concept[];
  /** The connection's terms, to tell which entity a bare key name is (#2485). */
  terms?: readonly WiringTerm[];
}

type RuleType = ClickActionRule["type"];

const THEN_OPTIONS: { value: RuleType; label: string }[] = [
  { value: "set-parameter", label: "Set parameter" },
  { value: "navigate-to-page", label: "Open page" },
  { value: "set-parameter-and-navigate", label: "Both" },
];

const setsParameter = (t: RuleType) => t !== "navigate-to-page";
const opensPage = (t: RuleType) => t !== "set-parameter";

function tableValue(valueColumn: string | undefined): ReactNode {
  return valueColumn ? (
    <>
      the row&apos;s <b>{valueColumn}</b>
    </>
  ) : (
    "its value"
  );
}

/** Select items cannot be empty, so "no column" needs a name of its own. */
const CLICKED_CELL = "cell";
const COLUMN = "col:";

/** What a click does, in words that follow the rule's inputs (#2406). */
export function ruleSentence(
  rule: ClickActionRule,
  isTable: boolean,
  pageTitle: string | undefined,
): ReactNode {
  const source = rule.parameterMapping?.sourceField;
  const name = rule.parameterMapping?.parameterName;
  const what = isTable ? (
    <>
      a cell in <b>{rule.triggerColumn || "…"}</b>
    </>
  ) : (
    "a mark"
  );
  const set = (
    <>
      sets {name ? <code>$param_{name}</code> : "a parameter"} to{" "}
      {isTable ? (
        tableValue(rule.valueColumn)
      ) : (
        <>its {source ? <b>{source}</b> : "value"}</>
      )}
    </>
  );
  const open = <>opens {pageTitle ? <b>{pageTitle}</b> : "a page"}</>;
  if (rule.type === "set-parameter")
    return (
      <>
        Clicking {what} {set}.
      </>
    );
  if (rule.type === "navigate-to-page")
    return (
      <>
        Clicking {what} {open}.
      </>
    );
  return (
    <>
      Clicking {what} {set} and {open}.
    </>
  );
}

interface RuleGroupProps {
  rule: ClickActionRule;
  index: number;
  isTable: boolean;
  pages: { id: string; title: string }[];
  fields: string[];
  parameterSuggestions: string[];
  concepts: readonly Concept[];
  terms: readonly WiringTerm[];
  connectionId: string;
  onChange: (patch: Partial<ClickActionRule>) => void;
  onDelete: () => void;
}

function RuleGroup({
  rule,
  index,
  isTable,
  pages,
  fields,
  parameterSuggestions,
  concepts,
  terms,
  connectionId,
  onChange,
  onDelete,
}: Readonly<RuleGroupProps>) {
  const n = index + 1;
  // The ontology suggestion follows the column whose value the parameter gets.
  const field =
    (isTable
      ? rule.valueColumn || rule.triggerColumn
      : rule.parameterMapping?.sourceField) ?? "";
  const offered = conceptsForField(concepts, connectionId, field, terms);
  const pageTitle = pages.find((p) => p.id === rule.targetPageId)?.title;
  const mapping = rule.parameterMapping;
  const setMapping = (patch: Partial<NonNullable<typeof mapping>>) =>
    onChange({
      parameterMapping: {
        parameterName: mapping?.parameterName ?? "",
        sourceField: mapping?.sourceField ?? "",
        ...patch,
      },
    });

  return (
    <fieldset
      aria-label={`Rule ${n}`}
      className="grid min-w-0 gap-3 rounded-md border p-3"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="pt-1 text-body text-foreground-2 [&_b]:font-semibold [&_b]:text-foreground [&_code]:text-foreground">
          {ruleSentence(rule, isTable, pageTitle)}
        </p>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onDelete}
          aria-label={`Delete rule ${n}`}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
      {isTable ? (
        <>
          <SettingRow label="Column">
            <FieldSelectorInput
              value={rule.triggerColumn ?? ""}
              onChange={(v) => onChange({ triggerColumn: v })}
              fields={fields}
              label="Column"
              placeholder="Select column..."
            />
          </SettingRow>
          <SettingRow label="Value from">
            {fields.length > 0 ? (
              <Select
                // Columns carry a prefix, so a column called like the
                // sentinel is still a column.
                value={
                  rule.valueColumn
                    ? `${COLUMN}${rule.valueColumn}`
                    : CLICKED_CELL
                }
                onValueChange={(v) =>
                  onChange({
                    valueColumn:
                      v === CLICKED_CELL ? undefined : v.slice(COLUMN.length),
                  })
                }
              >
                <SelectTrigger aria-label="Value from">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={CLICKED_CELL}>Clicked cell</SelectItem>
                  {(rule.valueColumn && !fields.includes(rule.valueColumn)
                    ? [...fields, rule.valueColumn]
                    : fields
                  ).map((f) => (
                    <SelectItem key={f} value={`${COLUMN}${f}`}>
                      {f}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                aria-label="Value from"
                value={rule.valueColumn ?? ""}
                onChange={(e) =>
                  onChange({ valueColumn: e.target.value || undefined })
                }
                placeholder="Clicked cell"
              />
            )}
          </SettingRow>
        </>
      ) : (
        <SettingRow label="Value from">
          <FieldSelectorInput
            value={mapping?.sourceField ?? ""}
            onChange={(v) => setMapping({ sourceField: v })}
            fields={fields}
            label="Value from"
            placeholder="Select field..."
          />
        </SettingRow>
      )}
      <SettingRow label="Then" labelId={`rule-${rule.id}-then`} wraps>
        <SegmentedControl
          aria-labelledby={`rule-${rule.id}-then`}
          value={rule.type}
          onValueChange={(v) => onChange({ type: v as RuleType })}
          options={THEN_OPTIONS}
        />
      </SettingRow>
      {setsParameter(rule.type) && (
        <SettingRow label="Parameter" htmlFor={`rule-${rule.id}-param`}>
          <CreatableCombobox
            id={`rule-${rule.id}-param`}
            className="w-full"
            suggestions={parameterSuggestions}
            value={mapping?.parameterName ?? ""}
            onChange={(v) => setMapping({ parameterName: v })}
            placeholder="name"
          />
        </SettingRow>
      )}
      {setsParameter(rule.type) &&
        offered.map(({ concept: c, entity }) => (
          <Button
            key={c.id}
            type="button"
            variant="secondary"
            size="sm"
            className="h-auto max-w-full justify-self-start whitespace-normal py-1.5 text-left"
            onClick={() => setMapping({ parameterName: c.parameter })}
          >
            Set {c.name} ($param_{c.parameter}) to this {field}
            {entity &&
              ` (${entity}.${field.slice(field.lastIndexOf(".") + 1)})`}
          </Button>
        ))}
      {opensPage(rule.type) && (
        <SettingRow label="Page">
          {pages.length > 0 ? (
            <Select
              value={rule.targetPageId ?? ""}
              onValueChange={(v) => onChange({ targetPageId: v })}
            >
              <SelectTrigger aria-label="Page">
                <SelectValue placeholder="Select a page..." />
              </SelectTrigger>
              <SelectContent>
                {pages.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <p className="text-meta text-muted-foreground">
              Add more pages to the dashboard to enable navigation.
            </p>
          )}
        </SettingRow>
      )}
    </fieldset>
  );
}

/** Behavior → Interaction: what a click on the widget does (#2388, #2406). */
export function InteractionSection({
  clickActionCollisions,
  pages,
  concepts = [],
  terms = [],
}: Readonly<InteractionSectionProps>) {
  const connectionId = useWidgetEditorStore((s) => s.connectionId);
  const clickActionEnabled = useWidgetEditorStore((s) => s.clickActionEnabled);
  const setClickActionEnabled = useWidgetEditorStore(
    (s) => s.setClickActionEnabled,
  );
  const rules = useWidgetEditorStore((s) => s.actionRules);
  const setRules = useWidgetEditorStore((s) => s.setActionRules);
  const chartType = useWidgetEditorStore((s) => s.chartType);
  const availableFields = useWidgetEditorStore((s) => s.availableFields);
  const parameterSuggestions = useWidgetEditorStore(
    (s) => s.parameterSuggestions,
  );
  const isTable = chartType === "table";

  function addRule() {
    setRules(
      addItemToList(rules, () => ({
        id: randomId(),
        type: "set-parameter",
        triggerColumn: isTable ? (availableFields[0] ?? "") : undefined,
        parameterMapping: {
          parameterName: "",
          sourceField: availableFields[0] ?? "",
        },
      })),
    );
  }

  return (
    <>
      <SettingRow
        label="Click action"
        htmlFor="click-action-enabled"
        help="Sets a parameter or opens a page on click."
        compact
      >
        <Switch
          stateLabel
          id="click-action-enabled"
          checked={clickActionEnabled}
          onCheckedChange={setClickActionEnabled}
        />
      </SettingRow>
      {clickActionEnabled && (
        <div className="grid gap-2">
          {rules.map((rule, i) => (
            <RuleGroup
              key={rule.id}
              rule={rule}
              index={i}
              isTable={isTable}
              pages={pages}
              fields={availableFields}
              parameterSuggestions={parameterSuggestions}
              concepts={concepts}
              terms={terms}
              connectionId={connectionId}
              onChange={(patch) =>
                setRules(
                  // An unset valueColumn is undefined, which JSON and the
                  // editor's stableStringify both drop.
                  updateItemInList(rules, rule.id, patch),
                )
              }
              onDelete={() => setRules(removeItemFromList(rules, rule.id))}
            />
          ))}
          <Button
            variant="ghost"
            size="sm"
            onClick={addRule}
            className="h-auto max-w-full justify-self-start whitespace-normal py-1.5 text-left"
          >
            <Plus className="mr-1.5 h-4 w-4" />
            Add rule
          </Button>
        </div>
      )}
      {clickActionEnabled && clickActionCollisions.length > 0 && (
        <Alert
          variant="default"
          className="py-2"
          data-testid="click-action-collision-banner"
        >
          <Info className="h-4 w-4" />
          <AlertTitle className="text-sm">
            Parameter name already in use
          </AlertTitle>
          <AlertDescription className="text-xs">
            {clickActionCollisions.length === 1
              ? `A parameter set here is also set by: ${clickActionCollisions[0].title}.`
              : `Parameters set here are also set by: ${clickActionCollisions.map((c) => c.title).join(", ")}.`}{" "}
            Multiple widgets writing to the same parameter may conflict.
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}
