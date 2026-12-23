/**
 * What the viewer did to a chart — zoom window, hidden series, map centre —
 * has to survive the next option (#2777). Pure functions over ECharts options;
 * BaseChart applies them.
 */
type Part = Record<string, unknown>;

/** An ECharts component is one object or a list of them. */
const list = (value: unknown): Part[] =>
  [value ?? []].flat().filter(Boolean) as Part[];

/** Equal options. Functions always count as equal: a render makes new ones. */
export function sameContent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === "function") return typeof b === "function";
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (a instanceof Date)
    return b instanceof Date && a.getTime() === b.getTime();
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => k in b && sameContent((a as Part)[k], (b as Part)[k]))
  );
}

/** The kinds of series and axes: what makes it the same chart for the viewer. */
function frame(option: Part) {
  const types = (value: unknown) => list(value).map((part) => part.type);
  return {
    series: [...new Set(types(option.series))],
    x: types(option.xAxis),
    y: types(option.yAxis),
  };
}

/** The names a legend toggles: a pie's and a radar's entries are data items. */
const legendNames = (option: Part) =>
  list(option.series)
    .flatMap((s) =>
      s.type === "pie" || s.type === "radar" ? list(s.data) : [s],
    )
    .map((part) => part.name)
    .filter((name) => typeof name === "string");

const axisOf = (zoom: Part) => ("yAxisIndex" in zoom ? "y" : "x");

/** `next` with the view of `current` (the instance's getOption()) put into it. */
export function keepView(previous: Part, next: Part, current: Part): Part {
  if (!sameContent(frame(previous), frame(next))) return next;
  const kept: Part = { ...next };

  const zooms = list(next.dataZoom);
  if (zooms.length) {
    kept.dataZoom = zooms.map((zoom) => {
      const now = list(current.dataZoom).find(
        (z) => axisOf(z) === axisOf(zoom),
      );
      if (!now) return zoom;
      // A window the chart declares in values (the Gantt task list) stays in
      // values; any other stays in percent, so new rows still come into view.
      const inValues = zooms.some(
        (z) => axisOf(z) === axisOf(zoom) && "startValue" in z,
      );
      return inValues
        ? { ...zoom, startValue: now.startValue, endValue: now.endValue }
        : { ...zoom, start: now.start, end: now.end };
    });
  }

  // A choice that would hide every entry of the new rows is forgotten.
  const selected = list(current.legend)[0]?.selected as Part | undefined;
  if (
    next.legend &&
    selected &&
    legendNames(next).some((name) => selected[name] !== false)
  ) {
    const choose = (legend: Part) => ({ ...legend, selected });
    kept.legend = Array.isArray(next.legend)
      ? next.legend.map(choose)
      : choose(next.legend as Part);
  }

  const series = list(next.series);
  if (series.some((s) => s.type === "map")) {
    kept.series = series.map((s, i) => {
      const { center, zoom } = list(current.series)[i] ?? {};
      return s.type === "map" && center ? { ...s, center, zoom } : s;
    });
  }
  return kept;
}
