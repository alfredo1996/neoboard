"use client";

import {
  Label,
  TextInputParameter,
  DatePickerParameter,
  DateRangeParameter,
  DateRelativePicker,
  ParamSelector,
  ParamMultiSelector,
  NumberRangeSlider,
} from "@neoboard/components";
import type { ParamUIType, DateSubType } from "./parameter-config-section";
import {
  fieldLookAttrs,
  parameterSelectSettingsSchema,
} from "@/plugins/parameter-select/settings";
import { normalizeParamName } from "@/lib/parameter/normalize-param-name";
import { useCascadeParent } from "@/components/parameters/use-seed-query-options";

const DEFAULT_PREVIEW_OPTIONS = [
  { value: "option-1", label: "Option 1" },
  { value: "option-2", label: "Option 2" },
  { value: "option-3", label: "Option 3" },
];

export interface ParameterPreviewProps {
  paramUIType: ParamUIType;
  dateSub: DateSubType;
  multiSelect: boolean;
  paramWidgetName: string;
  chartOptions: Record<string, unknown>;
  seedPreviewOptions: { value: string; label: string }[] | null;
  seedQueryPending: boolean;
  seedQueryError?: string | null;
  /** Editing a Widget Library template: no dashboard is open (#1951). */
  isLabMode?: boolean;
}

export function ParameterPreview({
  paramUIType,
  dateSub,
  multiSelect,
  paramWidgetName,
  chartOptions,
  seedPreviewOptions,
  seedQueryPending,
  seedQueryError,
  isLabMode = false,
}: ParameterPreviewProps) {
  const parentParameterName =
    (chartOptions.parentParameterName as string) || undefined;
  const previewGranularity = chartOptions.granularity as
    "day" | "month" | "year" | undefined;
  // The value Test Seed Query binds, so the preview opens exactly when the
  // test can run and shows the options it loaded; none in the library (#1951).
  const { parentValue, parentOptionalEmpty } = useCascadeParent(
    isLabMode ? undefined : parentParameterName,
  );
  return (
    <div
      className="h-full flex items-center justify-center p-6"
      data-testid="param-preview"
    >
      <div
        className="w-full max-w-xs space-y-3"
        {...fieldLookAttrs(
          parameterSelectSettingsSchema
            .pick({ fieldFill: true, fieldBorder: true })
            .parse(chartOptions),
        )}
      >
        <Label className="text-xs text-muted-foreground block">
          {paramWidgetName
            ? `$param_${normalizeParamName(paramWidgetName)}`
            : "Parameter preview"}
        </Label>
        {seedQueryError && (
          <p className="text-xs text-destructive">{seedQueryError}</p>
        )}
        {paramUIType === "freetext" && (
          <TextInputParameter
            parameterName={paramWidgetName || "preview"}
            value=""
            onChange={() => {}}
            placeholder={
              (chartOptions.placeholder as string) || "Type a value..."
            }
          />
        )}
        {paramUIType === "date" && dateSub === "single" && (
          <DatePickerParameter
            parameterName={paramWidgetName || "preview"}
            value=""
            granularity={previewGranularity}
            onChange={() => {}}
          />
        )}
        {paramUIType === "date" && dateSub === "range" && (
          <DateRangeParameter
            parameterName={paramWidgetName || "preview"}
            from=""
            to=""
            granularity={previewGranularity}
            onChange={() => {}}
          />
        )}
        {paramUIType === "date" && dateSub === "relative" && (
          <DateRelativePicker
            parameterName={paramWidgetName || "preview"}
            value=""
            onChange={() => {}}
          />
        )}
        {paramUIType === "select" && !multiSelect && (
          <ParamSelector
            parameterName={paramWidgetName || "preview"}
            value=""
            onChange={() => {}}
            options={seedPreviewOptions ?? DEFAULT_PREVIEW_OPTIONS}
            loading={seedQueryPending}
            // Left undefined when unset so the component can show its own
            // "Select <parent> first…" prompt for a cascading config.
            placeholder={(chartOptions.placeholder as string) || undefined}
            // An optional parent left empty is not waited for (#2694).
            parentParameterName={
              parentOptionalEmpty ? undefined : parentParameterName
            }
            parentValue={parentValue}
          />
        )}
        {paramUIType === "select" && multiSelect && (
          <ParamMultiSelector
            parameterName={paramWidgetName || "preview"}
            values={[]}
            onChange={() => {}}
            options={seedPreviewOptions ?? DEFAULT_PREVIEW_OPTIONS}
            loading={seedQueryPending}
            placeholder={(chartOptions.placeholder as string) || "Select..."}
          />
        )}
        {paramUIType === "number-range" &&
          (() => {
            const rawMin = chartOptions.rangeMin;
            const rawMax = chartOptions.rangeMax;
            const rawStep = chartOptions.rangeStep;
            const min = typeof rawMin === "number" ? rawMin : 0;
            // Always keep max > min so the slider renders even when the user
            // hasn't typed bounds yet.
            const maxCandidate = typeof rawMax === "number" ? rawMax : 100;
            const max = maxCandidate > min ? maxCandidate : min + 1;
            const step =
              typeof rawStep === "number" && rawStep > 0 ? rawStep : 1;
            return (
              <NumberRangeSlider
                parameterName={paramWidgetName || "preview"}
                min={min}
                max={max}
                step={step}
                value={null}
                onChange={() => {}}
                onClear={() => {}}
              />
            );
          })()}
      </div>
    </div>
  );
}
