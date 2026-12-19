/**
 * The pinned filter bar (#2625): one chip per selector parameter, set or not,
 * plus a chip for any filter only a click action or a URL sets. It replaces
 * the strip DashboardContainer drew (#2297), so those tests live here now.
 */
import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

// The popover editor pulls every chart plugin; these tests do not open it.
vi.mock("@/components/filter-selector-editor", () => ({
  filterSelectorEditor: () => undefined,
}));

// The seed query is the one network call: the test hands the bar its options.
const seedSpy = vi.hoisted(() => vi.fn());
vi.mock("@/components/parameters/use-seed-query-options", async (orig) => ({
  ...(await orig<object>()),
  useSeedQueryOptions: (...args: unknown[]) => {
    seedSpy(...args);
    return {
      options: [
        { value: "A", label: "Group A" },
        { value: "B", label: "Group B" },
      ],
    };
  },
}));

import { FilterBar } from "@/components/filter-bar";
import { useParameterStore } from "@/stores/parameter-store";
import type { ParameterSourceMap } from "@/lib/parameter/collect-parameter-names";

const selector = (
  widgetId: string,
  label: string,
  position: [number, number, number],
  pageId = "p1",
) => ({
  widgetId,
  widgetTitle: label,
  pageId,
  pageTitle: "Main",
  connectionId: "c",
  label,
  selector: { chartOptions: {}, position },
});
const sourceMap: ParameterSourceMap = {
  gallery_region: [selector("sel-r", "Region", [0, 0, 0])],
  decade: [selector("sel-d", "Decade", [0, 0, 6])],
  year: [selector("sel-y", "Year", [1, 0, 0], "p2")],
};

const onJump = vi.fn();
const bar = (map: ParameterSourceMap = sourceMap) => (
  <StrictMode>
    <FilterBar parameterSourceMap={map} onJump={onJump} />
  </StrictMode>
);
const set = (
  name: string,
  value: unknown,
  sourceType = "selector-widget",
  widgetId = "src-1",
) =>
  act(() =>
    useParameterStore
      .getState()
      .setParameter(
        name,
        value,
        "Widget A",
        name,
        "text",
        sourceType as "selector-widget",
        widgetId,
      ),
  );
const line = () => screen.getByRole("region", { name: "Active filters" });

beforeEach(() => {
  localStorage.removeItem("neoboard-filter-bar");
  useParameterStore.setState({ parameters: {}, defaultSeeds: [] });
  onJump.mockClear();
  seedSpy.mockClear();
});
afterEach(() => localStorage.removeItem("neoboard-filter-bar"));

describe("FilterBar", () => {
  it("shows a chip for every selector in page order, 'not set' until chosen", () => {
    render(bar());
    expect(screen.getAllByRole("listitem").map((c) => c.textContent)).toEqual([
      "Region: not set",
      "Decade: not set",
      "Year: not set",
    ]);
  });

  it("keeps the order when the last selector is set, and gives it a ×", () => {
    render(bar());
    set("year", "2026");
    expect(screen.getAllByRole("listitem").map((c) => c.textContent)).toEqual([
      "Region: not set",
      "Decade: not set",
      "Year: 2026",
    ]);
    expect(
      screen.getByRole("button", { name: "Remove Year filter" }),
    ).toBeInTheDocument();
  });

  it("shows a selector's default as a chip with no ×", () => {
    render(bar());
    set("decade", "1990s", "default");
    expect(screen.getByRole("button", { name: "Decade: 1990s" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Remove Decade filter" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear all" })).toBeNull();
  });

  it("names a chip by its selector's title, the one name on the page (#2232)", () => {
    render(bar());
    set("gallery_region", "EU");
    expect(line()).toHaveTextContent("Region: EU");
    expect(line()).not.toHaveTextContent("Gallery region");
  });

  it("adds a chip for a filter only a click action sets, after the selectors, while it is set", () => {
    render(bar());
    set("clicked", "x", "click-action");
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(4);
    expect(items[3].textContent).toBe("Clicked: x");
    fireEvent.click(
      screen.getByRole("button", { name: "Remove Clicked filter" }),
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("puts a ×'d selector back to its place as 'not set'", () => {
    render(bar());
    set("decade", "1990s");
    fireEvent.click(
      screen.getByRole("button", { name: "Remove Decade filter" }),
    );
    expect(
      screen.getByRole("button", { name: "Decade: not set" }),
    ).toBeVisible();
  });

  it("clears all parameters on Clear all", () => {
    render(bar());
    set("decade", "1990s");
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(useParameterStore.getState().parameters).toEqual({});
  });

  it("renders no bar with no selector and nothing set", () => {
    const { container } = render(bar({}));
    expect(container).toBeEmptyDOMElement();
  });

  it("shows a filter nothing declares, set from a URL", () => {
    render(bar({}));
    set("status", "active", "url");
    expect(line()).toHaveTextContent("Status: active");
  });

  it("jumps through onJump to the page that holds the selector", () => {
    render(bar());
    set("year", "2026", "selector-widget", "sel-y");
    fireEvent.click(screen.getByRole("button", { name: "Year: 2026" }));
    expect(onJump).toHaveBeenCalledWith("p2", "sel-y");
  });

  it("folds to a thin line when the stored preference is off, and opens from it", () => {
    localStorage.setItem("neoboard-filter-bar", "off");
    render(bar());
    set("decade", "1990s");
    const thin = screen.getByRole("button", {
      name: "Filters · 1 set · Decade: 1990s",
    });
    expect(screen.queryByRole("list")).toBeNull();
    fireEvent.click(thin);
    expect(localStorage.getItem("neoboard-filter-bar")).toBe("on");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("folds from the chevron and remembers it", () => {
    render(bar());
    fireEvent.click(
      screen.getByRole("button", { name: "Hide the filter bar" }),
    );
    expect(localStorage.getItem("neoboard-filter-bar")).toBe("off");
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("stays open when localStorage throws", () => {
    const spy = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    try {
      render(bar());
      expect(screen.getAllByRole("listitem")).toHaveLength(3);
    } finally {
      spy.mockRestore();
    }
  });

  it("labels a selector on a page not opened from its seed, the same way the selector does (#2655)", () => {
    const grouped: ParameterSourceMap = {
      group: [
        {
          ...selector("sel-g", "Group", [1, 0, 0], "p2"),
          selector: {
            chartOptions: { parameterType: "select", seedQuery: "RETURN 1" },
            position: [1, 0, 0],
          },
        },
      ],
    };
    render(bar(grouped));
    set("group", "A", "default");
    expect(line()).toHaveTextContent("Group: Group A");
    // A chip's label is a user waiting: its seed query runs at the interactive tier (#2733).
    expect(seedSpy.mock.calls.at(-1)?.[6]).toMatchObject({ interactive: true });
  });

  it("runs no seed query for a selector nothing has set a value for", () => {
    const grouped: ParameterSourceMap = {
      group: [
        {
          ...selector("sel-g", "Group", [1, 0, 0], "p2"),
          selector: {
            chartOptions: { parameterType: "select", seedQuery: "RETURN 1" },
            position: [1, 0, 0],
          },
        },
      ],
    };
    render(bar(grouped));
    expect(seedSpy).not.toHaveBeenCalled();
  });
});
