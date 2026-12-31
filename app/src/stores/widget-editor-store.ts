import { create } from "zustand";
import {
  parseCardBackground,
  type CardBackground,
} from "@neoboard/components/card-background";
import type {
  DashboardWidget,
  DashboardLayoutV2,
  ClickAction,
  ClickActionRule,
  StylingRule,
  StylingConfig,
} from "@/lib/db/schema";
import type { ColorScaleConfig } from "@neoboard/components/charts";
import type { FormFieldDef } from "@/lib/widget/form-field-def";
import {
  chartSupportsClickAction,
  chartSupportsStyling,
  getChartDefaults,
  getChartConfig,
  type ChartType,
} from "@/lib/plugin/chart-helpers";
import { chosenType } from "@/lib/plugin/fitting-chart-types";
import { migrateColorThresholds } from "@/lib/dashboard/migrate-color-thresholds";
import { stableStringify } from "@/lib/stable-stringify";
import { emptyState, type BuildState } from "@/lib/query-builder/build-state";

// ParamUIType/DateSubType are string unions — define locally to avoid importing
// the React component file (which pulls in @neoboard/components UI barrel).
// Keep in sync with parameter-config-section.tsx — covered by
// parameter-config-section.test.ts which round-trips every internal type.
export type ParamUIType = "date" | "freetext" | "select" | "number-range";
export type DateSubType = "single" | "range" | "relative";

/** Reverse-map an internal parameterType to UI state. Duplicated from parameter-config-section to avoid UI import. */
function reverseParamTypeMapping(internalType: string): {
  uiType: ParamUIType;
  dateSub: DateSubType;
  multi: boolean;
} {
  switch (internalType) {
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
      // Includes the retired `cascading-select` (#1360) — it reopens as the
      // select it always was, with parentParameterName kept in chartOptions.
      return { uiType: "select", dateSub: "single", multi: false };
  }
}

// ---------------------------------------------------------------------------
// State interface
// ---------------------------------------------------------------------------

/** What the last Describe wrote (#2418): the model terms in its query and the query it replaced. */
export interface DescribeNote {
  terms: { kind: string; key: string }[];
  previous: string | null;
  /** The replaced text was itself a Describe answer nobody ran. */
  previousUnrun: boolean;
  /** Written by the Build window (#2664), not by Describe. */
  built?: true;
}

/** The picks the Build window made and the text they produced (#2664). */
export interface SavedBuild {
  state: BuildState;
  query: string;
}

const isObject = (v: unknown) => typeof v === "object" && v !== null;

/** A stored value is data from outside: only a well-formed save is taken. */
function parseSavedBuild(raw: unknown): SavedBuild | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { state, query } = raw as Partial<SavedBuild>;
  if (typeof query !== "string" || typeof state !== "object" || !state) {
    return null;
  }
  const merged = { ...emptyState(), ...state };
  const { path } = merged;
  const pathOk =
    path === null ||
    (typeof path === "object" &&
      typeof path.start === "string" &&
      Array.isArray(path.steps) &&
      path.steps.every(isObject));
  const ok =
    typeof merged.shape === "string" &&
    pathOk &&
    Array.isArray(merged.fields) &&
    merged.fields.every(isObject) &&
    Array.isArray(merged.filters) &&
    merged.filters.every(isObject);
  if (!ok) return null;
  // What is not text is not a pick: the filter reads as unfinished.
  const filters = merged.filters.map(({ value, parameter, ...f }) => ({
    ...f,
    parameter: typeof parameter === "string" ? parameter : "",
    ...(typeof value === "string" ? { value } : {}),
  }));
  return { state: { ...merged, filters }, query };
}

export interface QueryHistoryEntry {
  query: string;
  savedAt: string;
}

const MAX_QUERY_HISTORY = 10;

/** A question the person stopped: said plainly, not as a failure. */
export const STOPPED = "Stopped.";

/** A query the chat's AI wrote, with its line and the model names in it. */
export interface ChatWritten {
  chart: ChartType;
  query: string;
  says: string;
  terms: { kind: string; key: string }[];
}

/** What came of one question (#2845). */
export type ChatReply =
  | { kind: "asking" }
  | { kind: "cannot"; why: string }
  | { kind: "failed"; message: string; final?: boolean }
  | (ChatWritten &
      (
        | { kind: "running" }
        | { kind: "drawn"; rows: number; truncated: boolean }
        | { kind: "refused"; error: string }
        | { kind: "waiting"; names: string[] }
        | { kind: "unapplied" }
      ));

/** A reply's summary (#2852): shown, never saved with the widget. */
export type ChatSummary =
  | { kind: "asking" }
  | {
      kind: "done";
      text: string;
      /** Rows sent, whether there were more, whether a cell was cut. */
      sent: number;
      cut: boolean;
      cellsCut: boolean;
    }
  | { kind: "failed"; message: string };

export interface ChatTurn {
  id: number;
  summary?: ChatSummary;
  words: string;
  reply: ChatReply;
  /** "Restore previous query" took this reply's query back. */
  restored?: boolean;
  /** What the editor held before it took this reply's query. */
  undo?: Pick<
    WidgetEditorState,
    | "query"
    | "aiQuery"
    | "chartType"
    | "chartOptions"
    | "clickActionEnabled"
    | "stylingEnabled"
  >;
}

export interface WidgetEditorState {
  /** `editorSnapshot` of what the open editor started with; null while it is
   *  closed or still loading. */
  openedWith: string | null;
  // ── Widget identity ─────────────────────────────────────────────
  chartType: string;
  /** A new widget nobody has picked a type for: each result sets it (#2847).
   *  `chartType` stays a real type underneath. Never saved. */
  typeNotPicked: boolean;
  /** A result has given it a type; until then the selector says any (#2847). */
  typeFitted: boolean;
  connectionId: string;
  query: string;
  title: string;
  /** The card's fill and its info text: settings beside the title (#2394). */
  cardBackground: CardBackground;
  description: string;
  templateId?: string;
  templateSyncedAt?: string;

  // ── Per-card database + write mode ───────────────────────────────
  /** Per-card database override (empty = use connection default). */
  database: string;
  /** When true, this widget may execute write queries. */
  allowWrites: boolean;

  // ── Chart options ───────────────────────────────────────────────
  chartOptions: Record<string, unknown>;
  enableCache: boolean;
  cacheTtlMinutes: number;

  // ── Click actions ───────────────────────────────────────────────
  clickActionEnabled: boolean;
  clickActionType: ClickAction["type"];
  parameterName: string;
  sourceField: string;
  targetPageId: string;
  clickableColumns: string[];
  actionRules: ClickActionRule[];

  // ── Styling ─────────────────────────────────────────────────────
  stylingEnabled: boolean;
  stylingRules: StylingRule[];
  colorScales: ColorScaleConfig[];

  // ── Parameter widget ────────────────────────────────────────────
  paramUIType: ParamUIType;
  dateSub: DateSubType;
  multiSelect: boolean;
  paramWidgetName: string;

  // ── Form widget ─────────────────────────────────────────────────
  formFields: FormFieldDef[];
  refreshWidgetIds: string[];

  // ── Lab mode ────────────────────────────────────────────────────
  labName: string;
  labDescription: string;
  labTagsInput: string;

  // ── Derived / external data ──────────────────────────────────────
  availableFields: string[];
  parameterSuggestions: string[];

  // ── Query history ───────────────────────────────────────────────
  queryHistory: QueryHistoryEntry[];

  // ── Describe (#2418): lives with the open editor, not the panel ──
  describeNote: DescribeNote | null;
  /** The text Describe wrote that nobody has run yet. While the editor still
   *  holds exactly this text no automatic run may send it (AC1). */
  describeUnrun: string | null;
  /** Build (#2664): the picks and the text they wrote; saved with the widget. */
  builder: SavedBuild | null;

  // ── The chat (#2845): lives with the open editor, never saved ──
  askView: "ask" | "write";
  chat: ChatTurn[];
  /** Words typed in the box, kept across a visit to another tab. */
  chatDraft: string;
  /** "Edit this query" opened the editor: it takes focus. */
  focusQuery: boolean;
  /** The query the AI wrote: while the editor holds it, its type stands. */
  aiQuery: string | null;

  // ── UI state ────────────────────────────────────────────────────
  dialogStep: "main" | "styling-rules" | "templates";
  connectorChanged: boolean;

  // ── Actions ─────────────────────────────────────────────────────
  setChartType: (t: string) => void;
  markTypePicked: () => void;
  setConnectionId: (id: string) => void;
  setQuery: (q: string) => void;
  /** Put a Describe answer in the editor, keeping the note and the text it replaced. */
  writeDescribed: (query: string, terms: DescribeNote["terms"]) => void;
  /** Put a built query in the editor (#2664), keeping the text it replaced. */
  writeBuilt: (query: string, state: BuildState) => void;
  /** Put the text Describe replaced back; it stays unrun if it was unrun. */
  restoreDescribed: () => void;
  markDescribeRun: () => void;
  setAskView: (v: WidgetEditorState["askView"]) => void;
  addChatTurn: (turn: ChatTurn) => void;
  setChatReply: (id: number, reply: ChatReply) => void;
  setChatSummary: (id: number, summary: ChatSummary | undefined) => void;
  dropChatTurn: (id: number) => void;
  setChatDraft: (words: string) => void;
  /** "Edit this query": opens the editor on a reply's query, put there once. */
  editChatQuery: (id: number, query: string) => void;
  restoreChatQuery: (id: number) => void;
  /** A question nobody waits for any more. */
  stopChatTurns: () => void;
  /** The answer's query and type, judged by its rows when it has run. */
  applyChatAnswer: (
    answer: { query: string; chart: ChartType },
    ran: {
      rows: unknown;
      followUp: boolean;
      /** The person picked a type after the question was sent. */
      repicked?: boolean;
      feedable: readonly ChartType[];
      /** The turn that asked. */
      id: number;
    },
  ) => void;
  setTitle: (t: string) => void;
  setCardBackground: (b: CardBackground) => void;
  setDescription: (d: string) => void;
  setDatabase: (v: string) => void;
  setAllowWrites: (v: boolean) => void;
  setChartOptions: (
    opts:
      | Record<string, unknown>
      | ((prev: Record<string, unknown>) => Record<string, unknown>),
  ) => void;
  setEnableCache: (v: boolean) => void;
  setCacheTtlMinutes: (v: number) => void;

  setClickActionEnabled: (v: boolean) => void;
  setClickActionType: (v: ClickAction["type"]) => void;
  setParameterName: (v: string) => void;
  setSourceField: (v: string) => void;
  setTargetPageId: (v: string) => void;
  setClickableColumns: (v: string[]) => void;
  setActionRules: (v: ClickActionRule[]) => void;

  setStylingEnabled: (v: boolean) => void;
  setStylingRules: (v: StylingRule[]) => void;
  setColorScales: (v: ColorScaleConfig[]) => void;

  setParamUIType: (v: ParamUIType) => void;
  setDateSub: (v: DateSubType) => void;
  setMultiSelect: (v: boolean) => void;
  setParamWidgetName: (v: string) => void;

  setFormFields: (v: FormFieldDef[]) => void;
  setRefreshWidgetIds: (v: string[]) => void;

  setLabName: (v: string) => void;
  setLabDescription: (v: string) => void;
  setLabTagsInput: (v: string) => void;

  setAvailableFields: (v: string[]) => void;
  setParameterSuggestions: (v: string[]) => void;
  setDialogStep: (v: "main" | "styling-rules" | "templates") => void;
  setConnectorChanged: (v: boolean) => void;

  // ── Query history ───────────────────────────────────────────────
  addToQueryHistory: (query: string) => void;

  // ── Bulk operations ─────────────────────────────────────────────
  resetForAdd: (chartType?: string) => void;
  clearQueryState: () => void;
  loadFromWidget: (widget: DashboardWidget) => void;

  // ── Build helpers ───────────────────────────────────────────────
  buildStylingConfig: () => StylingConfig | undefined;
  buildClickAction: (layout?: DashboardLayoutV2) => ClickAction | undefined;
}

// ---------------------------------------------------------------------------
// Helpers (extracted to reduce buildClickAction cognitive complexity)
// ---------------------------------------------------------------------------

/** A page the click action may go to. Without a layout (the Widget Library
 *  edits a template, which has no dashboard) any page counts (#2076). */
function isValidPage(pageId: string, validPageIds?: Set<string>): boolean {
  return !!pageId && (!validPageIds || validPageIds.has(pageId));
}

function validateActionRules(
  rules: ClickActionRule[],
  validPageIds?: Set<string>,
): boolean {
  for (const rule of rules) {
    const needsParam =
      rule.type === "set-parameter" ||
      rule.type === "set-parameter-and-navigate";
    if (needsParam && !rule.parameterMapping?.parameterName?.trim())
      return false;
    const needsPage =
      rule.type === "navigate-to-page" ||
      rule.type === "set-parameter-and-navigate";
    if (needsPage && !isValidPage(rule.targetPageId ?? "", validPageIds))
      return false;
  }
  return true;
}

function buildLegacyClickAction(
  s: Pick<
    WidgetEditorState,
    "clickActionType" | "parameterName" | "sourceField" | "targetPageId"
  >,
  validPageIds?: Set<string>,
  clickableColumns?: string[],
): ClickAction | undefined {
  const action: ClickAction = { type: s.clickActionType };
  if (
    s.clickActionType === "set-parameter" ||
    s.clickActionType === "set-parameter-and-navigate"
  ) {
    if (!s.parameterName.trim()) return undefined;
    action.parameterMapping = {
      parameterName: s.parameterName,
      sourceField: s.sourceField || s.parameterName,
    };
  }
  if (
    s.clickActionType === "navigate-to-page" ||
    s.clickActionType === "set-parameter-and-navigate"
  ) {
    if (!isValidPage(s.targetPageId, validPageIds)) return undefined;
    action.targetPageId = s.targetPageId;
  }
  if (clickableColumns?.length) action.clickableColumns = clickableColumns;
  return action;
}

/** State the editor derives or shows rather than something the user edited. */
const NOT_EDITS = new Set([
  "availableFields",
  "parameterSuggestions",
  "queryHistory", // written by the save itself
  "dialogStep",
  "connectorChanged",
  "describeNote",
  "describeUnrun",
  "openedWith",
  "askView",
  "chat",
  "chatDraft",
  "focusQuery",
  "aiQuery",
  "typeNotPicked", // the chart type itself is what counts
  "typeFitted",
]);

/**
 * Everything the user can edit, as one string: equal strings, equal edits.
 * The editor compares it with what it opened with to decide whether closing
 * drops unsaved work (#2054). Every field counts unless listed above, so a
 * field added later is covered from birth.
 */
export function editorSnapshot(s: WidgetEditorState): string {
  return stableStringify(
    Object.fromEntries(
      Object.entries(s).filter(
        ([k, v]) => typeof v !== "function" && !NOT_EDITS.has(k),
      ),
    ),
  );
}

/**
 * Whether the open editor holds unsaved work: the one answer for its own close
 * question and for the leave guard (#2790).
 */
export function editorHasEdits(s: WidgetEditorState): boolean {
  return s.openedWith !== null && editorSnapshot(s) !== s.openedWith;
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

function getInitialState() {
  return {
    openedWith: null as string | null,
    chartType: "table",
    typeNotPicked: false,
    typeFitted: false,
    connectionId: "",
    query: "",
    title: "",
    cardBackground: "default" as CardBackground,
    description: "",
    templateId: undefined as string | undefined,
    templateSyncedAt: undefined as string | undefined,
    database: "",
    allowWrites: false,
    chartOptions: getChartDefaults("bar"),
    enableCache: true,
    cacheTtlMinutes: 5,
    clickActionEnabled: false,
    clickActionType: "set-parameter" as ClickAction["type"],
    parameterName: "",
    sourceField: "",
    targetPageId: "",
    clickableColumns: [] as string[],
    actionRules: [] as ClickActionRule[],
    stylingEnabled: false,
    stylingRules: [] as StylingRule[],
    colorScales: [] as ColorScaleConfig[],
    paramUIType: "select" as ParamUIType,
    dateSub: "single" as DateSubType,
    multiSelect: false,
    paramWidgetName: "",
    formFields: [] as FormFieldDef[],
    refreshWidgetIds: [] as string[],
    labName: "",
    labDescription: "",
    labTagsInput: "",
    availableFields: [] as string[],
    parameterSuggestions: [] as string[],
    queryHistory: [] as QueryHistoryEntry[],
    describeNote: null as DescribeNote | null,
    describeUnrun: null as string | null,
    builder: null as SavedBuild | null,
    askView: "ask" as WidgetEditorState["askView"],
    chat: [] as ChatTurn[],
    chatDraft: "",
    focusQuery: false,
    aiQuery: null as string | null,
    dialogStep: "main" as const,
    connectorChanged: false,
  };
}

const beforeAnswer = (s: WidgetEditorState): ChatTurn["undo"] => ({
  query: s.query,
  // The AI's own query before this one keeps its type when it comes back.
  aiQuery: s.aiQuery,
  chartType: s.chartType,
  chartOptions: s.chartOptions,
  clickActionEnabled: s.clickActionEnabled,
  stylingEnabled: s.stylingEnabled,
});

const withUndo = (chat: ChatTurn[], id: number, undo: ChatTurn["undo"]) =>
  chat.map((t) => (t.id === id ? { ...t, undo, restored: !undo } : t));

export const useWidgetEditorStore = create<WidgetEditorState>((set, get) => ({
  ...getInitialState(),

  // ── Simple setters ──────────────────────────────────────────────
  setChartType: (t) => {
    set({ chartType: t, chartOptions: getChartDefaults(t) });
    if (!chartSupportsClickAction(t)) set({ clickActionEnabled: false });
    if (!chartSupportsStyling(t)) set({ stylingEnabled: false });
  },
  markTypePicked: () => set({ typeNotPicked: false }),
  // Picks and the conversation name one connection's Model.
  setConnectionId: (id) =>
    set({
      connectionId: id,
      database: undefined,
      builder: null,
      chat: [],
      aiQuery: null,
    }),
  setDatabase: (v) => set({ database: v }),
  setAllowWrites: (v) => set({ allowWrites: v }),
  setQuery: (q) => set({ query: q }),
  // The previous text is read here, at answer time: what was typed while the
  // model worked is what "Restore previous query" gives back.
  writeDescribed: (query, terms) =>
    set((s) => ({
      query,
      describeNote: {
        terms,
        previous: s.query === "" ? null : s.query,
        previousUnrun: s.describeUnrun === s.query,
      },
      describeUnrun: query,
    })),
  writeBuilt: (query, state) =>
    set((s) => ({
      query,
      builder: { state, query },
      describeNote: {
        terms: [],
        previous: s.query === "" ? null : s.query,
        previousUnrun: s.describeUnrun === s.query,
        built: true,
      },
      describeUnrun: null,
    })),
  restoreDescribed: () =>
    set((s) => {
      const n = s.describeNote;
      if (n?.previous == null) return {};
      return {
        query: n.previous,
        describeNote: null,
        describeUnrun: n.previousUnrun ? n.previous : null,
      };
    }),
  markDescribeRun: () => set({ describeUnrun: null }),
  setAskView: (askView) => set({ askView, focusQuery: false }),
  addChatTurn: (turn) => set((s) => ({ chat: [...s.chat, turn] })),
  setChatReply: (id, reply) =>
    set((s) => ({
      chat: s.chat.map((t) => (t.id === id ? { ...t, reply } : t)),
    })),
  setChatSummary: (id, summary) =>
    set((s) => ({
      chat: s.chat.map((t) => (t.id === id ? { ...t, summary } : t)),
    })),
  dropChatTurn: (id) =>
    set((s) => ({ chat: s.chat.filter((t) => t.id !== id) })),
  setChatDraft: (chatDraft) => set({ chatDraft }),
  editChatQuery: (id, query) =>
    set((s) => {
      const turn = s.chat.find((t) => t.id === id);
      if (!turn) return {};
      const open = { askView: "write" as const, focusQuery: true };
      if (turn.undo || s.query === query) return open;
      return { ...open, query, chat: withUndo(s.chat, id, beforeAnswer(s)) };
    }),
  restoreChatQuery: (id) =>
    set((s) => {
      const undo = s.chat.find((t) => t.id === id)?.undo;
      if (!undo) return {};
      return { ...undo, chat: withUndo(s.chat, id, undefined) };
    }),
  stopChatTurns: () =>
    set((s) => ({
      chat: s.chat.map((t) =>
        t.reply.kind === "asking" || t.reply.kind === "running"
          ? { ...t, reply: { kind: "failed", message: STOPPED } }
          : t,
      ),
    })),
  applyChatAnswer: (
    { query, chart },
    { rows, followUp, repicked, feedable, id },
  ) => {
    const s = get();
    const before = beforeAnswer(s);
    const type = chosenType(
      rows,
      {
        current: s.chartType as ChartType,
        ai: chart,
        picked: !s.typeNotPicked,
        followUp,
        repicked,
      },
      getChartConfig,
      feedable,
    );
    if (type !== s.chartType) s.setChartType(type);
    set({
      query,
      aiQuery: query,
      typeFitted: true,
      chat: withUndo(get().chat, id, before),
    });
  },
  setTitle: (t) => set({ title: t }),
  setCardBackground: (b) => set({ cardBackground: b }),
  setDescription: (d) => set({ description: d }),
  setChartOptions: (opts) =>
    set((s) => ({
      chartOptions: typeof opts === "function" ? opts(s.chartOptions) : opts,
    })),
  setEnableCache: (v) => set({ enableCache: v }),
  setCacheTtlMinutes: (v) => set({ cacheTtlMinutes: v }),

  setClickActionEnabled: (v) => set({ clickActionEnabled: v }),
  setClickActionType: (v) => set({ clickActionType: v }),
  setParameterName: (v) => set({ parameterName: v }),
  setSourceField: (v) => set({ sourceField: v }),
  setTargetPageId: (v) => set({ targetPageId: v }),
  setClickableColumns: (v) => set({ clickableColumns: v }),
  setActionRules: (v) => set({ actionRules: v }),

  setStylingEnabled: (v) => set({ stylingEnabled: v }),
  setStylingRules: (v) => set({ stylingRules: v }),
  setColorScales: (v) => set({ colorScales: v }),

  setParamUIType: (v) => set({ paramUIType: v }),
  setDateSub: (v) => set({ dateSub: v }),
  setMultiSelect: (v) => set({ multiSelect: v }),
  setParamWidgetName: (v) => set({ paramWidgetName: v }),

  setFormFields: (v) => set({ formFields: v }),
  setRefreshWidgetIds: (v) => set({ refreshWidgetIds: v }),

  setLabName: (v) => set({ labName: v }),
  setLabDescription: (v) => set({ labDescription: v }),
  setLabTagsInput: (v) => set({ labTagsInput: v }),

  setAvailableFields: (v) => set({ availableFields: v }),
  setParameterSuggestions: (v) => set({ parameterSuggestions: v }),
  setDialogStep: (v) => set({ dialogStep: v }),
  setConnectorChanged: (v) => set({ connectorChanged: v }),

  // ── Bulk operations ─────────────────────────────────────────────
  // ── Query history ───────────────────────────────────────────────
  addToQueryHistory: (query) => {
    const trimmed = query.trim();
    if (!trimmed) return;
    const prev = get().queryHistory;
    // Deduplicate: skip if identical to the most recent entry
    if (prev.length > 0 && prev[0].query === trimmed) return;
    const entry: QueryHistoryEntry = {
      query: trimmed,
      savedAt: new Date().toISOString(),
    };
    set({ queryHistory: [entry, ...prev].slice(0, MAX_QUERY_HISTORY) });
  },

  resetForAdd: (chartType = "table") =>
    set({
      ...getInitialState(),
      typeNotPicked: true,
      chartType,
    }),
  clearQueryState: () => set({ query: "", availableFields: [] }),

  loadFromWidget: (widget) => {
    const s = widget.settings ?? {};
    const opts = (s.chartOptions as Record<string, unknown>) ?? {};
    const ca = s.clickAction as ClickAction | undefined;
    const caMapping = ca?.parameterMapping;
    const sc = s.stylingConfig as StylingConfig | undefined;
    const cf = s.conditionalFormatting as
      { colorScales?: ColorScaleConfig[] } | undefined;

    // Resolve styling (new format or migrated from legacy)
    let stylingEnabled = false;
    let stylingRules: StylingRule[] = [];
    if (sc) {
      stylingEnabled = sc.enabled;
      stylingRules = sc.rules ?? [];
    } else {
      const legacyThresholds = opts.colorThresholds;
      if (typeof legacyThresholds === "string" && legacyThresholds.trim()) {
        const migrated = migrateColorThresholds(legacyThresholds);
        stylingEnabled = !!migrated?.enabled;
        stylingRules = migrated?.rules ?? [];
      }
    }

    // Resolve parameter widget state
    let paramUIType: ParamUIType = "select";
    let dateSub: DateSubType = "single";
    let multiSelect = false;
    let paramWidgetName = "";
    if (widget.chartType === "parameter-select") {
      const paramOpts = s.chartOptions as Record<string, unknown> | undefined;
      const internalType = (paramOpts?.parameterType as string) ?? "select";
      const mapped = reverseParamTypeMapping(internalType);
      paramUIType = mapped.uiType;
      dateSub = mapped.dateSub;
      multiSelect = mapped.multi;
      paramWidgetName = (paramOpts?.parameterName as string) ?? "";
    }

    set({
      describeNote: null,
      describeUnrun: null,
      builder: parseSavedBuild(s.queryBuilder),
      askView: "ask",
      chat: [],
      chatDraft: "",
      aiQuery: null,
      chartType: widget.chartType,
      typeNotPicked: false,
      connectionId: widget.connectionId,
      query: widget.query,
      title: (s.title as string) ?? "",
      cardBackground: parseCardBackground(s.cardBackground),
      description: typeof s.description === "string" ? s.description : "",
      templateId: widget.templateId,
      templateSyncedAt: widget.templateSyncedAt,
      chartOptions:
        Object.keys(opts).length > 0
          ? opts
          : getChartDefaults(widget.chartType),
      database: widget.database ?? "",
      allowWrites: widget.allowWrites ?? false,
      enableCache: s.enableCache !== false,
      cacheTtlMinutes: (s.cacheTtlMinutes as number | undefined) ?? 5,
      clickActionEnabled: !!ca,
      clickActionType: ca?.type ?? "set-parameter",
      parameterName: caMapping?.parameterName ?? "",
      sourceField: caMapping?.sourceField ?? "",
      targetPageId: ca?.targetPageId ?? "",
      clickableColumns: ca?.clickableColumns ?? [],
      actionRules: ca?.rules ?? [],
      stylingEnabled,
      stylingRules,
      colorScales: cf?.colorScales ?? [],
      paramUIType,
      dateSub,
      multiSelect,
      paramWidgetName,
      formFields: (s.formFields as FormFieldDef[] | undefined) ?? [],
      refreshWidgetIds: (opts.refreshWidgetIds as string[] | undefined) ?? [],
      queryHistory: (s.queryHistory as QueryHistoryEntry[] | undefined) ?? [],
      dialogStep: "main",
      connectorChanged: false,
    });
  },

  // ── Build helpers ───────────────────────────────────────────────
  buildStylingConfig: () => {
    const { stylingEnabled, chartType, stylingRules } = get();
    if (!stylingEnabled || !chartSupportsStyling(chartType)) return undefined;
    return { enabled: true, rules: stylingRules };
  },

  buildClickAction: (layout) => {
    const s = get();
    if (!s.clickActionEnabled || !chartSupportsClickAction(s.chartType))
      return undefined;

    const pageIds = layout && new Set(layout.pages.map((p) => p.id));
    const cols = s.clickableColumns.length > 0 ? s.clickableColumns : undefined;

    // Advanced rules mode
    if (s.actionRules.length > 0) {
      if (!validateActionRules(s.actionRules, pageIds)) return undefined;
      return {
        type: s.actionRules[0].type,
        rules: s.actionRules,
        clickableColumns: cols,
      };
    }

    // Legacy single-rule mode
    return buildLegacyClickAction(s, pageIds, cols);
  },
}));
