"use client";

import { graphClickFields } from "@/plugins/graph/click-payload";
import React, {
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useQueryExecution } from "@/hooks/use-query-execution";
import { useSettledData } from "@/hooks/use-settled-data";
import {
  allReferencedParamsReady,
  useResolvedParameterValues,
} from "@/hooks/use-widget-query";
import type {
  DashboardWidget,
  DashboardLayoutV2,
  WidgetTemplate,
  StylingConfig,
  ClickAction,
} from "@/lib/db/schema";
import type { ConnectionListItem } from "@/hooks/use-connections";
import {
  collectParameterNames,
  findParameterCollisions,
  aggregateClickActionParamNames,
  clickParameterNames,
} from "@/lib/parameter/collect-parameter-names";
import { seedRowToOption } from "@/lib/parameter/seed-option";
import { AlertTriangle, Info, FlaskConical } from "lucide-react";
import {
  useWidgetTemplates,
  useCreateWidgetTemplate,
  useUpdateWidgetTemplate,
} from "@/hooks/use-widget-templates";

import {
  chartOptionGroups,
  cardOptionGroup,
  ChartSettingsPanel,
  getChartOptions,
  getDefaultChartSettings,
  OPTION_GROUPS,
  ColorScalePanel,
  Button,
  Input,
  Alert,
  AlertTitle,
  AlertDescription,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  type OptionGroup,
  type OptionSection,
  type QueryEditorHandle,
  type SettingsGroup,
  ChoiceChips,
} from "@neoboard/components";
import {
  getCompatibleChartTypes,
  connectorMismatch,
  getSelectableChartTypes,
  chartSupportsClickAction,
  chartSupportsStyling,
  chartSupportsCardBackground,
  getChartConfig,
} from "@/lib/plugin/chart-helpers";
import { drawnAs, fittingChartTypes } from "@/lib/plugin/fitting-chart-types";
import { chatWrites } from "@/lib/ai/generate-query";
import { collectSelectors, filterNames } from "@/lib/query-builder/selectors";
import type { ChartType } from "@/lib/plugin/chart-helpers";
import { parseCardBackground } from "@neoboard/components/card-background";
import { cn } from "@/lib/utils";

import {
  ChartTypeSelect,
  ConnectionSelect,
  getChartTypeMeta,
} from "./widget-editor/chart-type-selector";
import { useBuildWidgetForSave } from "./widget-editor/use-widget-save";
import { QueryEditorPanel } from "./widget-editor/query-editor-panel";
import { AskAi } from "./widget-editor/ask-ai";
import { CHAT_ROW_LIMIT, useAskAi } from "./widget-editor/use-ask-ai";
import {
  tooLargeMessage,
  useDescribeAvailable,
} from "@/hooks/use-generate-query";
import { ModelPane, PaneTabs, type PaneView } from "./widget-editor/model-pane";
import { FormFieldsEditor } from "./widget-editor/form-fields-editor";
import { ParameterConfigSection } from "./widget-editor/parameter-config-section";
import { StylingRulesEditor } from "./widget-editor/styling-rules-editor";
import {
  useWidgetEditorStore,
  editorHasEdits,
  editorSnapshot,
} from "@/stores/widget-editor-store";
import { DatabaseSelector } from "./widget-editor/database-selector";
import { TemplateBrowser } from "./widget-editor/template-browser";
import { useAutoPreview } from "./widget-editor/use-auto-preview";
import { CachingSection } from "./widget-editor/caching-section";
import { InteractionSection } from "./widget-editor/interaction-section";
import { ConceptSelectorStart } from "./widget-editor/concept-selector-start";
import { useConcepts } from "@/hooks/use-concepts";
import type { Concept } from "@/hooks/use-concepts";
import { useOntology } from "@/hooks/use-ontology";
import { conceptConnectionIds } from "@/lib/ontology/concept-wiring";
import { RulesSection } from "./widget-editor/rules-section";
import { WriteModeSection } from "./widget-editor/write-mode-section";
import { AfterSubmitRefresh } from "./widget-editor/after-submit-refresh";
import { LabMetadataForm } from "./widget-editor/lab-metadata-form";
import { ModalFooter } from "./widget-editor/modal-footer";
import { WidgetPreviewPanel } from "./widget-editor/widget-preview-panel";
import { useStoppable } from "./widget-editor/use-stoppable";
import { editorLanguageForConnector } from "@/lib/connector/editor-language";
import { useConnectors } from "@/hooks/use-connectors";

export interface WidgetEditorModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "add" | "edit" | "lab-edit" | "lab-create";
  /** Existing widget to edit (required for edit mode) */
  widget?: DashboardWidget;
  /** Template to edit (required for lab-edit mode) */
  template?: WidgetTemplate;
  /** Available connections */
  connections: ConnectionListItem[];
  /** Called with the final widget data on save (add/edit modes) */
  onSave: (widget: DashboardWidget) => void;
  /** Called after a lab-mode save completes successfully */
  onLabSaved?: () => void;
  /** Dashboard layout — used for page list and parameter name suggestions */
  layout?: DashboardLayoutV2;
  /** Template to auto-apply when opening in add mode (from Widget Library "Use in Dashboard") */
  initialTemplate?: WidgetTemplate;
  /** Cached query data from the dashboard — shown as preview immediately without re-running */
  initialPreviewData?: { data: unknown; resultId: string };
  /** Whether the current user has write permission. Controls visibility of the write toggle. */
  canWrite?: boolean;
  /**
   * Called when the user clicks "Save as new template" in the modal footer
   * (#913). Parent is responsible for opening the SaveTemplateDialog with the
   * widget. Only rendered when `mode === "edit"`.
   */
  onSaveAsTemplate?: (widget: DashboardWidget) => void;
  /** It has no Trigger: the opener says where focus goes on close (#2146). */
  onCloseAutoFocus?: () => void;
}

/** A template read as the widget it describes, for the store's loadFromWidget. */
function templateAsWidget(t: WidgetTemplate): DashboardWidget {
  return {
    id: t.id,
    chartType: t.chartType,
    connectionId: t.connectionId ?? "",
    query: t.query,
    settings: t.settings ?? undefined,
  };
}

/** The template's own connection when it is offered, else one of its connector. */
function connectionForTemplate(
  t: WidgetTemplate,
  connections: ConnectionListItem[],
): string {
  if (t.connectionId && connections.some((c) => c.id === t.connectionId)) {
    return t.connectionId;
  }
  return connections.find((c) => c.type === t.connectorType)?.id ?? "";
}

/** Take what the editor holds now as what it opened with. */
function markOpened() {
  useWidgetEditorStore.setState({
    openedWith: editorSnapshot(useWidgetEditorStore.getState()),
  });
}

export function WidgetEditorModal({
  open,
  onOpenChange,
  mode,
  widget,
  template: templateProp,
  connections,
  onSave,
  onLabSaved,
  layout,
  initialTemplate,
  initialPreviewData,
  canWrite = false,
  onSaveAsTemplate,
  onCloseAutoFocus,
}: Readonly<WidgetEditorModalProps>) {
  const isLabMode = mode === "lab-edit" || mode === "lab-create";

  // ── Store-backed state (shared with sub-editors) ───────────────────
  // The store is initialized via loadFromWidget/resetForAdd in a useEffect below.
  const chartType = useWidgetEditorStore((s) => s.chartType);
  const setChartType = useWidgetEditorStore((s) => s.setChartType);
  const typeNotPicked = useWidgetEditorStore((s) => s.typeNotPicked);
  const typeFitted = useWidgetEditorStore((s) => s.typeFitted);
  const connectionId = useWidgetEditorStore((s) => s.connectionId);
  const setConnectionId = useWidgetEditorStore((s) => s.setConnectionId);
  const database = useWidgetEditorStore((s) => s.database);
  const setDatabase = useWidgetEditorStore((s) => s.setDatabase);
  const query = useWidgetEditorStore((s) => s.query);
  const chartOptions = useWidgetEditorStore((s) => s.chartOptions);
  const setChartOptions = useWidgetEditorStore((s) => s.setChartOptions);
  const actionRules = useWidgetEditorStore((s) => s.actionRules);
  const formFields = useWidgetEditorStore((s) => s.formFields);
  const paramUIType = useWidgetEditorStore((s) => s.paramUIType);
  const dateSub = useWidgetEditorStore((s) => s.dateSub);
  const multiSelect = useWidgetEditorStore((s) => s.multiSelect);
  const paramWidgetName = useWidgetEditorStore((s) => s.paramWidgetName);

  // ── Store-backed state (formerly local useState) ──────────────────
  const title = useWidgetEditorStore((s) => s.title);
  const cardBackground = useWidgetEditorStore((s) => s.cardBackground);
  const setCardBackground = useWidgetEditorStore((s) => s.setCardBackground);
  const description = useWidgetEditorStore((s) => s.description);
  const setDescription = useWidgetEditorStore((s) => s.setDescription);
  const setTitle = useWidgetEditorStore((s) => s.setTitle);
  const clickActionEnabled = useWidgetEditorStore((s) => s.clickActionEnabled);
  const setClickActionEnabled = useWidgetEditorStore(
    (s) => s.setClickActionEnabled,
  );
  const parameterName = useWidgetEditorStore((s) => s.parameterName);
  const setStylingEnabled = useWidgetEditorStore((s) => s.setStylingEnabled);
  const colorScales = useWidgetEditorStore((s) => s.colorScales);
  const setColorScales = useWidgetEditorStore((s) => s.setColorScales);
  const dialogStep = useWidgetEditorStore((s) => s.dialogStep);
  const isAddMode =
    mode !== "edit" && mode !== "lab-edit" && mode !== "lab-create";
  const setDialogStep = useWidgetEditorStore((s) => s.setDialogStep);
  const labName = useWidgetEditorStore((s) => s.labName);
  const labDescription = useWidgetEditorStore((s) => s.labDescription);
  const labTagsInput = useWidgetEditorStore((s) => s.labTagsInput);
  const connectorChanged = useWidgetEditorStore((s) => s.connectorChanged);
  const setConnectorChanged = useWidgetEditorStore(
    (s) => s.setConnectorChanged,
  );

  // ── Initialize store when modal opens ────────────────────────────
  // loadFromWidget / resetForAdd sets all store fields from the widget prop.
  // This replaces the old bidirectional sync approach.
  // The section on show lives here, above the panel: the panel unmounts while
  // the styling and action rules screens are open, and a section state inside it
  // would fall back to Data on the way back (#2388).
  const [section, setSection] = useState<OptionSection>("data");
  // #1693 — the right-hand pane shows the model instead of the preview. It is
  // asked for here; whether it shows depends on `showModel` below.
  const [modelRequested, setModelRequested] = useState(false);
  const editorRef = useRef<QueryEditorHandle>(null);
  const changeSection = (next: OptionSection) => {
    setSection(next);
    setModelRequested(false);
  };
  useEffect(() => {
    if (!open) return;
    setSection("data");
    setModelRequested(false);
    const store = useWidgetEditorStore.getState();
    if (mode === "edit" && widget) {
      store.loadFromWidget(widget);
    } else if (mode === "lab-edit" && templateProp) {
      // Every setting the template saved, as Edit Widget loads a widget (#2076).
      store.loadFromWidget(templateAsWidget(templateProp));
      store.setLabName(templateProp.name);
      store.setLabDescription(templateProp.description ?? "");
      store.setLabTagsInput((templateProp.tags ?? []).join(", "));
    } else {
      // add or lab-create
      // "add" mode defaults to bar chart (more useful default than table)
      store.resetForAdd(mode === "add" ? "bar" : "table");
      store.setChartOptions(
        getDefaultChartSettings(useWidgetEditorStore.getState().chartType),
      );
      if (mode === "lab-create") {
        store.setLabName("");
        store.setLabDescription("");
        store.setLabTagsInput("");
      }
    }
    // What the editor opened with, taken once opening has settled (#2054).
    const settled = setTimeout(markOpened, 0);
    return () => {
      clearTimeout(settled);
      // Closed, however: nothing left for the leave guard to hold.
      useWidgetEditorStore.setState({ openedWith: null });
    };
  }, [open, mode, widget, templateProp]);

  // Cmd+S has nothing to save from here (the dashboard's is off under the
  // editor, #2790), and the browser's Save page is not wanted either.
  useEffect(() => {
    if (!open) return;
    const swallow = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
      }
    };
    document.addEventListener("keydown", swallow);
    return () => document.removeEventListener("keydown", swallow);
  }, [open]);

  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // A save can close the editor under the question (run-and-save's shortcut
  // ignores layers): the question goes with it, and is not there on reopen.
  if (!open && confirmDiscard) setConfirmDiscard(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  // Every way out but a save comes through here (#2054): Escape, the close
  // button and a click outside (Radix), and Cancel. With edits since the
  // editor opened, it asks first.
  const requestClose = useCallback(() => {
    if (editorHasEdits(useWidgetEditorStore.getState())) {
      returnFocusRef.current = document.activeElement as HTMLElement | null;
      setConfirmDiscard(true);
    } else {
      onOpenChange(false);
    }
  }, [onOpenChange]);
  // Radix only ever calls this to close the question.
  const closeQuestion = useCallback(() => {
    setConfirmDiscard(false);
    // Radix hands focus back to the question's trigger, and it has none, so
    // focus fell to <body> and typing went nowhere. Put it back.
    const back = returnFocusRef.current;
    returnFocusRef.current = null;
    if (back) setTimeout(() => back.focus(), 0);
  }, []);

  // ── Local-only state (not in store) ────────────────────────────────

  // Build the widget object for saving — shared by handleSave, handleRunAndSave
  // and the lab's save, which builds over the template it edits (#2076).
  const savedWidget = useMemo(
    () =>
      mode === "lab-edit" && templateProp
        ? templateAsWidget(templateProp)
        : widget,
    [mode, templateProp, widget],
  );

  // Lab-mode mutations
  const createTemplate = useCreateWidgetTemplate();
  const updateTemplate = useUpdateWidgetTemplate();
  const previewRef = useRef<HTMLDivElement>(null);
  /** #1374 — when true the editor takes the whole modal body and the preview
   *  is unmounted. Local, not persisted: it's a while-I-type mode, not a
   *  preference. Read `editorMaximized` below, not this, when laying out. */
  const [editorMaximizedRequested, setEditorMaximizedRequested] =
    useState(false);

  // Parameter name suggestions from the dashboard layout
  const parameterSuggestions = useMemo(
    () => (layout ? collectParameterNames(layout) : []),
    [layout],
  );

  const dashboardSelectors = useMemo(() => collectSelectors(layout), [layout]);

  // Derive other widgets from layout for the "After Submit" refresh config.
  // Includes all widgets across all pages except the widget being edited.
  const otherWidgets = useMemo(() => {
    if (!layout) return [];
    return layout.pages
      .flatMap((p) => p.widgets)
      .filter((w) => w.id !== widget?.id)
      .map((w) => ({
        id: w.id,
        title: (w.settings?.title as string) ?? "",
        chartType: w.chartType,
      }));
  }, [layout, widget?.id]);

  // Widgets that already set the same parameter name (collision warning).
  // Use widget?.id ?? "" so new widgets (no id yet) still get collision checks.
  const paramSelectCollisions = useMemo(
    () =>
      layout
        ? findParameterCollisions(layout, widget?.id ?? "", paramWidgetName)
        : [],
    [layout, widget?.id, paramWidgetName],
  );

  const clickActionCollisions = useMemo(() => {
    if (!layout) return [];
    const names = aggregateClickActionParamNames(
      clickActionEnabled,
      parameterName,
      actionRules,
    );
    const all: ReturnType<typeof findParameterCollisions> = [];
    for (const name of names) {
      for (const c of findParameterCollisions(layout, widget?.id ?? "", name)) {
        if (!all.some((x) => x.widgetId === c.widgetId)) all.push(c);
      }
    }
    return all;
  }, [layout, widget?.id, clickActionEnabled, parameterName, actionRules]);

  // Seed query preview options — populated when user clicks "Test Seed Query"
  const seedQueryExecution = useQueryExecution();
  const seedPreviewOptions = useMemo(() => {
    if (!seedQueryExecution.data?.data) return null;
    const rows = seedQueryExecution.data.data;
    // The dashboard selector's own mapping, so the preview cannot drift (#2104).
    return Array.isArray(rows) ? rows.map(seedRowToOption) : [];
  }, [seedQueryExecution.data]);
  // The options also type the saved Default value (#2158).
  const buildWidgetForSave = useBuildWidgetForSave(
    savedWidget,
    layout,
    seedPreviewOptions,
  );

  const previewQuery = useQueryExecution();
  // A re-run (the debounced auto-preview) blanks `data` until it settles;
  // the column pickers read the last settled result so they don't unmount
  // under an open dropdown.
  const settledPreview = useSettledData(previewQuery);
  const stoppable = useStoppable(
    previewQuery.isPending,
    previewQuery.submittedAt,
  );
  const allParamValues = useResolvedParameterValues();
  // Query references $param_x tokens that aren't all bound — the preview shows
  // a waiting state instead of running the literal token and erroring (#1055).
  const previewWaitingForParams = !allReferencedParamsReady(
    query,
    allParamValues,
  );

  // Derive the selected connection object so we can read its type
  const selectedConnection = useMemo(
    () => connections.find((c) => c.id === connectionId) ?? null,
    [connections, connectionId],
  );

  // A connection with per-card databases off ignores a stored one (#2665).
  const effectiveDatabase = selectedConnection?.allowPerCardDb ? database : "";

  // Template picker — only used in add mode
  const selectedConnectorType = selectedConnection?.type ?? undefined;
  const { data: templates, isLoading: templatesLoading } = useWidgetTemplates(
    mode === "add" && dialogStep === "templates"
      ? { connectorType: selectedConnectorType }
      : undefined,
  );

  // The whole template, styling rules, click action included
  // (#2076), on the connection already chosen or one the template can use.
  function applyTemplate(t: WidgetTemplate) {
    const current = useWidgetEditorStore.getState();
    current.loadFromWidget({
      ...templateAsWidget(t),
      connectionId:
        current.connectionId || connectionForTemplate(t, connections),
      database: current.database,
      allowWrites: current.allowWrites,
      templateId: t.id,
      // API returns dates as ISO strings (JSON serialization), not Date objects
      templateSyncedAt: t.updatedAt
        ? String(t.updatedAt)
        : new Date().toISOString(),
    });
  }
  // Drive the editor language from the connector's declared queryLanguage
  // (#1120) rather than its type; unknown / no connector → plain text.
  const { data: connectors } = useConnectors();
  const editorLanguage = editorLanguageForConnector(
    connectors,
    selectedConnection?.type,
  );

  // Chart types offered in the picker — excludes disabled types (#1158) and
  // keeps the widget's current (possibly legacy) type visible for editing.
  // Logic lives in the unit-tested getSelectableChartTypes helper.
  // A descriptor that has not loaded yet is NOT "no connection selected": that
  // would offer every chart, graph included, and a graph picked in that window
  // survives as the widget's current type once the descriptor arrives. With a
  // connection in hand, fall back to a bare type — no declared capability, so
  // nothing capability-gated is offered until the real answer lands.
  const descriptorFor = useCallback(
    (type: string | undefined) =>
      type ? (connectors?.find((c) => c.type === type) ?? { type }) : undefined,
    [connectors],
  );

  // Which charts a connection can feed is the CONNECTOR's answer (#1902), so
  // the picker reads its descriptor rather than its type.
  const compatibleChartTypes = useMemo(
    () =>
      getSelectableChartTypes(
        descriptorFor(selectedConnection?.type),
        chartType,
      ) as ChartType[],
    [descriptorFor, selectedConnection, chartType],
  );

  // An existing widget's type its connection cannot feed (#2137). Only a loaded
  // descriptor can say so: descriptorFor's bare fallback would warn meanwhile.
  const chartMismatch = connectorMismatch(
    chartType,
    connectors?.find((c) => c.type === selectedConnection?.type),
  );

  // Unified connection-change handler for both add and edit modes.
  const handleConnectionChange = useCallback(
    (newId: string) => {
      const prevConnection = connections.find((c) => c.id === connectionId);
      setConnectionId(newId);
      if (mode === "edit") {
        setConnectorChanged(newId !== (widget?.connectionId ?? ""));
      }
      const newConnection = connections.find((c) => c.id === newId);
      if (newConnection) {
        // Clear query state when switching between different connection types
        // (to a connector with a different query language), since the query
        // would not run there.
        if (prevConnection && prevConnection.type !== newConnection.type) {
          useWidgetEditorStore.getState().clearQueryState();
        }
        const compatible = getCompatibleChartTypes(
          descriptorFor(newConnection.type),
        );
        if (!compatible.includes(chartType as ChartType)) {
          setChartType("table");
          setChartOptions(getDefaultChartSettings("table"));
        }
      }
    },
    [
      connections,
      descriptorFor,
      connectionId,
      chartType,
      mode,
      widget?.connectionId,
    ],
  );

  const handleChartTypeChange = useCallback(
    (t: string) => {
      setChartType(t);
      // Here and not in an effect on chartType: loading a widget or template
      // changes the chart type too, and must keep its saved options (#2076).
      setChartOptions(getDefaultChartSettings(t));
      // Auto-disable click action when switching to an unsupported type
      if (!chartSupportsClickAction(t)) {
        setClickActionEnabled(false);
      }
      // Auto-disable styling when switching to an unsupported type
      if (!chartSupportsStyling(t)) {
        setStylingEnabled(false);
      }
    },
    [setChartType, setChartOptions, setClickActionEnabled, setStylingEnabled],
  );

  // ── The types the result can feed (#2847) ───────────────────────────
  const fitsFor = useCallback(
    (rows: unknown) =>
      fittingChartTypes(rows, getChartConfig, compatibleChartTypes),
    [compatibleChartTypes],
  );
  // Until the person picks a type, each result sets the best one.
  const followResult = useCallback(
    (rows: unknown) => {
      const s = useWidgetEditorStore.getState();
      // No query: a result left from the widget edited before this one. The
      // chat's own query keeps the type its answer was given (#2845).
      if (!s.typeNotPicked || !s.query.trim() || s.query === s.aiQuery) return;
      const [best] = fitsFor(rows);
      if (!best) return;
      // Not setChartType: it switches off click action and styling, which a
      // type that cannot take them already leaves out, and they must be there
      // when the type follows back.
      useWidgetEditorStore.setState({
        typeFitted: true,
        ...(best !== s.chartType && {
          chartType: best,
          chartOptions: getDefaultChartSettings(best),
        }),
      });
    },
    [fitsFor],
  );
  const pickChartType = useCallback(
    (t: string) => {
      const s = useWidgetEditorStore.getState();
      s.markTypePicked();
      // The type already drawn keeps its Style options.
      if (t !== s.chartType) handleChartTypeChange(t);
    },
    [handleChartTypeChange],
  );

  // Reset local query execution state.
  // All field initialization is handled by the store initialization effect above.
  useEffect(() => {
    if (open) {
      seedQueryExecution.reset();
      previewQuery.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- previewQuery, seedQueryExecution: new objects every render, so listing them would reset a running preview on every render; only their reset() is used, which is stable
  }, [open, mode, widget, templateProp]);

  // Auto-apply a template when opening in add mode with initialTemplate (Widget Library → Dashboard flow)
  const initialTemplateAppliedRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (
      open &&
      mode === "add" &&
      initialTemplate &&
      initialTemplateAppliedRef.current !== initialTemplate.id
    ) {
      initialTemplateAppliedRef.current = initialTemplate.id;
      // Use setTimeout to ensure the add-mode reset runs first
      setTimeout(() => {
        // The template is what the editor opened with, not an edit (#2085),
        // unless the user already edited: the connection, database and write
        // switch they picked survive the template, and still count.
        const before = useWidgetEditorStore.getState();
        const untouched = editorSnapshot(before) === before.openedWith;
        applyTemplate(initialTemplate);
        if (untouched) markOpened();
      }, 0);
    }
    if (!open) initialTemplateAppliedRef.current = undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- applyTemplate: a new function every render, and initialTemplateAppliedRef applies a template once anyway. The `connections` it reads are the loaded ones: the workspace keeps the editor closed until they are there or their request has failed
  }, [open, mode, initialTemplate]);

  // Build styling config from the store
  const buildStylingConfig = useCallback(
    (): StylingConfig | undefined =>
      useWidgetEditorStore.getState().buildStylingConfig(),
    [],
  );

  const buildClickAction = useCallback(
    (): ClickAction | undefined =>
      useWidgetEditorStore.getState().buildClickAction(layout),
    [layout],
  );

  const { handlePreview, saveStatus, buildRunInput, adoptRun } = useAutoPreview(
    {
      open,
      mode,
      connectionId,
      // A library template stores no database, so its preview runs on the default.
      database: isLabMode ? undefined : database,
      query,
      chartType,
      allParamValues,
      initialPreviewData,
      initialPreviewQuery: widget?.query,
      initialPreviewDatabase: widget?.database,
      previewQuery,
      buildWidgetForSave,
      onSave,
      onOpenChange,
      onResult: followResult,
    },
  );

  // ── The chat (#2845) ────────────────────────────────────────────────
  const askView = useWidgetEditorStore((s) => s.askView);
  const setAskView = useWidgetEditorStore((s) => s.setAskView);
  const chatFilters = useMemo(
    () => [...filterNames(dashboardSelectors), ...clickParameterNames(layout)],
    [dashboardSelectors, layout],
  );
  const chat = useAskAi({
    open,
    connectionId,
    database: effectiveDatabase,
    filters: chatFilters,
    paramValues: allParamValues,
    feedable: compatibleChartTypes,
    buildRunInput,
    adoptRun,
  });
  // With only the chat's query out, the preview's Stop is the chat's (#2845).
  const stopsChat = chat.running && !previewQuery.isPending;
  // The preview shows the newer of its own run and the chat's: a query the
  // chat's run was refused leaves the chart on screen.
  const chatShown =
    chat.result && chat.result.at > (previewQuery.submittedAt || 0)
      ? chat.result
      : undefined;
  const resultData =
    chatShown?.data ?? settledPreview?.data ?? initialPreviewData?.data;
  const fits = useMemo(
    () => (previewQuery.isError && !chatShown ? [] : fitsFor(resultData)),
    [fitsFor, resultData, previewQuery.isError, chatShown],
  );
  // Before paint, so the preview never draws the new rows as the old type.
  // Also when a query comes back: its result may have landed while the editor
  // was empty, and retyping it does not run it again.
  const queryEmpty = !query.trim();
  useLayoutEffect(() => {
    followResult(resultData);
  }, [followResult, resultData, queryEmpty]);

  // Derive available fields from preview query results
  const availableFields = useMemo(() => {
    const src = resultData;
    if (!src) return [];
    // A graph click carries node properties, not result columns (#2526).
    if (chartType === "graph") return graphClickFields(src);
    if (
      Array.isArray(src) &&
      src.length > 0 &&
      typeof src[0] === "object" &&
      src[0] !== null
    ) {
      return Object.keys(src[0] as Record<string, unknown>);
    }
    return [];
  }, [resultData, chartType]);

  // Push derived data to the store so sub-editors can access it via selectors.
  // These are computed in the modal but not directly settable by sub-editors.
  useLayoutEffect(() => {
    useWidgetEditorStore.setState({ availableFields });
  }, [availableFields]);
  useLayoutEffect(() => {
    useWidgetEditorStore.setState({ parameterSuggestions });
  }, [parameterSuggestions]);

  // The concepts this creator can see: wiring offers them, nothing is stored
  // of them but plain parameter names (#2485).
  const { data: concepts } = useConcepts({ live: false });
  const { data: ontology } = useOntology(connectionId);
  // A new selector named for a concept lists only the connections that concept
  // is mapped on; no options query is written from it (#2485). Only that start
  // reads each connection's structure, to drop one whose side is gone (#2556).
  const isNewEditor = mode === "add" || mode === "lab-create";
  const { data: startConcepts } = useConcepts({
    live: true,
    enabled: isNewEditor && chartType === "parameter-select",
  });
  // ponytail: until the live read resolves (or if it fails) the start shows the
  // cached list, so a click in that window can still pick a gone connection.
  const startList = (startConcepts ?? concepts ?? []).filter(
    (c) => conceptConnectionIds(c).length > 0,
  );
  const pickedConcept = isNewEditor
    ? startList.find((c) => c.parameter === paramWidgetName)
    : undefined;
  const pickConcept = (c: Concept) => {
    const ids = conceptConnectionIds(c);
    if (ids.length > 0 && !ids.includes(connectionId)) {
      handleConnectionChange(ids[0]);
    }
  };
  const isParamSelect = chartType === "parameter-select";
  const isForm = chartType === "form";
  const isMarkdown = chartType === "markdown";
  const isIframe = chartType === "iframe";
  /** True for widget types that don't need a query or connection. */
  const isContentOnly = isMarkdown || isIframe;

  /** #1374 — the maximize toggle lives in the query editor's header, and these
   *  widget types don't render one. Honouring the request anyway would strand
   *  the user in a one-column layout with no preview and no way back. */
  // With no provider saved, nothing AI is shown (#2845).
  const { data: aiSaved } = useDescribeAvailable(
    open && !isParamSelect && !isContentOnly && !isForm,
  );
  const aiOn = !!aiSaved && !isForm;
  const asking = aiOn && askView === "ask";
  const editorMaximized =
    editorMaximizedRequested && !isParamSelect && !isContentOnly && !asking;

  const blockedReason = () => {
    if (!connectionId) return "Choose a connection first.";
    if (effectiveDatabase) {
      return `The AI reads the Model of the connection’s default database, and this widget runs on “${effectiveDatabase}”. Clear Database to ask, or write the query yourself.`;
    }
    if (!chatWrites(chartType as ChartType)) {
      const { label } = getChartTypeMeta(chartType as ChartType);
      return `The AI cannot write a query for this chart type (${label}) yet. Write the query yourself, or pick another chart type.`;
    }
    // The server says whether this Model is too large to send.
    const terms = ontology?.tooLargeTerms;
    return terms ? tooLargeMessage(terms) : undefined;
  };
  // "Drawn as" stands for the last reply while its query is the editor's.
  const lastReply = chat.turns.at(-1)?.reply;
  // The same for Summarise (#2852): its rows are those the reply drew.
  const current =
    lastReply?.kind === "drawn" &&
    lastReply.rows > 0 &&
    query === lastReply.query
      ? lastReply
      : undefined;
  const drawn = current
    ? drawnAs(resultData, current.chart, getChartConfig, compatibleChartTypes)
    : [];
  // The chart goes back with the query: its own run, shown again.
  function restoreQuery(id: number) {
    useWidgetEditorStore.getState().restoreChatQuery(id);
    chat.clearResult();
    const input = buildRunInput(useWidgetEditorStore.getState().query);
    if (!input) return;
    adoptRun(input);
    // The chat's row cap, as the answer it replaces ran.
    previewQuery.mutate({ ...input, rowLimit: CHAT_ROW_LIMIT });
  }
  const askAi = aiOn ? (
    <AskAi
      models={chat.models}
      model={chat.model}
      onPickModel={chat.pickModel}
      summaries={chat.summaries}
      // A database override has no Model, and the server refuses it.
      canSummarise={!!current && !effectiveDatabase}
      onSummarise={chat.summarise}
      turns={chat.turns}
      hasQuery={!!query.trim()}
      blocked={blockedReason()}
      drawn={drawn}
      chartType={chartType}
      // Under the Library's template fields: bring the chat into view.
      reveal={isLabMode && !!connectionId}
      onSend={chat.ask}
      onStop={chat.stop}
      onAskAgain={chat.askAgain}
      onEdit={(id, text) =>
        useWidgetEditorStore.getState().editChatQuery(id, text)
      }
      onRestore={restoreQuery}
      onPickType={pickChartType}
    />
  ) : undefined;

  /** #1693 — the model pane needs a connection, the Data section and a split. */
  const canBrowseModel =
    !isContentOnly &&
    !isParamSelect &&
    section === "data" &&
    !!connectionId &&
    !editorMaximized;
  const showModel = canBrowseModel && modelRequested;
  const runPreview = () => {
    setModelRequested(false);
    handlePreview();
  };
  const paneTabs = canBrowseModel ? (
    <PaneTabs
      active={showModel ? "model" : "preview"}
      onSelect={(view: PaneView) => setModelRequested(view === "model")}
    />
  ) : undefined;

  function handleSave() {
    const widgetToSave = buildWidgetForSave();
    onSave(widgetToSave);
    onOpenChange(false);
  }

  const [labError, setLabError] = useState<string | null>(null);

  async function handleLabSave() {
    if (!labName.trim()) return;
    setLabError(null);

    const selectedConn = connections.find((c) => c.id === connectionId);
    // No connection means no connector, and the template says so rather than
    // claiming one (#1900). A connector-less template is offered everywhere.
    const connectorType = selectedConn?.type;

    const tags = labTagsInput
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    const templateData = {
      name: labName.trim(),
      description: labDescription.trim() || undefined,
      tags: tags.length > 0 ? tags : undefined,
      chartType,
      connectorType,
      connectionId: isContentOnly ? undefined : connectionId || undefined,
      query: isContentOnly ? "" : query,
      settings: {
        // As Edit Widget saves a widget's: what the lab does not show stays as
        // saved, and what it shows saves as edited (#2076). A template keeps
        // no query history of its own.
        ...buildWidgetForSave().settings,
        queryHistory: templateProp?.settings?.queryHistory,
      },
    };

    try {
      if (mode === "lab-edit" && templateProp) {
        await updateTemplate.mutateAsync({
          id: templateProp.id,
          ...templateData,
        });
      } else {
        await createTemplate.mutateAsync(templateData);
      }
      onLabSaved?.();
      onOpenChange(false);
    } catch (err) {
      setLabError(
        err instanceof Error ? err.message : "Failed to save template",
      );
    }
  }

  const labSaving = createTemplate.isPending || updateTemplate.isPending;

  // Footer "Save as new template" handler (#913). Uses the *current*
  // editor state (buildWidgetForSave) so unsaved edits in the open modal
  // are captured in the template payload, not the last-saved widget.
  const handleSaveAsTemplate = useCallback(() => {
    if (!onSaveAsTemplate) return;
    const current = buildWidgetForSave();
    onOpenChange(false);
    onSaveAsTemplate(current);
  }, [onSaveAsTemplate, buildWidgetForSave, onOpenChange]);

  // ── The editor's groups (#2388) ─────────────────────────────────────
  // Each group says which section it belongs to by its name (OPTION_GROUPS);
  // the panel puts them in the fixed order, joins the ones with one name and
  // hides a section with nothing in it.
  const hasQuery = !isContentOnly && !isParamSelect;
  const hasCaching = hasQuery && !isForm;
  const canTint = chartSupportsCardBackground(chartType);
  const hasConnection =
    !isContentOnly && (!isParamSelect || paramUIType === "select");
  // Caching is drawn below as one choice; a relative-date filter has no field
  // to fill or outline (#2368).
  const hiddenOptionGroups: OptionGroup[] = [
    "Caching",
    ...(isParamSelect && paramUIType === "date" && dateSub === "relative"
      ? (["Field"] as OptionGroup[])
      : []),
  ];
  const styleOptionCount = getChartOptions(chartType).filter(
    (o) => OPTION_GROUPS[o.category] === "style",
  ).length;
  const connectionRows = hasConnection && (
    <>
      {chartMismatch && (
        <Alert variant="default" className="py-2">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle className="text-sm">Incompatible connection</AlertTitle>
          <AlertDescription className="text-xs">
            {chartMismatch} Pick another connection or chart type.
          </AlertDescription>
        </Alert>
      )}
      <ConnectionSelect
        connectionId={connectionId}
        onConnectionChange={handleConnectionChange}
        connections={
          isParamSelect && pickedConcept
            ? connections.filter((c) =>
                conceptConnectionIds(pickedConcept).includes(c.id),
              )
            : connections
        }
      />
      {/* Per-card database selector. A selector's option list loads from it
          too (#1824). A template stores no database, so the library has none (#1813). */}
      {!isLabMode && selectedConnection?.allowPerCardDb && connectionId && (
        <DatabaseSelector
          connectionId={connectionId}
          database={database}
          onDatabaseChange={setDatabase}
        />
      )}
    </>
  );
  const settingsGroups: SettingsGroup[] = [
    ...(isLabMode
      ? [{ name: "Template" as const, render: () => <LabMetadataForm /> }]
      : []),
    ...(isParamSelect
      ? [
          {
            name: "Filter" as const,
            render: () => (
              <>
                {isNewEditor && (
                  <ConceptSelectorStart
                    concepts={startList}
                    onPick={pickConcept}
                  />
                )}
                <ParameterConfigSection
                  seedQueryExecution={seedQueryExecution}
                  seedPreviewOptions={seedPreviewOptions}
                  isLabMode={isLabMode}
                  connectionSlot={connectionRows}
                  editorLanguage={editorLanguage}
                />
                {paramSelectCollisions.length > 0 && (
                  <Alert
                    variant="default"
                    className="py-2"
                    data-testid="param-collision-banner"
                  >
                    <Info className="h-4 w-4" />
                    <AlertTitle className="text-sm">
                      Parameter name already in use
                    </AlertTitle>
                    <AlertDescription className="text-xs">
                      {paramSelectCollisions.length === 1
                        ? `"${paramWidgetName}" is also set by: ${paramSelectCollisions[0].title}.`
                        : `"${paramWidgetName}" is also set by: ${paramSelectCollisions.map((c) => c.title).join(", ")}.`}{" "}
                      Multiple widgets writing to the same parameter may
                      conflict.
                    </AlertDescription>
                  </Alert>
                )}
              </>
            ),
          },
        ]
      : []),
    ...(hasQuery
      ? [
          {
            name: "Query" as const,
            // The chat's conversation takes what the pane has left.
            fill: asking,
            render: () => (
              <>
                {/* Connector-changed warning */}
                {connectorChanged && (
                  <Alert variant="default" className="py-2">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle className="text-sm">
                      Connector changed
                    </AlertTitle>
                    <AlertDescription className="text-xs">
                      Switching connectors may make the existing query invalid.
                      Review the query before saving.
                    </AlertDescription>
                  </Alert>
                )}
                {connectionRows}
                {hasQuery && (
                  <QueryEditorPanel
                    onRun={isForm ? undefined : runPreview}
                    ask={askAi}
                    editorRef={editorRef}
                    onOpenModel={() => {
                      setEditorMaximizedRequested(false);
                      setModelRequested(true);
                    }}
                    modelShown={showModel}
                    editorLanguage={editorLanguage}
                    database={effectiveDatabase}
                    running={previewQuery.isPending}
                    onStop={previewQuery.stop}
                    stoppable={stoppable}
                    maximized={editorMaximized}
                    onToggleMaximized={() =>
                      setEditorMaximizedRequested((m) => !m)
                    }
                  />
                )}
                {/* On Ask AI the reply's "Drawn as" stands in its place. */}
                {!isForm && !asking && (
                  <ChoiceChips
                    label="Fits this result"
                    options={fits.map((type) => {
                      const { label, Icon } = getChartTypeMeta(type);
                      return { value: type, label, icon: Icon };
                    })}
                    value={chartType}
                    onChange={pickChartType}
                  />
                )}
              </>
            ),
          },
        ]
      : []),
    ...(isForm
      ? [
          {
            name: "Fields" as const,
            render: () => <FormFieldsEditor editorLanguage={editorLanguage} />,
          },
        ]
      : []),
    // Not a chart option: the fill and the info text are on the widget's
    // settings, beside the title (#2394).
    cardOptionGroup({
      canTint,
      settings: { cardBackground, description },
      onChange: (key, value) => {
        if (key === "cardBackground")
          setCardBackground(parseCardBackground(value));
        else setDescription(typeof value === "string" ? value : "");
      },
    }),
    ...chartOptionGroups({
      chartType,
      settings: chartOptions,
      onSettingsChange: setChartOptions,
      columns: availableFields,
      hiddenCategories: hiddenOptionGroups,
    }),
    ...(chartType === "table"
      ? [
          {
            name: "Color" as const,
            named: true,
            render: () => {
              if (availableFields.length === 0) {
                return (
                  <p className="text-xs italic text-muted-foreground">
                    Run a preview query to configure color scales.
                  </p>
                );
              }
              return (
                <ColorScalePanel
                  columns={availableFields}
                  colorScales={colorScales}
                  onColorScalesChange={setColorScales}
                />
              );
            },
          },
        ]
      : []),
    ...(!isParamSelect && !isForm && chartSupportsStyling(chartType)
      ? [
          {
            name: "Rules" as const,
            named: true,
            render: () => <RulesSection />,
          },
        ]
      : []),
    ...(hasCaching
      ? [{ name: "Caching" as const, render: () => <CachingSection /> }]
      : []),
    ...(!isParamSelect && !isForm && chartSupportsClickAction(chartType)
      ? [
          {
            name: "Interaction" as const,
            render: () => (
              <InteractionSection
                clickActionCollisions={clickActionCollisions}
                concepts={concepts}
                terms={ontology?.terms}
                pages={(layout?.pages ?? []).map((p) => ({
                  id: p.id,
                  title: p.title,
                }))}
              />
            ),
          },
        ]
      : []),
    ...(canWrite && !isLabMode && hasCaching
      ? [{ name: "Write mode" as const, render: () => <WriteModeSection /> }]
      : []),
    ...(isForm
      ? [
          {
            name: "After submit" as const,
            render: () => (
              <AfterSubmitRefresh otherWidgets={otherWidgets ?? []} />
            ),
          },
        ]
      : []),
  ];

  return (
    // Radix only ever changes `open` here to close it: nothing inside opens it.
    <Dialog open={open} onOpenChange={requestClose}>
      <ConfirmDialog
        open={confirmDiscard}
        onOpenChange={closeQuestion}
        action="Discard"
        object="changes"
        name="your changes"
        consequences="What you changed since opening the editor is lost."
        cancelText="Keep editing"
        onConfirm={() => {
          returnFocusRef.current = null;
          onOpenChange(false);
        }}
      />
      <DialogContent
        size="full"
        className={cn(
          "flex max-w-[1200px] flex-col overflow-hidden",
          // One height for every chart and section, so the dialog never
          // moves under the pointer (#2388). The other steps size to their own
          // content and keep the dialog's padding.
          dialogStep === "main"
            ? "h-[min(90vh,780px)] gap-0 p-0"
            : "max-h-[90vh]",
        )}
        // Only the Add title needs saying more; the others and the template
        // browser are named by their title, so no description is wired (#2223).
        {...(dialogStep === "main" && isAddMode
          ? {}
          : { "aria-describedby": undefined })}
        onCloseAutoFocus={onCloseAutoFocus}
        // A click outside closes it (#404): nested Select / Popover layers
        // could swallow Radix's own pointer-down-outside. Not *any*
        // interaction outside — focus leaving counts as one, and the card
        // menu hands focus back to its trigger as it closes, so the editor
        // dismissed itself the moment Edit Widget opened it (#1952).
        onPointerDownOutside={requestClose}
        // Radix hears Escape on the document before anything inside, so an
        // open suggestion list lost it to the editor: the list keeps it.
        onEscapeKeyDown={(e) => {
          if (
            e.target instanceof Element &&
            e.target.matches('[role="combobox"][aria-expanded="true"]')
          )
            e.preventDefault();
        }}
      >
        {dialogStep === "styling-rules" ? (
          <StylingRulesEditor onBack={() => setDialogStep("main")} />
        ) : null}
        {dialogStep === "templates" && (
          <TemplateBrowser
            templates={templates}
            loading={templatesLoading}
            connectorType={selectedConnectorType ?? null}
            onApply={applyTemplate}
            onBack={() => setDialogStep("main")}
          />
        )}
        {dialogStep === "main" && (
          <>
            <DialogTitle className="sr-only">
              {(() => {
                switch (mode) {
                  case "lab-edit":
                    return "Edit Template";
                  case "lab-create":
                    return "Create Template";
                  case "edit":
                    return "Edit Widget";
                  default:
                    return "Add Widget";
                }
              })()}
            </DialogTitle>
            {isAddMode && (
              <DialogDescription className="sr-only">
                Choose a widget type, write its query, and configure how results
                are displayed.
              </DialogDescription>
            )}

            {/* The chart type and the title, in view from every section. From
                Template replaces what they show, so it sits here and only
                while adding. */}
            <header className="grid grid-cols-[208px_320px_auto] gap-2.5 border-b border-rule py-3.5 pl-5 pr-12">
              <ChartTypeSelect
                chartType={typeNotPicked && !typeFitted ? "" : chartType}
                onChartTypeChange={pickChartType}
                compatibleChartTypes={compatibleChartTypes}
                className="w-full"
              />
              <Input
                id="widget-title"
                aria-label="Widget Title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Untitled widget (optional)"
                className="min-w-0 font-semibold placeholder:font-normal"
              />
              {mode === "add" && !isLabMode && (
                <Button
                  type="button"
                  variant="ghost"
                  className="justify-self-start text-muted-foreground"
                  onClick={() => setDialogStep("templates")}
                >
                  <FlaskConical />
                  From Template
                </Button>
              )}
            </header>

            <div
              className={cn(
                "grid min-h-0 flex-1 grid-cols-[56px_minmax(0,1fr)] lg:grid-cols-[168px_minmax(0,1fr)]",
                !editorMaximized &&
                  "grid-cols-[56px_minmax(0,1fr)_minmax(0,1.1fr)] lg:grid-cols-[168px_minmax(0,1fr)_minmax(0,1.1fr)]",
              )}
            >
              <ChartSettingsPanel
                groups={settingsGroups}
                section={section}
                onSectionChange={changeSection}
                searchable={styleOptionCount > 4}
              />

              {/* Right column: preview — UNMOUNT when maximized, never hide.
                  Chart/graph renderers measure their container and NVL's WebGL
                  canvas does not survive a 0-height mount, so `display: none`
                  would leave them alive at 0x0 and mis-measured on the way
                  back (#1374). */}
              {showModel && (
                <ModelPane
                  key={connectionId}
                  connectionId={connectionId}
                  database={effectiveDatabase}
                  language={editorLanguage}
                  onInsert={(text) => {
                    if (!asking) {
                      editorRef.current?.insert(text);
                      return;
                    }
                    // No editor on Ask AI, so no cursor: the name goes last.
                    const gap = /(^|\s)$/.test(query) ? "" : " ";
                    useWidgetEditorStore
                      .getState()
                      .setQuery(`${query}${gap}${text}`);
                    setAskView("write");
                  }}
                  onRun={isForm ? undefined : runPreview}
                  runDisabled={!query.trim()}
                  tabs={paneTabs}
                />
              )}
              {!editorMaximized && !showModel && (
                <WidgetPreviewPanel
                  paneTabs={paneTabs}
                  chartType={chartType}
                  connectionId={connectionId}
                  query={query}
                  title={title}
                  cardBackground={canTint ? cardBackground : undefined}
                  description={description}
                  chartOptions={chartOptions}
                  colorScales={colorScales}
                  buildStylingConfig={buildStylingConfig}
                  buildClickAction={buildClickAction}
                  isParamSelect={isParamSelect}
                  isLabMode={isLabMode}
                  isForm={isForm}
                  isContentOnly={isContentOnly}
                  isMarkdown={isMarkdown}
                  isIframe={isIframe}
                  paramUIType={paramUIType}
                  dateSub={dateSub}
                  multiSelect={multiSelect}
                  paramWidgetName={paramWidgetName}
                  seedPreviewOptions={seedPreviewOptions}
                  seedQueryPending={seedQueryExecution.isPending}
                  seedQueryError={seedQueryExecution.error?.message ?? null}
                  formFields={formFields}
                  previewRef={previewRef}
                  previewQuery={{
                    isPending: previewQuery.isPending || chat.running,
                    isError: !chatShown && previewQuery.isError,
                    error: chatShown ? null : previewQuery.error,
                    data: chatShown ?? previewQuery.data,
                    submittedAt: previewQuery.submittedAt,
                  }}
                  initialPreviewData={initialPreviewData}
                  onRunPreview={handlePreview}
                  onStopPreview={stopsChat ? chat.stop : previewQuery.stop}
                  stoppable={stopsChat ? chat.stoppable : stoppable}
                  stopped={!chatShown && previewQuery.isStopped}
                  waitingForParams={previewWaitingForParams}
                />
              )}
            </div>

            <ModalFooter
              mode={mode}
              labError={labError}
              labSaving={labSaving}
              saveStatus={saveStatus}
              isContentOnly={isContentOnly}
              onCancel={requestClose}
              onSave={handleSave}
              onLabSave={handleLabSave}
              onSaveAsTemplate={
                onSaveAsTemplate ? handleSaveAsTemplate : undefined
              }
            />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
