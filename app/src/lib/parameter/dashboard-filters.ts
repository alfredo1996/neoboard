import { parseIsoDate, parsePeriod } from "@neoboard/components/date-utils";
import type { ParameterEntry } from "@/stores/parameter-store";
import { paramLabel } from "@/lib/parameter/param-label";
import { dateChipText, emptyChipWord } from "@/lib/parameter/date-chip-text";
import { formatParameterValue } from "@/lib/parameter/format-parameter-value";
import type {
  ParameterSource,
  ParameterSourceMap,
} from "@/lib/parameter/collect-parameter-names";

/**
 * "on <page>", with the widget's title first only when it has a real one that
 * is not the filter's name (the chart type standing in for a title is not).
 */
const whereLine = (s: ParameterSource, label: string) =>
  s.untitled || s.widgetTitle.trim() === label
    ? `on ${s.pageTitle}`
    : `${s.widgetTitle.trim()} on ${s.pageTitle}`;

/** Sub-parameters a range selector sets beside its own value. */
const COMPANION_SUFFIXES = ["_from", "_to", "_min", "_max"];

/** Every parameter one clear of a filter removes: it and its range companions. */
export function filterClearNames(id: string): string[] {
  return [id, ...COMPANION_SUFFIXES.map((s) => id + s)];
}

export interface DashboardFilter {
  id: string;
  label: string;
  /** Formatted value; undefined while the filter is unset. */
  value?: string;
  /** "on <page>" or "<widget title> on <page>", when a widget on the dashboard sets it. */
  where?: string;
  sourceWidgetId?: string;
  pageId?: string;
  /** Still on the value its selector was configured with: nobody set it (#1851). */
  isDefault?: boolean;
  /** An empty optional selector: "All" is no value, so no "default" tag (#2628). */
  noFilter?: boolean;
  /** Hover text for a set filter: what set it. */
  title?: string;
  /**
   * The selector widget a chip opens (#2626): the one that set the current
   * value, else the first in page order; a click action's value falls back to
   * the selector. Absent when no selector widget sets the parameter.
   */
  selector?: {
    widgetId: string;
    pageId: string;
    connectionId: string;
    chartOptions: Record<string, unknown>;
    database?: string;
    /** The title the card shows, and its parent's, for the popover's labels. */
    label?: string;
    parentLabel?: string;
  };
}

/**
 * Every filter on the dashboard (#2297): the parameters its widgets set, plus
 * any set parameter no widget declares (a URL value). Set filters first, unset
 * after, each group by label. A range is one filter under its parent: its
 * `_from`/`_to`/`_min`/`_max` companions are not listed. A date reads the way
 * its field writes it, and an empty optional selector "All" / "Any time"
 * (#2628): the bar and the header menu say the same.
 */
export function buildDashboardFilters(
  sourceMap: ParameterSourceMap,
  parameters: Record<string, ParameterEntry>,
  locale?: string,
): DashboardFilter[] {
  const setNames = new Set(Object.keys(parameters));
  // A name a selector of its own defines is a filter, whatever it ends in.
  const isCompanion = (name: string) =>
    !sourceMap[name]?.some((s) => s.selector) &&
    COMPANION_SUFFIXES.some(
      (s) => name.endsWith(s) && setNames.has(name.slice(0, -s.length)),
    );
  const setEntries = Object.entries(parameters).filter(
    ([name]) => !isCompanion(name),
  );

  const make = (name: string, entry?: ParameterEntry): DashboardFilter => {
    const sources = sourceMap[name] ?? [];
    // A fullscreen card sets its value as "<id>--fullscreen": the widget is <id>.
    const setBy = entry?.sourceWidgetId?.split("--")[0];
    const source = sources.find((s) => s.widgetId === setBy) ?? sources[0];
    const picked =
      sources.find((s) => s.selector && s.widgetId === setBy) ??
      sources.find((s) => s.selector);
    const parentName = picked?.selector?.chartOptions.parentParameterName;
    return {
      id: name,
      selector: picked?.selector && {
        widgetId: picked.widgetId,
        pageId: picked.pageId,
        connectionId: picked.connectionId,
        ...picked.selector,
        label: picked.label,
        parentLabel:
          typeof parentName === "string" && parentName
            ? paramLabel(parentName, sourceMap)
            : undefined,
      },
      label: paramLabel(name, sourceMap),
      value: entry
        ? (entry.label ?? formatParameterValue(entry.value))
        : undefined,
      where: source
        ? whereLine(source, paramLabel(name, sourceMap))
        : undefined,
      sourceWidgetId: setBy ?? source?.widgetId,
      pageId: source?.pageId,
      isDefault: entry?.sourceType === "default",
      title: entry?.source ? `Set by ${entry.source}` : undefined,
    };
  };
  const byLabel = (a: DashboardFilter, b: DashboardFilter) =>
    a.label.localeCompare(b.label);

  const set = setEntries
    .map(([name, entry]) => withChipWords(make(name, entry), entry, locale))
    .sort(byLabel);
  const unset = Object.keys(sourceMap)
    .filter((name) => !setNames.has(name))
    .map((name) => withChipWords(make(name), undefined, locale))
    .sort(byLabel);
  return [...set, ...unset];
}

/**
 * The words a bar chip carries (#2628): a date as its field writes it, and an
 * empty optional selector as "All" / "Any time". It is "default" so it has no
 * remove button and does not count as a set filter.
 */
function withChipWords(
  f: DashboardFilter,
  entry: ParameterEntry | undefined,
  locale: string | undefined,
): DashboardFilter {
  const opts = f.selector?.chartOptions;
  if (!opts) return f;
  const dated =
    entry && dateChipText(asFieldValue(entry, opts), opts.granularity, locale);
  if (dated) return { ...f, value: dated };
  if (f.value !== undefined || opts.optional !== true) return f;
  return {
    ...f,
    value: emptyChipWord(opts.parameterType, locale),
    isDefault: true,
    noFilter: true,
  };
}

/**
 * A table click stores its date as text, under the words that were clicked
 * (#2799). On a date field a value that is a date reads as the field's own.
 */
function asFieldValue(
  entry: ParameterEntry,
  opts: Record<string, unknown>,
): ParameterEntry {
  const { type, value } = entry;
  const isDate =
    type === "text" &&
    opts.parameterType === "date" &&
    typeof value === "string" &&
    (parseIsoDate(value) ?? parsePeriod(value)) !== undefined;
  return isDate ? { ...entry, type: "date" } : entry;
}

const byPosition = (a: number[], b: number[]) =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || 0;

/**
 * What the pinned filter bar shows (#2625): one chip per selector parameter,
 * set or not, in the order the page lays them out (page, row, column; two
 * selectors on one parameter sit where the earlier is), so a chip never moves
 * when it is set. A filter only a click action or a URL sets follows them,
 * while it is set.
 */
export function buildFilterBar(
  sourceMap: ParameterSourceMap,
  parameters: Record<string, ParameterEntry>,
  locale?: string,
): DashboardFilter[] {
  const all = buildDashboardFilters(sourceMap, parameters, locale);
  const placed = all
    .filter((f) => f.selector)
    .map((f) => ({
      f,
      at: (sourceMap[f.id] ?? [])
        .flatMap((s) => (s.selector ? [s.selector.position] : []))
        .sort(byPosition)[0],
    }))
    // Equal positions fall back to the name, which setting a filter cannot change.
    .sort((a, b) => byPosition(a.at, b.at) || a.f.id.localeCompare(b.f.id));
  const rest = all.filter((f) => !f.selector && f.value !== undefined);
  return [...placed.map((p) => p.f), ...rest];
}
