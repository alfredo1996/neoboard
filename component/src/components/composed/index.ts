// Core Inputs
export { LoadingButton, type LoadingButtonProps } from "./loading-button";
export { PasswordInput, type PasswordInputProps } from "./password-input";
export { CopyButton, type CopyButtonProps } from "./copy-button";
export { ShareRow, type ShareRowProps } from "./share-row";
export { Combobox, type ComboboxProps, type ComboboxOption } from "./combobox";
export {
  CreatableCombobox,
  type CreatableComboboxProps,
} from "./creatable-combobox";
export {
  MultiSelect,
  type MultiSelectProps,
  type MultiSelectOption,
} from "./multi-select";

// Pickers
export {
  DateRangePicker,
  type DateRangePickerProps,
} from "./date-range-picker";

// Dialogs
export { ConfirmDialog, type ConfirmDialogProps } from "./confirm-dialog";

// Feedback & States
export { EmptyState, type EmptyStateProps } from "./empty-state";
export { LoadingOverlay, type LoadingOverlayProps } from "./loading-overlay";

// Data Display
export { TimeAgo, type TimeAgoProps } from "./time-ago";
export { JsonViewer, type JsonViewerProps } from "./json-viewer";
export {
  PropertyPanel,
  propertyRawText,
  type PropertyPanelProps,
  type PropertyValue,
  type PropertyItem,
} from "./property-panel";
export {
  GraphInspector,
  graphInspectorWidth,
  type GraphInspectorProps,
  type InspectorElement,
  type InspectorConnection,
  type InspectorEnd,
} from "./graph-inspector";

// Layout
export {
  WidgetCard,
  type WidgetCardProps,
  type WidgetCardAction,
} from "./widget-card";

// Dashboard
export {
  DashboardGrid,
  type DashboardGridProps,
  type LayoutItem,
} from "./dashboard-grid";
// Tables & Data
export {
  DataGrid,
  type DataGridProps,
  type DataGridColumn,
  type DataGridColumnMeta,
} from "./data-grid";
export {
  DataGridColumnHeader,
  type DataGridColumnHeaderProps,
} from "./data-grid-column-header";
export {
  DataGridFacetedFilter,
  type DataGridFacetedFilterProps,
} from "./data-grid-faceted-filter";

// Chart Config
export {
  ChoiceChips,
  type ChoiceChipsProps,
  type ChoiceChip,
} from "./choice-chips";
export {
  ChartTypePicker,
  type ChartTypePickerProps,
  type ChartTypeOption,
} from "./chart-type-picker";
export {
  FieldPicker,
  type FieldPickerProps,
  type FieldOption,
} from "./field-picker";
export {
  ChartSettingsPanel,
  type ChartSettingsPanelProps,
  type SettingsGroup,
} from "./chart-settings-panel";
export {
  chartOptionGroups,
  cardOptionGroup,
  type ChartOptionGroupsProps,
} from "./chart-options-panel";
export { SettingRow, type SettingRowProps } from "./setting-row";
export {
  getChartOptions,
  getDefaultChartSettings,
  OPTION_GROUPS,
  type ChartOptionDef,
  type OptionGroup,
  type OptionSection,
} from "./chart-options-schema";
export {
  ColorScalePanel,
  type ColorScalePanelProps,
} from "./conditional-format-panel";

// Connection
export {
  DynamicConnectionFields,
  type DynamicConnectionField,
  type DynamicConnectionFieldsProps,
} from "./dynamic-connection-fields";

// Parameter Widgets (pure UI — no store access, no API calls)
export {
  TextInputParameter,
  type TextInputParameterProps,
} from "./parameter-widgets/text-input";
export { ParamLabelScope } from "./parameter-widgets/param-label";
export {
  ParamSelector,
  type ParamSelectorProps,
  type ParamSelectorOption,
} from "./parameter-widgets/param-selector";
export {
  ParamMultiSelector,
  type ParamMultiSelectorProps,
  type ParamMultiSelectorOption,
} from "./parameter-widgets/param-multi-selector";
export {
  DatePickerParameter,
  type DatePickerParameterProps,
} from "./parameter-widgets/date-picker";
export {
  DateRangeParameter,
  type DateRangeParameterProps,
} from "./parameter-widgets/date-range-picker";
export {
  DateRelativePicker,
  type DateRelativePickerProps,
  type RelativeDatePreset,
  type RelativeDateOption,
  RELATIVE_DATE_PRESETS,
} from "./parameter-widgets/date-relative-picker";
export {
  NumberRangeSlider,
  type NumberRangeSliderProps,
} from "./parameter-widgets/number-range-slider";

// Form
export {
  FormWidget,
  type FormWidgetProps,
  type FormFieldDef,
} from "./form-widget";

// Content Widgets
export { MarkdownWidget, type MarkdownWidgetProps } from "./markdown-widget";
export {
  IframeWidget,
  iframeSourceLink,
  type IframeWidgetProps,
} from "./iframe-widget";

// Query
export {
  QueryEditor,
  type QueryEditorProps,
  type QueryEditorHandle,
} from "./query-editor";
export { CodePreview, type CodePreviewProps } from "./code-preview";

// Column Mapping
export {
  ColumnMappingOverlay,
  type ColumnMappingOverlayProps,
  type ColumnMapping,
} from "./column-mapping-overlay";
export {
  CARD_BACKGROUNDS,
  parseCardBackground,
  type CardBackground,
} from "@/lib/card-background";
