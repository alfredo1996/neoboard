import type {
  DashboardLayoutV2,
  GridLayoutItem,
  DashboardWidget,
} from "@/lib/db/schema";
import type { NeoboardExport } from "@/lib/dashboard/dashboard-export";
import { randomId } from "@/lib/random-id";
import { isParamUnset } from "@/lib/parameter/is-param-unset";
import { emptyValueOf } from "@/lib/parameter/apply-param-defaults";

const CHART_TYPE_MAP: Record<string, string> = {
  table: "table",
  bar: "bar",
  line: "line",
  graph: "graph",
  graph3d: "graph",
  "3d-graph": "graph",
  map: "map",
  choropleth: "choropleth",
  areamap: "choropleth",
  pie: "pie",
  value: "single-value",
  gauge: "gauge",
  sunburst: "sunburst",
  sankey: "sankey",
  radar: "radar",
  area: "line",
  iFrame: "iframe",
  iframe: "iframe",
  gantt: "gantt",
  select: "parameter-select",
  markdown: "markdown",
  text: "markdown",
  form: "form",
  json: "json",
};

/**
 * NeoDash types NeoBoard deliberately does not ship (#1687). Unlike an unknown
 * type, these are not worth a JSON Viewer fallback: the report is dropped and
 * the user told why, so the imported dashboard has no dead tile. NeoDash's own
 * key is the camel-cased `treeMap`; `treemap` is kept as an alias.
 */
const UNSUPPORTED_TYPES = new Set([
  "circle_packing",
  "circlePacking",
  "treemap",
  "treeMap",
]);

/** NeoDash types that get mapped to a different NeoBoard type. */
const DOWNGRADED_TYPES: Record<string, string> = {
  graph3d: "graph (2D — 3D view lost)",
  "3d-graph": "graph (2D — 3D view lost)",
};

/** The spans of a query that are not code: comments, strings, quoted names. */
const NOT_CODE = new RegExp(
  "(" +
    [
      String.raw`\/\/[^\n]*`,
      String.raw`\/\*[^*]*(?:\*+[^*/][^*]*)*(?:\*+\/)?`,
      String.raw`'[^'\\]*(?:\\.[^'\\]*)*'?`,
      String.raw`"[^"\\]*(?:\\.[^"\\]*)*"?`,
      "`[^`]*`?",
    ].join("|") +
    ")",
  "g",
);

const isString = (span: string) => span.startsWith("'") || span.startsWith('"');

/** Sub-queries inside sub-queries whose maps are still read. */
const MAX_SUBQUERY_DEPTH = 3;

/**
 * Rename map keys with their parameters (#2750): `apoc.cypher.run` and
 * `apoc.when` take `{name: $name}` and read `$name` in a string. A key is
 * renamed only when a string of the query reads `$key`.
 */
function renameMapKeys(
  query: string,
  renamed: (key: string) => string | undefined,
  depth = 0,
): string {
  const spans = query.split(NOT_CODE);
  const read = new Set(
    spans
      .filter(isString)
      .flatMap((s) => Array.from(s.matchAll(/\$(\w+)/g), (m) => m[1])),
  );
  if (read.size === 0) return query;
  // Odd spans are not code: blanked (a comment) or filled (the rest) in place,
  // so only a key in code is found, at its own offset.
  const code = spans
    .map((s, i) => {
      if (i % 2 === 0) return s;
      return (s.startsWith("/") ? " " : "_").repeat(s.length);
    })
    .join("");
  let out = "";
  let from = 0;
  for (const m of code.matchAll(/([{,]\s*)(\w+)(?=\s*:)/g)) {
    const [, before, key] = m;
    const to = read.has(key) ? renamed(key) : undefined;
    if (!to) continue;
    const at = m.index + before.length;
    out += query.slice(from, at) + to;
    from = at + key.length;
  }
  out += query.slice(from);
  if (depth === MAX_SUBQUERY_DEPTH) return out;
  // A sub-query in a string can pass a map on to its own sub-query.
  // ponytail: its strings must use the other quote; `\"` inside is not read.
  return out.replaceAll(NOT_CODE, (s) =>
    isString(s) ? s[0] + renameMapKeys(s.slice(1), renamed, depth + 1) : s,
  );
}

/** `$from` becomes `$to`, and so does the map key that passes it on. */
function renameParam(query: string, from: string, to: string): string {
  return renameMapKeys(query, (k) => (k === from ? to : undefined)).replaceAll(
    new RegExp(String.raw`\$${from}(?!\w)`, "g"),
    `$$${to}`,
  );
}

/**
 * Convert NeoDash parameter syntax to NeoBoard syntax.
 * NeoDash: $neodash_paramName → NeoBoard: $param_paramName
 */
function convertParamSyntax(query: string): string {
  return renameMapKeys(query, (k) =>
    k.startsWith("neodash_") ? "param_" + k.slice(8) : undefined,
  ).replaceAll("$neodash_", "$param_");
}

// ---------------------------------------------------------------------------
// NeoDash settings → NeoBoard settings mappers
// ---------------------------------------------------------------------------

/**
 * Map NeoDash Report Actions to NeoBoard click action format.
 * NeoDash: report.settings.actionsRules = [{ condition, field, value, customization }]
 * NeoBoard: settings.clickAction = { type, parameterMapping, targetPageId }
 */
function convertReportActions(
  settings: Record<string, unknown>,
  notes?: string[],
  widgetTitle?: string,
  isTable = false,
  pageTargets: PageTarget[] = [],
): Record<string, unknown> | undefined {
  if (!Array.isArray(settings.actionsRules)) return undefined;
  // A null or non-object entry is not a rule.
  const objects = settings.actionsRules.filter(
    (r): r is Record<string, unknown> => !!r && typeof r === "object",
  );
  const name = widgetTitle ?? "Untitled widget";
  const rules = withPageTargets(
    isTable ? withoutRowChecks(objects, name, notes) : objects,
    name,
    pageTargets,
    notes,
  );
  if (rules.length === 0) return undefined;

  if (!isTable) {
    // A chart imports its first rule as the legacy single action (#882).
    if (rules.length > 1) {
      notes?.push(
        `"${name}": dropped ${rules.length - 1} secondary click action ` +
          `rule(s); a chart imports only its first`,
      );
    }
    const first = convertRule(rules[0]);
    if (!first) notes?.push(unconvertibleNote(name, 1));
    return first;
  }

  // A table action names the column you click (`field`) and the column the
  // value comes from (`value`). Only the rule shape carries both (#2631), and
  // a click runs every rule on its column (#2649). An empty field means every
  // column, which only the legacy action can express.
  const converted = rules.map((rule) => ({ rule, action: convertRule(rule) }));
  const tableRules = converted.flatMap(({ rule, action }) => {
    const r = toTableRule(rule, action);
    return r ? [r] : [];
  });
  const unconvertible = converted.filter((c) => !c.action).length;
  const noColumn = converted.length - unconvertible - tableRules.length;
  // No rule carries a column: the first convertible rule stays the legacy action.
  const legacy = tableRules.length
    ? undefined
    : converted.find((c) => c.action)?.action;
  if (unconvertible) notes?.push(unconvertibleNote(name, unconvertible));
  const lost = noColumn - (legacy ? 1 : 0);
  if (lost > 0) {
    notes?.push(
      `"${name}": dropped ${lost} click action rule(s) with no column: ` +
        "a table rule needs one",
    );
  }
  // The action's own type is its first rule's, as the editor saves it.
  if (tableRules.length) return { type: tableRules[0].type, rules: tableRules };
  return legacy;
}

function unconvertibleNote(name: string, count: number): string {
  return `"${name}": dropped ${count} click action rule(s) that could not be converted`;
}

// NeoDash runs a "rowCheck" rule on a row checkbox, never on a click (#2638).
// A table has no row checkboxes, so such a rule is named and set aside.
function withoutRowChecks(
  rules: Record<string, unknown>[],
  name: string,
  notes?: string[],
): Record<string, unknown>[] {
  return rules.filter((r) => {
    if (r.condition !== "rowCheck") return true;
    notes?.push(
      `"${name}": dropped a row-checkbox rule — tables have no row checkboxes`,
    );
    return false;
  });
}

/** An imported page, as a NeoDash "set page" rule names it. */
interface PageTarget {
  number: number;
  name: string;
  id: string;
}

// NeoDash finds a "set page" page by the name after the slash, then by the whole
// "<number>/<name>" (getPageFromPageNames). A rule that finds none, and the
// object-form navigate (its pageId cannot be mapped, #2637), are named and set
// aside; a match becomes a navigate rule on the imported page's new id.
function withPageTargets(
  rules: Record<string, unknown>[],
  name: string,
  pages: PageTarget[],
  notes?: string[],
): Record<string, unknown>[] {
  return rules.flatMap((rule) => {
    const c = rule.customization;
    if (c && typeof c === "object") {
      if ((c as Record<string, unknown>).type !== "navigate") return [rule];
      notes?.push(
        `"${name}": dropped a navigate action — its page id cannot be mapped`,
      );
      return [];
    }
    if (c !== "set page") return [rule];
    const value = typeof rule.value === "string" ? rule.value : "";
    // As NeoDash: a unique name match wins, else the exact "<number>/<name>".
    const wanted = value.split("/")[1];
    const byName = pages.filter((p) => p.name.split("/")[0] === wanted);
    const page =
      byName.length === 1
        ? byName[0]
        : pages.find((p) => `${p.number}/${p.name}` === value);
    if (!page) {
      notes?.push(
        `"${name}": dropped a "set page" action — page "${value}" not found`,
      );
      return [];
    }
    return [{ ...rule, customization: { type: "navigate", pageId: page.id } }];
  });
}

/** One NeoDash rule as a table rule on its column, or undefined when it has none. */
function toTableRule(
  rule: Record<string, unknown>,
  action: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  // NeoDash trims the column match.
  const field = typeof rule.field === "string" ? rule.field.trim() : "";
  if (!action || !field) return undefined;
  if (action.type === "navigate-to-page") {
    return { id: randomId(), triggerColumn: field, ...action };
  }
  if (action.type !== "set-parameter") return undefined;
  // A blank value falls back to the clicked cell, as in NeoDash.
  const value =
    typeof rule.value === "string" && rule.value.trim() ? rule.value : "";
  return {
    id: randomId(),
    triggerColumn: field,
    ...action,
    parameterMapping: {
      ...(action.parameterMapping as Record<string, unknown>),
      sourceField: field,
    },
    ...(value && value !== field ? { valueColumn: value } : {}),
  };
}

function convertRule(
  rule: Record<string, unknown>,
): Record<string, unknown> | undefined {
  // NeoDash "set variable" string shape: parameter name lives in customizationValue.
  // Observed in real-world exports (OpenStudyBuilder corpus) — every action used
  // this shape and was silently dropped by the object-only branch below.
  if (typeof rule.customization === "string") {
    if (
      rule.customization === "set variable" &&
      typeof rule.customizationValue === "string"
    ) {
      return {
        type: "set-parameter",
        parameterMapping: {
          parameterName: rule.customizationValue,
          sourceField: typeof rule.field === "string" ? rule.field : "",
        },
      };
    }
    return undefined;
  }

  const customization = rule.customization as
    Record<string, unknown> | undefined;

  if (customization?.type === "set-parameter") {
    return {
      type: "set-parameter",
      parameterMapping: {
        parameterName: String(customization.parameterName ?? ""),
        sourceField: String(rule.field ?? ""),
      },
    };
  }

  if (customization?.type === "navigate") {
    return {
      type: "navigate-to-page",
      targetPageId: String(customization.pageId ?? ""),
    };
  }

  return undefined;
}

/**
 * Map NeoDash Rule-Based Styling to NeoBoard styling config.
 * NeoDash: report.settings.styleRules = [{ field, condition, value, color }]
 * NeoBoard: settings.stylingConfig = { enabled, rules: [{ operator, value, color }] }
 */
function convertStyleRules(
  settings: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const rules = settings.styleRules;
  if (!Array.isArray(rules) || rules.length === 0) return undefined;

  const neoboardRules = rules
    .map((rule: unknown, i: number) => {
      const r = rule as Record<string, unknown>;
      const condition = String(r.condition ?? "==");
      const operatorMap: Record<string, string> = {
        "=": "==",
        "!=": "!=",
        "<": "<",
        ">": ">",
        "<=": "<=",
        ">=": ">=",
        contains: "contains",
      };
      return {
        id: "migrated-" + i,
        column: r.field ? String(r.field) : undefined,
        operator: operatorMap[condition] ?? "==",
        value: r.value ?? "",
        color: String(r.color ?? "#000000"),
      };
    })
    .filter((r) => r.color);

  if (neoboardRules.length === 0) return undefined;

  return {
    enabled: true,
    rules: neoboardRules,
  };
}

/**
 * Map NeoDash refreshRate (seconds) to NeoBoard auto-refresh settings.
 */
function convertRefreshRate(
  settings: Record<string, unknown>,
): Record<string, unknown> {
  const rate = settings.refreshRate;
  if (typeof rate !== "number" || rate <= 0) return {};
  return {
    enableCache: true,
    cacheTtlMinutes: Math.max(1, Math.round(rate / 60)),
  };
}

/**
 * Map NeoDash parameter defaults.
 */
function convertParameterDefaults(
  settings: Record<string, unknown>,
): Record<string, unknown> {
  const defaultValue = settings.defaultValue;
  if (defaultValue === undefined || defaultValue === null) return {};
  return { defaultValue };
}

// ---------------------------------------------------------------------------
// Interfaces
// ---------------------------------------------------------------------------

interface NeoDashReport {
  id: string;
  title: string;
  type: string;
  query: string;
  x: number;
  y: number;
  width: number;
  height: number;
  settings?: Record<string, unknown>;
  parameters?: Record<string, unknown>;
}

interface NeoDashPage {
  title: string;
  reports: NeoDashReport[];
}

interface NeoDashJson {
  title?: string;
  description?: string;
  version?: string;
  pages: NeoDashPage[];
  /**
   * NeoDash stores dashboard-wide parameters here. NeoBoard models
   * parameters as outputs of explicit parameter-select widgets, so the
   * converter auto-generates one widget per *referenced* parameter
   * (unreferenced ones are dropped with a note).
   */
  settings?: {
    parameters?: Record<string, unknown>;
    [key: string]: unknown;
  };
}

/**
 * Inferred parameter-select `parameterType` from a NeoDash default value.
 *
 * NeoDash didn't track the parameter type — the value shape is the only
 * hint we have. The user can change the type in the widget editor.
 */
type ParameterSelectType =
  "select" | "text" | "multi-select" | "number-range" | "date";

export function inferParameterType(value: unknown): ParameterSelectType {
  if (Array.isArray(value)) return "multi-select";
  if (typeof value === "number" && Number.isFinite(value))
    return "number-range";
  if (typeof value === "string" && value === "") return "text";
  // "Y" / "N" / arbitrary string / null / undefined / object — default to select
  return "select";
}

/**
 * Extract every `$param_<name>` reference from a list of widget queries.
 * Returns the set of unique parameter names (without the `$param_` prefix).
 *
 * Run AFTER convertParamSyntax has rewritten `$neodash_*` → `$param_*`.
 */
export function extractParamReferences(queries: string[]): Set<string> {
  const names = new Set<string>();
  const re = /\$param_(\w+)/g;
  for (const q of queries) {
    if (!q) continue;
    for (const match of q.matchAll(re)) {
      names.add(match[1]);
    }
  }
  return names;
}

/** NeoDash selector `type` values that are not option lists. */
const SELECTOR_TYPES: Record<string, ParameterSelectType> = {
  "Free Text": "text",
  "Date Picker": "date",
};

/**
 * A NeoDash `select` report's settings as the chartOptions NeoBoard's
 * parameter selector reads (#2682). The report's query lists the options: it
 * becomes the seed query, with NeoDash's `$input` (the typed text) as
 * `$param_search`. The query's rows already use NeoDash's `value` and
 * `display` columns, which the seed reads. Undefined without a parameter name.
 */
function convertSelector(
  query: string | undefined,
  settings: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const raw = settings.parameterName;
  if (typeof raw !== "string" || !raw) return undefined;
  const type = typeof settings.type === "string" ? settings.type : "";
  const multi = settings.multiSelector === true;
  let parameterType: ParameterSelectType = multi ? "multi-select" : "select";
  parameterType = SELECTOR_TYPES[type] ?? parameterType;
  const chartOptions: Record<string, unknown> = {
    parameterName: raw.replace(/^neodash_/, ""),
    parameterType,
  };
  if (
    (parameterType === "select" || parameterType === "multi-select") &&
    query?.trim()
  ) {
    chartOptions.seedQuery = renameParam(
      convertParamSyntax(query),
      "input",
      "param_search",
    );
    chartOptions.searchable = true;
  }
  return chartOptions;
}

export interface ConversionResult {
  export: NeoboardExport;
  /** Notes about type downgrades or unmapped features. */
  notes: string[];
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function isNeoDashFormat(json: unknown): boolean {
  if (!json || typeof json !== "object" || Array.isArray(json)) return false;
  const obj = json as Record<string, unknown>;
  if (!Array.isArray(obj.pages) || obj.pages.length === 0) return false;
  return obj.pages.every((p) => {
    if (!p || typeof p !== "object" || Array.isArray(p)) return false;
    return Array.isArray((p as Record<string, unknown>).reports);
  });
}

/**
 * The name a NeoDash dashboard imports under. A blank or non-string title
 * counts as missing (#2013), since every other path that names a dashboard
 * requires a non-empty name; a real title is kept as written, untrimmed,
 * like those paths keep theirs.
 */
export function neoDashDashboardName(json: unknown): string {
  const title = (json as { title?: unknown }).title;
  return typeof title === "string" && title.trim()
    ? title
    : "Imported Dashboard";
}

/**
 * Convert a NeoDash dashboard JSON to NeoBoard's export envelope.
 *
 * Pass `defaultConnectionId` to assign every widget to that connection.
 * Omit to retain the legacy empty-string behavior (caller must fix up the
 * connection later, or the dashboard will render with broken widgets).
 *
 * The single-connection model matches NeoDash's actual semantics — a NeoDash
 * dashboard always pointed at one global graph database.
 */
export function convertNeoDash(
  json: unknown,
  defaultConnectionId = "",
): NeoboardExport {
  return convertNeoDashWithNotes(json, defaultConnectionId).export;
}

export function convertNeoDashWithNotes(
  json: unknown,
  defaultConnectionId = "",
): ConversionResult {
  const nd = json as NeoDashJson;
  const notes: string[] = [];
  // The dashboard's own selectors, by parameter name (#2682).
  const ownSelectors = new Map<string, Record<string, unknown>[]>();

  const pageTargets = nd.pages.map((page, number) => ({
    number,
    name: page.title,
    id: randomId(),
  }));
  const pages = nd.pages.map((page, pageIndex) => {
    const widgets: DashboardWidget[] = [];
    const gridLayout: GridLayoutItem[] = [];

    for (const report of page.reports) {
      const converted = convertReport(
        report,
        defaultConnectionId,
        pageTargets,
        notes,
        ownSelectors,
      );
      if (converted) {
        widgets.push(converted.widget);
        gridLayout.push(converted.item);
      }
    }

    return {
      id: pageTargets[pageIndex].id,
      title: page.title,
      widgets,
      gridLayout,
    };
  });

  // Auto-generate parameter-select widgets for every $param_* referenced
  // in widget queries. NeoDash's dashboard-wide params don't map to a
  // NeoBoard concept directly; the closest is a parameter-select widget
  // that produces the value when rendered. Prepend them as a "Filters"
  // page so they're visible before the data pages.
  const filtersPage = buildFiltersPage(
    nd.settings?.parameters,
    pages,
    notes,
    ownSelectors,
  );
  if (filtersPage) {
    pages.unshift(filtersPage);
  }
  // After the Filters page, so a renamed range parameter is named as it is read.
  for (const copies of ownSelectors.values()) {
    for (const opts of copies) {
      const parent = soleParent(opts, pages);
      if (parent) opts.parentParameterName = parent;
    }
  }
  if (
    "neodash_search" in (nd.settings?.parameters ?? {}) ||
    ownSelectors.has("search")
  ) {
    notes.push(
      "Parameter $param_search is the typed text of a selector in NeoBoard; a NeoDash parameter named neodash_search is shadowed by it",
    );
  }

  const layout: DashboardLayoutV2 = {
    version: 2,
    pages,
  };

  return {
    export: {
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      dashboard: {
        name: neoDashDashboardName(nd),
        description: nd.description ?? null,
      },
      connections: {},
      layout,
    },
    notes,
  };
}

/** Notes for a report whose type NeoBoard shows as something else. */
function noteTypeDowngrade(
  originalType: string,
  title: string,
  notes: string[],
): void {
  if (DOWNGRADED_TYPES[originalType]) {
    notes.push(
      '"' +
        title +
        '" (' +
        originalType +
        ") → " +
        DOWNGRADED_TYPES[originalType],
    );
  }
  if (!CHART_TYPE_MAP[originalType]) {
    notes.push(
      '"' + title + '" (unknown type "' + originalType + '") → JSON Viewer',
    );
  }
}

/** Options NeoBoard reads from `settings.chartOptions`, not the root. */
function buildChartOptions(
  report: NeoDashReport,
  chartType: string,
  selector: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const originalType = report.type;
  const reportSettings = report.settings ?? {};
  const query = convertParamSyntax(report.query ?? "");
  return {
    ...selector,
    // NeoDash "area" chart type → line with area fill
    ...(originalType === "area" ? { area: true } : {}),
    // NeoDash bar `groupMode` → NeoBoard `stackMode` (#1684). NeoDash
    // defaults an unset groupMode to "stacked", so only an explicit
    // "grouped" opts out; gated on the bar type so a stray key elsewhere
    // doesn't stack a non-bar.
    ...(originalType === "bar" && reportSettings.groupMode !== "grouped"
      ? { stackMode: "stacked" }
      : {}),
    ...(chartType === "markdown" ? { content: query } : {}),
    ...(chartType === "iframe" ? { url: query } : {}),
  };
}

/** One NeoDash report as a widget and its grid cell; undefined when NeoBoard has no such widget. */
function convertReport(
  report: NeoDashReport,
  defaultConnectionId: string,
  pageTargets: PageTarget[],
  notes: string[],
  ownSelectors: Map<string, Record<string, unknown>[]>,
): { widget: DashboardWidget; item: GridLayoutItem } | undefined {
  const originalType = report.type;
  // The type says `title: string`, but NeoDash exports can omit it and
  // the notes used to print "undefined".
  const title = report.title ?? "Untitled widget";
  if (UNSUPPORTED_TYPES.has(originalType)) {
    notes.push(
      '"' +
        title +
        '" (' +
        originalType +
        ") → unsupported in NeoBoard, skipped",
    );
    return undefined;
  }
  const widgetId = randomId();
  const chartType = CHART_TYPE_MAP[originalType] ?? "json";

  noteTypeDowngrade(originalType, title, notes);

  // Convert settings
  const reportSettings = report.settings ?? {};
  const clickAction = convertReportActions(
    reportSettings,
    notes,
    report.title,
    chartType === "table",
    pageTargets,
  );

  // Markdown and iframe widgets are content-only: NeoDash stored the
  // body / URL in `report.query`; NeoBoard reads it from
  // `settings.chartOptions` (card-container, editor), so move it there
  // and leave the widget's query empty (#2681).
  const isMarkdown = chartType === "markdown";
  const isContentOnly = isMarkdown || chartType === "iframe";
  if (isMarkdown && report.query) {
    notes.push('Imported markdown content for "' + report.title + '"');
  }

  // Options NeoBoard reads from `settings.chartOptions`, not the root.
  const selector =
    chartType === "parameter-select"
      ? convertSelector(report.query, reportSettings)
      : undefined;
  const chartOptions = buildChartOptions(report, chartType, selector);

  const widget: DashboardWidget = {
    id: widgetId,
    chartType,
    connectionId: defaultConnectionId,
    query:
      isContentOnly || selector ? "" : convertParamSyntax(report.query ?? ""),
    params: report.parameters ?? {},
    settings: {
      ...reportSettings,
      // Preserve report title as widget title
      ...(report.title ? { title: report.title } : {}),
      ...(Object.keys(chartOptions).length ? { chartOptions } : {}),
      ...mappedSettings(reportSettings, clickAction),
    },
  };

  if (selector) {
    const name = selector.parameterName as string;
    ownSelectors.set(name, [...(ownSelectors.get(name) ?? []), chartOptions]);
  }

  const item = gridItem(report, widgetId);
  return { widget, item };
}

/** The settings NeoBoard derives from a report's own: click action, styling, refresh, defaults. */
function mappedSettings(
  reportSettings: Record<string, unknown>,
  clickAction: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const stylingConfig = convertStyleRules(reportSettings);
  return {
    ...(clickAction ? { clickAction } : {}),
    ...(stylingConfig ? { stylingConfig } : {}),
    ...convertRefreshRate(reportSettings),
    ...convertParameterDefaults(reportSettings),
  };
}

function gridItem(report: NeoDashReport, id: string): GridLayoutItem {
  return {
    i: id,
    x: toFiniteNumber(report.x, 0),
    y: toFiniteNumber(report.y, 0),
    w: toFiniteNumber(report.width, 4),
    h: toFiniteNumber(report.height, 4),
  };
}

function toFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Every string of a widget that can hold a `$param_` reference: its query, and
 * the markdown body / iframe URL of a content-only widget (#2681).
 */
const CONTENT_KEYS = ["content", "url", "seedQuery"] as const;

function widgetParamStrings(w: DashboardWidget): string[] {
  const opts = (w.settings?.chartOptions ?? {}) as Record<string, unknown>;
  const seed = typeof opts.seedQuery === "string" ? opts.seedQuery : "";
  return [
    w.query ?? "",
    ...CONTENT_KEYS.map((k) => (typeof opts[k] === "string" ? opts[k] : "")),
    // `$param_search` in a seed is the text typed into the selector.
  ].map((q) => (q === seed ? q.replaceAll(/\$param_search(?!\w)/g, "") : q));
}

/** The parameters a selector's seed query reads besides its own and the typed text. */
function otherReads(opts: Record<string, unknown>): Set<string> {
  const reads = extractParamReferences([
    typeof opts.seedQuery === "string" ? opts.seedQuery : "",
  ]);
  reads.delete(opts.parameterName as string);
  reads.delete("search");
  return reads;
}

/**
 * The one other parameter a selector's seed query reads, which makes it a
 * cascade on that parameter; none when it reads zero or several. A multi-select
 * is never the parent: a cascade binds one value. Nor is a selector whose own
 * sole parent is this one: two selectors that cascade on each other would
 * clear each other on every pick.
 */
function soleParent(
  opts: Record<string, unknown>,
  pages: { widgets: DashboardWidget[] }[],
): string | undefined {
  const others = otherReads(opts);
  if (others.size !== 1) return undefined;
  const [name] = others;
  const own = opts.parameterName as string;
  const blocked = pages
    .flatMap((p) => p.widgets)
    .some((w) => {
      const o = w.settings?.chartOptions as Record<string, unknown> | undefined;
      if (o?.parameterName !== name) return false;
      if (o.parameterType === "multi-select") return true;
      const theirs = otherReads(o);
      return theirs.size === 1 && theirs.has(own);
    });
  return blocked ? undefined : name;
}

function rewriteWidgetParams(
  w: DashboardWidget,
  from: string,
  to: string,
): void {
  const rename = (q: string) => renameParam(q, `param_${from}`, `param_${to}`);
  if (w.query) w.query = rename(w.query);
  const opts = w.settings?.chartOptions as Record<string, unknown> | undefined;
  if (!opts) return;
  for (const k of CONTENT_KEYS) {
    const v = opts[k];
    // `$param_search` in a seed is the typed text, whatever a parameter is named.
    if (typeof v !== "string" || (k === "seedQuery" && from === "search")) {
      continue;
    }
    opts[k] = rename(v);
  }
}

/**
 * A number-range filter seeds `name = [min, max]`, `name_min` and `name_max`.
 * A NeoDash report uses the parameter as a scalar, so bind it to `_max`: the
 * default fills the slider's upper handle and reaches the query as a number.
 */
function bindToRangeMax(
  pages: { widgets: DashboardWidget[] }[],
  paramName: string,
): void {
  for (const w of pages.flatMap((p) => p.widgets)) {
    rewriteWidgetParams(w, paramName, `${paramName}_max`);
  }
}

/**
 * The name for a number-range filter. The range seeds `<name>_min` and
 * `<name>_max` into the parameter store, so when another parameter already
 * has one of those names (or the renamed name itself), append `_range` until
 * nothing clashes, and point the reports at the new name.
 */
function rangeFilterName(
  paramName: string,
  takenNames: Set<string>,
  pages: { widgets: DashboardWidget[] }[],
  notes: string[],
): string {
  let filterName = paramName;
  while (
    (filterName !== paramName && takenNames.has(filterName)) ||
    takenNames.has(`${filterName}_min`) ||
    takenNames.has(`${filterName}_max`)
  ) {
    filterName += "_range";
  }
  if (filterName === paramName) return paramName;
  for (const w of pages.flatMap((p) => p.widgets)) {
    rewriteWidgetParams(w, paramName, filterName);
  }
  notes.push(
    "Parameter $param_" +
      paramName +
      " renamed to $param_" +
      filterName +
      " because $param_" +
      paramName +
      "_min/_max are another parameter",
  );
  return filterName;
}

/**
 * An empty NeoDash default (`""`, `[]`) means "all": the selector becomes
 * optional and sends that empty value while unset, as its queries test for
 * (#2683). A multi-select given `""` (or the reverse) is optional only: the
 * value it could send is not the one of its type, so it sends `null`.
 */
function markEmptyMeansAll(
  opts: Record<string, unknown>,
  value: unknown,
): void {
  if (!(value === "" || (Array.isArray(value) && value.length === 0))) return;
  opts.optional = true;
  opts.emptyValue = value;
  // Not a value of the selector's type: send null, never a value it cannot hold.
  if (emptyValueOf(opts) === undefined) delete opts.emptyValue;
}

/**
 * The dashboard's own selector sets the parameter, so no second, empty one
 * sits beside it: it takes the NeoDash default. An empty one is optional
 * ("empty means all", #2683).
 */
function carryOwnDefaults(
  saved: ReadonlyMap<string, SavedValue>,
  ownSelectors: ReadonlyMap<string, Record<string, unknown>[]>,
): void {
  for (const [rawName, { value, optional }] of saved) {
    for (const opts of ownSelectors.get(rawName.replace(/^neodash_/, "")) ??
      []) {
      if (optional) opts.optional = true;
      if (isParamUnset(value)) markEmptyMeansAll(opts, value);
      else opts.defaultValue = value;
    }
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** An integer as NeoDash saves it: `{low, high}`, two 32-bit halves. */
const isSavedInteger = (v: unknown): v is { low: number; high: number } =>
  isRecord(v) &&
  Object.keys(v).length === 2 &&
  typeof v.low === "number" &&
  typeof v.high === "number";

/**
 * A number, or a saved integer. Undefined for anything else, or one too large
 * for a number.
 */
function readInteger(v: unknown): number | undefined {
  if (typeof v === "number") return v;
  if (!isSavedInteger(v)) return undefined;
  const n = v.high * 2 ** 32 + (v.low >>> 0);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** A date or datetime as NeoDash saves it, as the YYYY-MM-DD a Date selector stores. */
function readDate(v: Record<string, unknown>): string | undefined {
  const [year, month, day] = [v.year, v.month, v.day].map(readInteger);
  if (year === undefined || month === undefined || day === undefined) {
    return undefined;
  }
  if (year < 0 || year > 9999) return undefined;
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const pad = (n: number, width: number) => n.toString().padStart(width, "0");
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

/** A NeoDash parameter's saved value, as a NeoBoard selector can hold it. */
interface SavedValue {
  value: unknown;
  /** Set for a date, which looks like any other string once converted. */
  type?: ParameterSelectType;
  /** Saved as `{}`, no value: the selector sends `null` while empty (#2751). */
  optional?: true;
  /** Holds something NeoBoard cannot: left out, and said. */
  unknown?: true;
  /** A datetime whose time of day a Date selector cannot hold. */
  timeDropped?: true;
}

/** The values read from a list or a map, as one. */
function combine(read: SavedValue[], value: unknown): SavedValue {
  if (read.some((r) => r.unknown)) return { value: undefined, unknown: true };
  return {
    value,
    ...(read.some((r) => r.timeDropped) ? { timeDropped: true } : {}),
  };
}

function readList(items: unknown[]): SavedValue {
  // A list holding `{}` is not imported in part.
  const read = items.map((item) => {
    const saved = readSaved(item);
    return saved.optional ? { ...saved, unknown: true as const } : saved;
  });
  const list = combine(
    read,
    read.map((r) => r.value),
  );
  // Its selector stays a list, so a later pick still sends one.
  return list.unknown ? { ...list, type: "multi-select" } : list;
}

/** A map is kept, with the values in it read the same way. */
function readMap(map: Record<string, unknown>): SavedValue {
  const read = Object.entries(map).map(
    ([key, v]) => [key, readSaved(v)] as const,
  );
  return combine(
    read.map(([, r]) => r),
    Object.fromEntries(
      read.map(([key, r]) => [key, r.optional ? {} : r.value]),
    ),
  );
}

/** NeoDash saves some values as objects, which a selector would show as is. */
function readSaved(v: unknown): SavedValue {
  if (Array.isArray(v)) return readList(v);
  if (!isRecord(v)) return { value: v };
  if (Object.keys(v).length === 0) return { value: undefined, optional: true };
  if (isSavedInteger(v)) {
    const integer = readInteger(v);
    return integer === undefined
      ? { value: undefined, unknown: true }
      : { value: integer };
  }
  const date = readDate(v);
  if (!date) return readMap(v);
  const timed = [v.hour, v.minute, v.second].some((t) => !!readInteger(t));
  return {
    value: date,
    type: "date",
    ...(timed ? { timeDropped: true } : {}),
  };
}

/** Every saved parameter value, read once, with a note for what is lost. */
function readSavedValues(
  params: Record<string, unknown>,
  isUsed: (name: string) => boolean,
  notes: string[],
): Map<string, SavedValue> {
  return new Map(
    Object.entries(params).map(([rawName, raw]) => {
      const saved = readSaved(raw);
      const bare = rawName.replace(/^neodash_/, "");
      if (!isUsed(bare)) return [rawName, saved];
      const name = "$param_" + bare;
      if (saved.unknown) {
        notes.push(
          `Parameter ${name}: its saved value could not be imported, so it has no default`,
        );
      }
      if (saved.timeDropped) {
        notes.push(
          `Parameter ${name}: imported as a date, without its time of day`,
        );
      }
      return [rawName, saved];
    }),
  );
}

/**
 * Build the auto-generated "Filters" page from NeoDash's dashboard-wide
 * parameters. Returns null when no widgets would be created (no params
 * referenced in any query, or no params at all).
 *
 * Walks two sets:
 *   1. Defined in `nd.settings.parameters` → create widget if referenced;
 *      skip with note otherwise
 *   2. Referenced in queries but not defined → create with no default + warn
 */
function buildFiltersPage(
  ndParams: Record<string, unknown> | undefined,
  pages: { widgets: DashboardWidget[] }[],
  notes: string[],
  ownSelectors: ReadonlyMap<string, Record<string, unknown>[]>,
): {
  id: string;
  title: string;
  widgets: DashboardWidget[];
  gridLayout: GridLayoutItem[];
} | null {
  const params = ndParams ?? {};
  const referenced = extractParamReferences(
    pages.flatMap((p) => p.widgets.flatMap(widgetParamStrings)),
  );
  const definedNames = new Set(Object.keys(params));
  // Every parameter name in play, neodash_ prefix stripped, for clash checks.
  const takenNames = new Set([
    ...referenced,
    ...Object.keys(params).map((k) => k.replace(/^neodash_/, "")),
  ]);
  const widgets: DashboardWidget[] = [];
  const gridLayout: GridLayoutItem[] = [];

  const saved = readSavedValues(
    params,
    (name) => referenced.has(name) || ownSelectors.has(name),
    notes,
  );
  carryOwnDefaults(saved, ownSelectors);

  // 1. Iterate defined params: create if referenced, drop if not.
  for (const [rawName, { value, type, optional }] of saved) {
    const paramName = rawName.startsWith("neodash_")
      ? rawName.slice("neodash_".length)
      : rawName;

    // The dashboard's own selector sets it: no second, empty one beside it.
    if (ownSelectors.has(paramName)) continue;

    if (!referenced.has(paramName)) {
      notes.push(
        "Parameter $param_" +
          paramName +
          " was defined in NeoDash but never referenced in any query — skipped",
      );
      continue;
    }

    const paramType = type ?? inferParameterType(value);
    const filterName =
      paramType === "number-range"
        ? rangeFilterName(paramName, takenNames, pages, notes)
        : paramName;
    addFilterWidget(
      widgets,
      gridLayout,
      filterName,
      paramType,
      value,
      optional,
    );
    if (paramType === "number-range") bindToRangeMax(pages, filterName);
    notes.push(
      "Created parameter-select widget for $param_" +
        paramName +
        " (type: " +
        paramType +
        ")",
    );
  }

  // 2. Referenced but never defined: create with no default + warn.
  for (const paramName of referenced) {
    if (
      definedNames.has(paramName) ||
      definedNames.has("neodash_" + paramName) ||
      ownSelectors.has(paramName)
    ) {
      continue;
    }
    addFilterWidget(widgets, gridLayout, paramName, "select", undefined);
    notes.push(
      "Created parameter-select widget for $param_" +
        paramName +
        " with no default (referenced in query but not defined in NeoDash settings)",
    );
  }

  if (widgets.length === 0) return null;
  return {
    id: randomId(),
    title: "Filters",
    widgets,
    gridLayout,
  };
}

/**
 * Tile a new parameter-select widget into the Filters page grid.
 * Layout: 4 widgets per row at w=3, h=2 or 3 for a number range (Filters page is 12 cols wide).
 */
function addFilterWidget(
  widgets: DashboardWidget[],
  gridLayout: GridLayoutItem[],
  parameterName: string,
  parameterType: ParameterSelectType,
  defaultValue: unknown,
  optional?: true,
): void {
  const id = randomId();
  const index = widgets.length;
  const x = (index % 4) * 3;
  // A row starts below the tallest widget of the previous row.
  const row = Math.floor(index / 4);
  const y =
    row === 0
      ? 0
      : Math.max(
          ...gridLayout.slice((row - 1) * 4, row * 4).map((g) => g.y + g.h),
        );

  // The app reads a parameter-select widget's options from
  // settings.chartOptions (card-container, plugin, editor, apply-param-defaults).
  const chartOptions: Record<string, unknown> = {
    parameterName,
    parameterType,
    ...(optional ? { optional } : {}),
  };
  // Pre-populate the default when we know it. We don't try to reverse-engineer
  // the seed query for select-typed params from a hard-coded default; the user
  // can wire the seed query in the editor.
  if (defaultValue !== undefined) {
    chartOptions.defaultValue = defaultValue;
    markEmptyMeansAll(chartOptions, defaultValue);
  }
  if (parameterType === "number-range" && typeof defaultValue === "number") {
    // rangeMin/rangeMax must include defaultValue. CodeRabbit caught the
    // negative-default bug: a default of -5 with rangeMin=0 would be outside
    // the range. min(default, 0) keeps the floor at 0 for non-negative
    // defaults (common case) while widening for negatives.
    chartOptions.rangeMin = Math.min(defaultValue, 0);
    chartOptions.rangeMax = Math.max(defaultValue, 100);
  }

  widgets.push({
    id,
    chartType: "parameter-select",
    connectionId: "",
    query: "",
    params: {},
    settings: { title: parameterName, chartOptions },
  });
  // A number-range selector (inputs + slider) needs three rows (#2374).
  gridLayout.push({
    i: id,
    x,
    y,
    w: 3,
    h: parameterType === "number-range" ? 3 : 2,
  });
}
