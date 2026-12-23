import { render } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { BarChart } from "../bar-chart";

/**
 * #1546 — the bar chart latched a stale container width.
 *
 * `bar-chart.tsx` reads `width` (from `useContainerSize`) inside its option
 * memo but omitted it from that memo's dependency array. `useContainerSize`
 * starts at `{width: 0}` and only measures in its callback ref, so render 1
 * always has `width === 0` — and `buildCategoryAxisLabel` treats a falsy
 * `containerWidth` as "unknown", falling through to a *different* heuristic
 * (category count) than the one it uses when the width is known
 * (pixels-per-label). The two disagree at most sizes.
 *
 * So the chart mounted painting the count-based rotation and latched it: the
 * real width, arriving one commit later, could not dislodge it because the
 * only width-derived deps that WERE declared (`compact`, `hideLegend`) are
 * both guarded by `width > 0` and are therefore `false` at 0px and `false` at
 * 561px alike.
 *
 * The latch broke on the next change to any *other* dep — and `data` changes
 * identity on every keystroke in the widget editor, because `card-container`
 * recomputes the transform in its render body with no memo. Typing in the
 * query editor was what made the axis visibly snap from one angle to the
 * other, which is how the bug was reported.
 *
 * The two heuristics are picked so they disagree here: at 561px with 10
 * categories, pixels-per-label is 56.1 (→ 45°) while the count fallback for
 * `>= 8` categories is 30° — so a latched width shows up as a 30 where a 45
 * belongs.
 */

const mockSetOption = vi.fn();

vi.mock("echarts/core", () => {
  const use = vi.fn();
  const init = vi.fn(() => ({
    setOption: mockSetOption,
    getOption: () => ({}),
    resize: vi.fn(),
    dispose: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    showLoading: vi.fn(),
    hideLoading: vi.fn(),
    getZr: () => ({ on: vi.fn(), off: vi.fn(), setCursorStyle: vi.fn() }),
  }));
  const registerTheme = vi.fn();
  return { use, init, registerTheme, default: { use, init, registerTheme } };
});

// Under 400px the label budget is 10 characters; with the width unknown (0) it
// is 15. Rotation no longer depends on width (#2226), so the cut is the witness.
const CONTAINER_WIDTH = 561;
const NARROW_WIDTH = 300;
const WIDTH_BASED_CUT = "Category …";

/** 10 categories with labels past both budgets, so the two cuts disagree. */
function makeData() {
  return Array.from({ length: 10 }, (_, i) => ({
    label: `Category number ${i}`,
    value: (i + 1) * 10,
    other: i,
  }));
}

/** What the settled axis does to the first label. */
function cutFirstLabel() {
  return latestOptions().xAxis.axisLabel.formatter("Category number 0");
}

/** The option handed to ECharts most recently — i.e. the settled state. */
function latestOptions() {
  const calls = mockSetOption.mock.calls;
  return calls[calls.length - 1][0];
}

const original = {
  width: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth"),
  height: Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetHeight",
  ),
};

// jsdom reports 0 for every layout box, which is exactly the width the bug
// latches onto — so it has to be stubbed for the measured branch to run at all.
beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    value: CONTAINER_WIDTH,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    value: 300,
  });
});

afterAll(() => {
  if (original.width)
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", original.width);
  if (original.height)
    Object.defineProperty(
      HTMLElement.prototype,
      "offsetHeight",
      original.height,
    );
});

describe("BarChart container width (#1546)", () => {
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      value: NARROW_WIDTH,
    });
  });

  it("settles on the width-based label cut, not the unknown-width fallback", () => {
    render(<BarChart data={makeData()} />);
    expect(cutFirstLabel()).toBe(WIDTH_BASED_CUT);
  });

  it("does not change the axis labels when only the data identity changes", () => {
    const { rerender } = render(<BarChart data={makeData()} />);
    const settled = cutFirstLabel();

    // Same content, new array identity — what every keystroke in the widget
    // editor produces upstream. Nothing the user can see has changed, so
    // nothing about the axis may change either.
    rerender(<BarChart data={makeData()} />);

    expect(cutFirstLabel()).toBe(settled);
  });

  // The same latch, on another memo-read prop. legendPosition was the original
  // vehicle for this guard; it was deleted in #1592, so the guard rides on
  // showLegend instead — the bug class is an omitted memo dep, not that one
  // prop.
  it("applies a showLegend change on its own", () => {
    const data = makeData();
    const { rerender } = render(<BarChart data={data} showLegend />);
    expect(latestOptions().legend).toBeDefined();

    rerender(<BarChart data={data} showLegend={false} />);
    expect(latestOptions().legend).toBeUndefined();
  });
});

describe("BarChart horizontal category labels (#1420)", () => {
  // Movie Highlights -> "Top actors by film count": ten names, several past
  // the old 15-char cut.
  const actors = [
    "Tom Hanks",
    "Keanu Reeves",
    "Hugo Weaving",
    "Jack Nicholson",
    "Meg Ryan",
    "Tom Cruise",
    "Carrie-Anne Moss",
    "Laurence Fishburne",
    "Cuba Gooding Jr.",
    "Kevin Bacon",
  ].map((label, i) => ({ label, value: 10 - i }));

  it("leaves the labels unrotated and untruncated by default", () => {
    render(<BarChart data={actors} orientation="horizontal" />);
    const { axisLabel, nameGap } = latestOptions().yAxis;
    expect(axisLabel.rotate).toBe(0);
    // Cut to the left gutter by ECharts, with no character cut of its own.
    expect(axisLabel).toMatchObject({
      overflow: "truncate",
      hideOverlap: true,
    });
    expect(axisLabel.interval).toBeUndefined();
    expect(axisLabel.formatter).toBeUndefined();
    expect(nameGap).toBe(30);
  });

  // Level labels fill the left gutter, and `containLabel` switches off
  // ECharts' own name-vs-label overlap move while leaving the name out of the
  // contained area. Containing "all" turns the move back on and keeps the
  // moved name on the canvas; a bigger nameGap alone pushes it off the left
  // edge instead (checked with a real ECharts SSR render).
  it("lays the grid out around the axis name as well as the labels", () => {
    render(
      <BarChart data={actors} orientation="horizontal" yAxisLabel="Actor" />,
    );
    const { grid, yAxis } = latestOptions();
    expect(yAxis.name).toBe("Actor");
    expect(grid).toMatchObject({
      containLabel: false,
      outerBoundsMode: "same",
      outerBoundsContain: "all",
    });
  });

  it("keeps the vertical grid as it was", () => {
    render(<BarChart data={actors} xAxisLabel="Actor" />);
    expect(latestOptions().grid.containLabel).toBe(true);
    expect(latestOptions().grid.outerBoundsContain).toBeUndefined();
  });

  it("leaves the same data vertical unrotated too (#337, #2226)", () => {
    render(<BarChart data={actors} />);
    expect(latestOptions().xAxis.axisLabel.rotate).toBe(0);
    expect(latestOptions().xAxis.nameGap).toBe(30);
  });

  it.each(["vertical", "horizontal"] as const)(
    "honours an explicit rotation when %s",
    (orientation) => {
      render(
        <BarChart
          data={actors}
          orientation={orientation}
          axisLabelRotation={20}
        />,
      );
      const axis =
        orientation === "horizontal"
          ? latestOptions().yAxis
          : latestOptions().xAxis;
      expect(axis.axisLabel.rotate).toBe(20);
      expect(axis.nameGap).toBe(50);
    },
  );
});
