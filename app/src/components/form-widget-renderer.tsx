"use client";

import { useConnectionName } from "@/components/connection-names-context";
import React, {
  useState,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
} from "react";
import { useSession } from "next-auth/react";
import { useParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
  ParamSelector,
  ParamMultiSelector,
  DatePickerParameter,
  DateRangeParameter,
  DateRelativePicker,
  NumberRangeSlider,
  ParamLabelScope,
  Button,
  Field,
  type RelativeDatePreset,
} from "@neoboard/components";
import { useParameterValues } from "@/stores/parameter-store";
import { useDashboardStore } from "@/stores/dashboard-store";
import { WIDGET_NOT_FOUND_MESSAGE } from "@/lib/api/widget-not-found";
import { useWriteQueryExecution } from "@/hooks/use-write-query-execution";
import { useSeedQuery } from "@/hooks/use-seed-query";
import { useSavedQueryRef } from "@/hooks/use-saved-query-ref";
import {
  buildSeedExtraParams,
  seedFiltersOnServer,
} from "@/components/parameters/use-seed-query-options";
import { isParamUnset } from "@/lib/parameter/is-param-unset";
import {
  buildFormParams,
  cascade,
  formInitialValues,
  seedFormValues,
  type FormFieldDef,
  type FormSeed,
} from "@/lib/widget/form-field-def";
import { seedQueriesOf } from "@/lib/widget/seed-queries";
import {
  findFieldForColumn,
  REQUIRED_MESSAGE,
  validateFieldValue,
} from "@/lib/widget/form-field-validation";
import {
  DebouncedTextInput,
  type DebouncedTextInputHandle,
} from "./debounced-text-input";

export interface FormWidgetRendererProps {
  connectionId: string;
  /** The form's saved per-card database, where its field options come from. */
  database?: string;
  /** The id the dashboard stores the form under; a submit names it (#1824). */
  widgetId?: string;
  query: string;
  settings?: Record<string, unknown>;
}

const STALE_FORM_MESSAGE =
  "This form changed since this page loaded. Reload to get the current version.";
const UNSAVED_FORM_MESSAGE =
  "Save the dashboard to submit this form with your changes.";

// ─── Per-field input renderer (local state, no global store) ──────────────────

interface FieldInputProps {
  field: FormFieldDef;
  /**
   * The form's label for this field (#1410): `id` goes on the control so the
   * label's htmlFor resolves, and the widget names its control from
   * `labelledBy` instead of rendering the parameter name as a second label.
   */
  label: {
    id: string;
    labelledBy: string;
    describedBy?: string;
    invalid?: boolean;
  };
  value: unknown;
  onChange: (name: string, value: unknown) => void;
  /** The parent field's label, for a cascading field's hints. */
  parentLabel?: string;
  connectionId: string;
  database?: string;
  /** The form's saved id: a saved field seed is sent by reference (#2477). */
  widgetId?: string;
  tenantId?: string;
  // The current local values map, used by cascading-select for parent lookup
  localValues: Record<string, unknown>;
  /** Ref callback for text fields — lets the parent flush the debounce on blur and submit */
  textInputRef?: (handle: DebouncedTextInputHandle | null) => void;
}

function FieldInput({
  field,
  label,
  value,
  onChange,
  parentLabel,
  connectionId,
  database,
  widgetId,
  tenantId,
  localValues,
  textInputRef,
}: Readonly<FieldInputProps>) {
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    if (!field.searchable) return;
    const t = setTimeout(() => setDebouncedSearch(searchTerm), 300);
    return () => clearTimeout(t);
  }, [searchTerm, field.searchable]);

  // A named parent is what makes a field cascading — not its type (#1360).
  const parentValue = field.parentParameterName
    ? String(localValues[field.parentParameterName] ?? "")
    : undefined;

  const parentParams = useMemo(
    () =>
      field.parentParameterName && parentValue
        ? { [`param_${field.parentParameterName}`]: parentValue }
        : {},
    [field.parentParameterName, parentValue],
  );

  const hasStaticOptions =
    field.parameterType === "select" &&
    !!field.staticOptions &&
    field.staticOptions.trim().length > 0;

  const staticOptionsList = useMemo(() => {
    if (!hasStaticOptions) return [];
    return (field.staticOptions ?? "")
      .split(",")
      .map((o) => o.trim())
      .filter((o) => o.length > 0)
      .map((o) => ({ value: o, label: o, rawValue: o }));
  }, [hasStaticOptions, field.staticOptions]);

  const needsSeed =
    (field.parameterType === "select" && !hasStaticOptions) ||
    field.parameterType === "multi-select" ||
    field.parameterType === "cascading-select";

  const cascadingEnabled = !field.parentParameterName || !!parentValue;

  const seedExtraParams = useMemo(
    () =>
      buildSeedExtraParams(
        parentParams,
        field.searchable,
        field.seedQuery,
        debouncedSearch,
      ),
    [parentParams, field.searchable, field.seedQuery, debouncedSearch],
  );

  const savedRef = useSavedQueryRef(
    widgetId,
    { connectionId, database, query: field.seedQuery },
    { fieldId: field.id },
  );
  const {
    options: seedOptions,
    loading,
    fetching,
    error: seedError,
  } = useSeedQuery(
    connectionId,
    field.seedQuery,
    needsSeed && cascadingEnabled,
    seedExtraParams,
    tenantId,
    database,
    { savedRef },
  );

  const options = hasStaticOptions ? staticOptionsList : seedOptions;
  const serverFiltered =
    !hasStaticOptions && seedFiltersOnServer(field.searchable, field.seedQuery);
  // The 300 ms before the request starts counts: no "No options found." yet (#2675).
  const optionsFetching =
    fetching || (serverFiltered && searchTerm !== debouncedSearch);

  // Drop the typed search term when the parent changes, so it can't keep
  // filtering the option set the new parent loads.
  const prevParentValue = useRef(parentValue);
  useEffect(() => {
    if (prevParentValue.current !== parentValue) {
      prevParentValue.current = parentValue;
      setSearchTerm("");
      setDebouncedSearch("");
    }
  }, [parentValue]);

  // Show inline error when a seed query fails (e.g. bad SQL, connection down)
  if (needsSeed && seedError && !loading) {
    return (
      <p className="text-xs text-destructive">
        Failed to load options: {seedError.message}
      </p>
    );
  }

  switch (field.parameterType) {
    case "text": {
      const textValue =
        value !== undefined && value !== null ? String(value) : "";
      return (
        <DebouncedTextInput
          ref={textInputRef}
          {...label}
          required={field.required}
          parameterName={field.parameterName}
          value={textValue}
          onChange={(v) => onChange(field.parameterName, v || undefined)}
          placeholder={field.placeholder}
        />
      );
    }

    // Cascading is the same control with a parent attached — one component,
    // so a cascading form field gets search too (#1360).
    case "select":
    case "cascading-select": {
      const selectValue =
        value !== undefined && value !== null ? String(value) : "";
      return (
        <ParamLabelScope parentLabel={parentLabel}>
          <ParamSelector
            {...label}
            required={field.required}
            parameterName={field.parameterName}
            options={options}
            value={selectValue}
            onChange={(v) => {
              if (!v) {
                onChange(field.parameterName, undefined);
                return;
              }
              const opt = options.find((o) => o.value === v);
              onChange(
                field.parameterName,
                opt?.rawValue !== undefined ? opt.rawValue : v,
              );
            }}
            placeholder={field.placeholder}
            loading={loading}
            fetching={optionsFetching}
            searchable={field.searchable}
            onSearch={field.searchable ? setSearchTerm : undefined}
            serverFiltered={serverFiltered}
            parentValue={parentValue}
            parentParameterName={field.parentParameterName}
          />
        </ParamLabelScope>
      );
    }

    case "multi-select": {
      const rawValues = value;
      const multiValues: string[] = isParamUnset(rawValues)
        ? []
        : [rawValues].flat().map(String);
      return (
        <ParamMultiSelector
          {...label}
          required={field.required}
          parameterName={field.parameterName}
          options={options}
          values={multiValues}
          onChange={(vals) => {
            if (vals.length === 0) {
              onChange(field.parameterName, undefined);
              return;
            }
            const rawVals = vals.map((v) => {
              const opt = options.find((o) => o.value === v);
              return opt?.rawValue !== undefined ? opt.rawValue : v;
            });
            onChange(field.parameterName, rawVals);
          }}
          placeholder={field.placeholder}
          loading={loading}
          fetching={optionsFetching}
          searchable={field.searchable}
          onSearch={field.searchable ? setSearchTerm : undefined}
          serverFiltered={serverFiltered}
        />
      );
    }

    case "date": {
      const dateValue =
        value !== undefined && value !== null ? String(value) : "";
      return (
        <DatePickerParameter
          {...label}
          parameterName={field.parameterName}
          value={dateValue}
          onChange={(v) => onChange(field.parameterName, v || undefined)}
        />
      );
    }

    case "date-range": {
      const rangeEntry = value as { from?: string; to?: string } | undefined;
      const fromVal = rangeEntry?.from ?? "";
      const toVal = rangeEntry?.to ?? "";
      return (
        <DateRangeParameter
          {...label}
          parameterName={field.parameterName}
          from={fromVal}
          to={toVal}
          onChange={(from, to) => {
            if (!from && !to) {
              onChange(field.parameterName, undefined);
              return;
            }
            onChange(field.parameterName, { from, to });
          }}
        />
      );
    }

    case "date-relative": {
      const relValue = value ? (value as RelativeDatePreset | "") : "";
      return (
        <DateRelativePicker
          {...label}
          parameterName={field.parameterName}
          value={relValue}
          onChange={(preset) =>
            onChange(field.parameterName, preset || undefined)
          }
        />
      );
    }

    case "number-range": {
      const rawRange = value;
      const rangeValue: [number, number] | null = Array.isArray(rawRange)
        ? [Number(rawRange[0]), Number(rawRange[1])]
        : null;
      return (
        <NumberRangeSlider
          {...label}
          parameterName={field.parameterName}
          min={field.rangeMin ?? 0}
          max={field.rangeMax ?? 100}
          step={field.rangeStep ?? 1}
          value={rangeValue}
          onChange={(vals) => onChange(field.parameterName, vals)}
          onClear={() => onChange(field.parameterName, undefined)}
          showInputs
        />
      );
    }

    default:
      return null;
  }
}

// ─── Main renderer ────────────────────────────────────────────────────────────

export function FormWidgetRenderer({
  connectionId,
  database,
  widgetId,
  query,
  settings = {},
}: Readonly<FormWidgetRendererProps>) {
  // Plain dependency variables — the React compiler cannot preserve manual
  // memoization keyed on optional-chained member expressions (#975).
  const formFieldsSetting = settings.formFields;
  const chartOptionsSetting = settings.chartOptions;
  const fields = useMemo(
    () => (formFieldsSetting as FormFieldDef[] | undefined) ?? [],
    [formFieldsSetting],
  );
  const chartOptions = useMemo(
    () => (chartOptionsSetting ?? {}) as Record<string, unknown>,
    [chartOptionsSetting],
  );

  const [localValues, setLocalValues] = useState<Record<string, unknown>>({});
  // localValues as of the latest change. A text draft flushed on blur, Enter or
  // submit reaches handleFieldChange before `localValues` re-renders (#1771).
  const localValuesRef = useRef(localValues);
  useEffect(() => {
    localValuesRef.current = localValues;
  }, [localValues]);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  // Errors the database reported for a field (#1409). Kept apart from client
  // validation, which knows nothing of them and would drop them on blur; only
  // editing the field or submitting again clears one.
  const [serverFieldErrors, setServerFieldErrors] = useState<
    Record<string, string>
  >({});
  // The errors and messages as they stood when a press on the form began,
  // shown until its release. A draft committing mid-press (its debounce, or
  // the blur the press causes) clears them, which moves Submit or the next
  // label off the pointer before the mouseup, and the click is lost (#1771).
  const liveMessages = {
    fieldErrors,
    serverFieldErrors,
    successMessage,
    errorMessage,
  };
  const [pressedMessages, setPressedMessages] = useState<
    typeof liveMessages | null
  >(null);
  const messages = pressedMessages ?? liveMessages;
  const holdMessagesForPress = () => {
    setPressedMessages(liveMessages);
    const press = new AbortController();
    const release = () => {
      press.abort();
      setPressedMessages(null);
    };
    window.addEventListener("pointerup", release, { signal: press.signal });
    window.addEventListener("pointercancel", release, { signal: press.signal });
  };
  // Label ids come from useId + the field's index, never from author strings:
  // two forms may share a parameter name, and an id list cannot hold spaces.
  const idPrefix = useId();

  const queryClient = useQueryClient();
  const refreshWidgetIds = useMemo(
    () =>
      ((chartOptions as Record<string, unknown>).refreshWidgetIds as
        string[] | undefined) ?? [],
    [chartOptions],
  );

  const connectionName = useConnectionName(connectionId);
  const { data: session } = useSession();
  const tenantId = session?.user?.tenantId;
  // Dashboards render under /[id] and /[id]/edit; null outside the app router.
  const dashboardId = useParams<{ id?: string }>()?.id;
  // The write runs where the saved dashboard stores this form (#1824), and runs
  // the query saved there (#1831). Edit mode shows the working copy: until it
  // is saved, a form missing from the saved layout, or saved on another
  // connection, database or query, waits for Save.
  const dirty = useDashboardStore((s) => s.hasUnsavedChanges());
  const needsSave = useDashboardStore((s) => {
    if (!widgetId || !s.hasUnsavedChanges()) return false;
    const saved = s.savedLayout?.pages
      .flatMap((p) => p.widgets)
      .find((w) => w.id === widgetId);
    return (
      saved?.connectionId !== connectionId ||
      (saved.database || undefined) !== (database || undefined) ||
      saved.query !== query
    );
  });

  // Seed form fields from external parameters (click-actions, selectors, etc.)
  // Fields the user has manually changed are NOT overwritten by external params.
  const allParams = useParameterValues();
  // As of the latest render: the reset after a submit runs when the write
  // finishes, and a parameter may have changed by then.
  const allParamsRef = useRef(allParams);
  useEffect(() => {
    allParamsRef.current = allParams;
  }, [allParams]);
  const touchedFields = useRef(new Set<string>());

  // Stable key of external param values for fields in this form. JSON, not a
  // template literal: a date range is an object and read "[object Object]" (#2103).
  // An unset parameter has no second entry, so it differs from "" and null.
  const paramSeedKey = JSON.stringify(
    fields.map((f) => {
      const value = allParams[f.parameterName];
      return value === undefined ? [f.parameterName] : [f.parameterName, value];
    }),
  );

  // Sync local values when fields change OR when matching external params change.
  const fieldKey = fields
    .map(
      (f) =>
        `${f.parameterName}:${f.parentParameterName ?? ""}:${f.parameterType}` +
        `:${f.rangeMin ?? ""}:${f.rangeMax ?? ""}`,
    )
    .join(",");
  const lastSeed = useRef<FormSeed>({ fields: [], dashboardValues: {} });
  useEffect(() => {
    // Read and replaced here: the updater below runs later, maybe twice.
    const seen = lastSeed.current;
    const now = { fields, dashboardValues: allParams };
    lastSeed.current = now;
    setLocalValues((prev) =>
      seedFormValues(prev, seen, now, touchedFields.current),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- allParams, fields: fieldKey and paramSeedKey carry each field's name, parent, type, slider bounds and dashboard value, all the seeding reads
  }, [fieldKey, paramSeedKey]);

  const handleFieldChange = useCallback(
    (name: string, value: unknown) => {
      // An emptied field holds nothing of the user's: it follows its dashboard
      // parameter again.
      if (isParamUnset(value)) touchedFields.current.delete(name);
      else touchedFields.current.add(name);
      const change = (values: Record<string, unknown>) =>
        cascade(
          fields,
          values,
          { ...values, [name]: value },
          touchedFields.current,
        );
      localValuesRef.current = change(localValuesRef.current);
      setLocalValues(change);
      setSuccessMessage(null);
      setErrorMessage(null);
      const withoutName = (prev: Record<string, string>) => {
        if (!prev[name]) return prev;
        const next = { ...prev };
        delete next[name];
        return next;
      };
      setFieldErrors(withoutName);
      setServerFieldErrors(withoutName);
    },
    [fields],
  );

  // Refs for text inputs — used to flush pending debounce on blur and submit
  const textInputRefs = useRef(new Map<string, DebouncedTextInputHandle>());

  const flushTextDrafts = useCallback(() => {
    for (const handle of textInputRefs.current.values()) {
      handle.flush();
    }
  }, []);

  const handleFieldBlur = useCallback((field: FormFieldDef) => {
    textInputRefs.current.get(field.parameterName)?.flush();
    const error = validateFieldValue(
      field,
      localValuesRef.current[field.parameterName],
    );
    setFieldErrors((prev) => {
      if (error) {
        if (prev[field.parameterName] === error) return prev;
        return { ...prev, [field.parameterName]: error };
      }
      if (!prev[field.parameterName]) return prev;
      const next = { ...prev };
      delete next[field.parameterName];
      return next;
    });
  }, []);

  const writeQuery = useWriteQueryExecution();

  // Auto-dismiss success message after 5 seconds
  useEffect(() => {
    if (!successMessage) return;
    const timer = setTimeout(() => setSuccessMessage(null), 5000);
    return () => clearTimeout(timer);
  }, [successMessage]);

  const handleSubmit = useCallback(() => {
    // Guard against double-submit while a mutation is in flight
    if (writeQuery.isPending) return;

    // Flush any pending debounced text inputs, then read the values they wrote
    flushTextDrafts();
    const values = localValuesRef.current;

    setSuccessMessage(null);
    setErrorMessage(null);
    setServerFieldErrors({});

    // Validate required + validationType for all fields
    const errors: Record<string, string> = {};
    for (const field of fields) {
      const error = validateFieldValue(field, values[field.parameterName]);
      if (error) {
        errors[field.parameterName] = error;
      }
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setFieldErrors({});
    const params = buildFormParams(fields, values);

    writeQuery.mutate(
      // The stored form's ids, never a database: the route writes where the
      // stored form is saved (#1824).
      { connectionId, query, params, widgetId, dashboardId },
      {
        onSuccess: () => {
          const msg = chartOptions.successMessage as string | undefined;
          setSuccessMessage(msg || "Form submitted successfully");
          if (chartOptions.resetOnSuccess !== false) {
            touchedFields.current.clear();
            // A draft typed while the write was in flight would overwrite the
            // reset, even one that leaves the field's value as it was.
            for (const handle of textInputRefs.current.values()) {
              handle.cancel();
            }
            // lastSeed, not `fields`: a bound may have changed by now too.
            setLocalValues(
              formInitialValues(lastSeed.current.fields, allParamsRef.current),
            );
          }
          // Widget queries are keyed by what they run, never by widget id
          // (#1799): resolve each id to its widget and invalidate the prefix
          // the card's refresh button uses (dashboard-container.tsx).
          const targets = new Set(refreshWidgetIds);
          const widgets = useDashboardStore
            .getState()
            .layout.pages.flatMap((p) => p.widgets)
            .filter((w) => targets.has(w.id));
          for (const w of widgets) {
            void queryClient.invalidateQueries({
              queryKey: [
                "widget-query",
                w.connectionId,
                w.database ?? null,
                w.query,
              ],
            });
            for (const seedQuery of seedQueriesOf(w.settings)) {
              void queryClient.invalidateQueries({
                queryKey: ["param-seed", w.connectionId, seedQuery],
              });
            }
          }
        },
        onError: (err) => {
          // The route names the column a NOT NULL violation hit (#1409); put
          // the error on the field that feeds it when one does.
          const column = (err as { details?: { column?: unknown } }).details
            ?.column;
          const field = findFieldForColumn(
            fields,
            typeof column === "string" ? column : undefined,
          );
          // Only a blank field can be the one the column rejected: a match on
          // a filled field is a name coincidence, and its message would hide
          // the real one.
          const blank =
            field &&
            validateFieldValue(
              { ...field, required: true },
              values[field.parameterName],
            ) === REQUIRED_MESSAGE;
          if (field && blank) {
            setServerFieldErrors({ [field.parameterName]: REQUIRED_MESSAGE });
          } else {
            // The route refuses a changed form with the same 404 as a missing
            // one (#1831), so a page older than a save gets only that; say what
            // to do. The server's refusal stays as it is, nothing new leaks.
            // With unsaved edits the editor's own form is the likelier cause,
            // and a reload would throw those edits away: ask for a save.
            const stale =
              (err as { code?: unknown }).code === "NOT_FOUND" &&
              err.message === WIDGET_NOT_FOUND_MESSAGE;
            // Only "a stale 404 happened" is kept; which message and whether
            // Reload is offered follow the dashboard's state at render.
            setErrorMessage(stale ? STALE_FORM_MESSAGE : err.message);
          }
        },
      },
    );
  }, [
    fields,
    flushTextDrafts,
    connectionId,
    query,
    widgetId,
    dashboardId,
    chartOptions,
    writeQuery,
    refreshWidgetIds,
    queryClient,
  ]);

  const staleShown = messages.errorMessage === STALE_FORM_MESSAGE;

  if (fields.length === 0) {
    return (
      <div className="h-full flex items-center justify-center p-4 text-center">
        <p className="text-sm text-muted-foreground">
          No fields configured. Add fields in the widget editor to build your
          form.
        </p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (needsSave) return;
          handleSubmit();
        }}
        onPointerDown={holdMessagesForPress}
        className="space-y-4 p-4"
      >
        <div className="space-y-4">
          {fields.map((field, index) => {
            const controlId = `${idPrefix}-field-${index}`;
            const error =
              messages.fieldErrors[field.parameterName] ??
              messages.serverFieldErrors[field.parameterName];
            return (
              <div key={field.id} onBlur={() => handleFieldBlur(field)}>
                {/* Every widget is named by aria-labelledby (Field's label id),
                    which also reaches date-relative's group of buttons, where
                    no label `for` can. The error is linked through the label
                    prop's describedBy and invalid. */}
                <Field
                  id={controlId}
                  label={field.label || field.parameterName}
                  optional={!field.required}
                  labelsControl={field.parameterType !== "date-relative"}
                  error={error}
                >
                  <FieldInput
                    field={field}
                    label={{
                      id: controlId,
                      labelledBy: field.required
                        ? `${controlId}-label`
                        : `${controlId}-label ${controlId}-optional`,
                      describedBy: error ? `${controlId}-error` : undefined,
                      invalid: Boolean(error),
                    }}
                    value={localValues[field.parameterName]}
                    onChange={handleFieldChange}
                    parentLabel={
                      fields.find(
                        (f) => f.parameterName === field.parentParameterName,
                      )?.label || undefined
                    }
                    connectionId={connectionId}
                    database={database}
                    widgetId={widgetId}
                    tenantId={tenantId}
                    localValues={localValues}
                    textInputRef={
                      field.parameterType === "text"
                        ? (handle) => {
                            if (handle) {
                              textInputRefs.current.set(
                                field.parameterName,
                                handle,
                              );
                            } else {
                              textInputRefs.current.delete(field.parameterName);
                            }
                          }
                        : undefined
                    }
                  />
                </Field>
              </div>
            );
          })}
        </div>

        {messages.successMessage && (
          <p className="text-sm text-green-600">{messages.successMessage}</p>
        )}
        {needsSave && (
          <output className="block text-sm text-muted-foreground">
            Save the dashboard to submit this form.
          </output>
        )}
        {messages.errorMessage && (
          <p className="text-sm text-destructive">
            {staleShown && dirty ? UNSAVED_FORM_MESSAGE : messages.errorMessage}
          </p>
        )}
        {staleShown && !dirty && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                // Edits made after the error would be lost by a reload.
                if (!useDashboardStore.getState().hasUnsavedChanges()) {
                  globalThis.location.reload();
                }
              }}
            >
              Reload
            </Button>
            <span className="text-xs text-muted-foreground">
              Reloading clears what you typed.
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button
            type="submit"
            // Not on field errors: handleSubmit flushes the drafts, clears the
            // database's errors and validates again, while a draft typed inside
            // the debounce has not cleared its error yet. A disabled Submit would
            // block Enter and the click (#1771).
            disabled={needsSave || writeQuery.isPending}
            className="shrink-0 whitespace-nowrap"
          >
            {writeQuery.isPending
              ? "Submitting…"
              : (chartOptions.submitButtonText as string) || "Submit"}
          </Button>
          {connectionName && (
            <span className="text-xs text-muted-foreground">
              Writes to {connectionName}
            </span>
          )}
        </div>
      </form>
    </div>
  );
}
