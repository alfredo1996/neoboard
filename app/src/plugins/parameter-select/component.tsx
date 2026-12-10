/**
 * Parameter selector widget plugin.
 *
 * Interactive input widget that exposes a dashboard parameter — dropdown,
 * text, date picker, number range, etc. Drives other widgets via the
 * parameter store. No data transform — the parameter-widget-renderer
 * handles its own option fetching.
 */

import { EmptyState, getChartOptions } from "@neoboard/components";
import { ParameterWidgetRenderer } from "@/components/parameter-widget-renderer";
import type { ParameterType } from "@/stores/parameter-store";
import { defineChartPlugin } from "../registry";
import { transformToSelectData } from "./transform";
import { type PluginProps } from "../utils";
import { fieldLookAttrs, parameterSelectSettingsSchema } from "./settings";
import { safeParseSettings } from "@/lib/plugin/safe-parse-settings";

function ParameterSelectPluginComponent({
  settings: raw,
  connectionId,
  widgetId,
  savedWidgetId,
  database,
}: Readonly<PluginProps>) {
  const settings = safeParseSettings(
    parameterSelectSettingsSchema,
    raw,
    "parameter-select",
  );
  if (!settings.parameterName) {
    return (
      <EmptyState
        title="No parameter name"
        description="Configure a parameter name in the widget settings."
        className="py-6"
      />
    );
  }
  return (
    // No padding of its own: the card body already pads (#2357).
    <div className="h-full" {...fieldLookAttrs(settings)}>
      <ParameterWidgetRenderer
        parameterName={settings.parameterName}
        parameterType={settings.parameterType as ParameterType}
        connectionId={connectionId}
        seedQuery={settings.seedQuery}
        database={database}
        parentParameterName={settings.parentParameterName}
        rangeMin={settings.rangeMin}
        rangeMax={settings.rangeMax}
        rangeStep={settings.rangeStep}
        granularity={settings.granularity}
        placeholder={settings.placeholder || undefined}
        searchable={settings.searchable}
        widgetId={widgetId}
        savedWidgetId={savedWidgetId}
      />
    </div>
  );
}

export const parameterSelectPlugin = defineChartPlugin({
  type: "parameter-select",
  label: "Parameter Selector",
  component: ParameterSelectPluginComponent,
  transform: transformToSelectData,
  transformWithMapping: transformToSelectData,
  options: getChartOptions("parameter-select"),
  settingsSchema: parameterSelectSettingsSchema,
  capabilities: {
    supportsClickAction: false,
    supportsStyling: false,
    supportsCardBackground: true,
    isECharts: false,
    requiresQuery: false,
  },
});
