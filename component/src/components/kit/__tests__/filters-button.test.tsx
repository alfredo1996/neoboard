import * as React from "react";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { FiltersButton, type FiltersButtonItem } from "../filters-button";
import { FilterStrip } from "../filter-strip";

const item = (
  i: number,
  value?: string,
  extra: Partial<FiltersButtonItem> = {},
): FiltersButtonItem => ({
  id: `p${i}`,
  label: `Filter ${i}`,
  value,
  where: `on Page ${i}`,
  onSelect: () => {},
  ...extra,
});

function open(items: FiltersButtonItem[]) {
  const props = { onClear: vi.fn(), onClearAll: vi.fn() };
  render(<FiltersButton items={items} {...props} />);
  fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
  return props;
}

const many = (n: number) => Array.from({ length: n }, (_, i) => item(i));

describe("FiltersButton", () => {
  it("is absent on a dashboard with no filters", () => {
    const { container } = render(
      <FiltersButton items={[]} onClear={() => {}} onClearAll={() => {}} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("counts the filters that are set", () => {
    render(
      <FiltersButton
        items={[item(1, "a"), item(2), item(3, "c")]}
        onClear={() => {}}
        onClearAll={() => {}}
      />,
    );
    expect(screen.getByLabelText("2 set")).toHaveTextContent("2");
  });

  it("compact keeps the word and the count in the button's name (#2353)", () => {
    render(
      <FiltersButton
        items={[item(1, "a"), item(2)]}
        onClear={() => {}}
        onClearAll={() => {}}
        compact
      />,
    );
    // The word is only visually hidden: a compact button that dropped it
    // would be named "1 set".
    expect(
      screen.getByRole("button", { name: /^Filters/ }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("1 set")).toHaveTextContent("1");
  });

  it("shows no count when none is set", () => {
    render(
      <FiltersButton
        items={[item(1)]}
        onClear={() => {}}
        onClearAll={() => {}}
      />,
    );
    expect(screen.queryByLabelText(/ set$/)).toBeNull();
  });

  it("lists set filters first, then unset ones as Not set, with where each is set", () => {
    open([item(1), item(2, "x"), item(3), item(4, "y")]);
    const rows = within(
      screen.getByRole("dialog", { name: "Filters" }),
    ).getAllByRole("listitem");
    expect(rows.map((r) => /Filter \d/.exec(r.textContent ?? "")?.[0])).toEqual(
      ["Filter 2", "Filter 4", "Filter 1", "Filter 3"],
    );
    expect(rows[0]).toHaveTextContent("x");
    expect(rows[0]).toHaveTextContent("on Page 2");
    expect(rows[2]).toHaveTextContent("Not set");
    expect(rows[2]).not.toHaveTextContent("Any");
  });

  it("has no search box at 8 filters", () => {
    open(many(8));
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("has a search box at 9 filters, and it narrows the list", () => {
    open(many(9));
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a filter" }), {
      target: { value: "filter 7" },
    });
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("Filter 7");
  });

  it("draws its search box as a field, on the Mist fill (#2367)", () => {
    open(many(9));
    expect(
      screen.getByRole("searchbox", { name: "Find a filter" }),
    ).toHaveClass("bg-field", "border-input");
  });

  it("caps the list height so it scrolls", () => {
    open([item(1, "a")]);
    const tokens = screen.getByTestId("filters-scroll").className.split(/\s+/);
    expect(tokens).toContain("max-h-[300px]");
    expect(tokens).toContain("overflow-y-auto");
  });

  it("jumps to a filter's selector and closes", () => {
    const onSelect = vi.fn();
    open([item(1, "a", { onSelect })]);
    fireEvent.click(
      screen.getByRole("button", { name: "Go to Filter 1 selector" }),
    );
    expect(onSelect).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("clears one filter with its ×, offered only on set filters", () => {
    const { onClear } = open([item(1, "a"), item(2)]);
    expect(screen.queryByRole("button", { name: "Clear Filter 2" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear Filter 1" }));
    expect(onClear).toHaveBeenCalledWith("p1");
  });

  it("clears all", () => {
    const { onClearAll } = open([item(1, "a")]);
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(onClearAll).toHaveBeenCalledOnce();
  });

  it("leaves an untouched default out of the badge, and tags it in its own group", () => {
    open([item(1, "a"), item(2, "Europe", { isDefault: true }), item(3)]);
    const badge = screen.getByRole("button", { name: /^Filters/ });
    expect(within(badge).getByLabelText("1 set")).toBeInTheDocument();
    expect(screen.getByText("1 of 3 set")).toBeInTheDocument();
    const defaults = within(screen.getByRole("list", { name: "Default" }));
    expect(defaults.getByText("Europe")).toBeInTheDocument();
    expect(defaults.getByText("default")).toBeInTheDocument();
    const set = within(screen.getByRole("list", { name: "Set" }));
    expect(set.queryByText("default")).toBeNull();
    // Clearing a default re-seeds it: no × on a row that holds one.
    expect(screen.queryByRole("button", { name: "Clear Filter 2" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Clear Filter 1" }),
    ).toBeInTheDocument();
  });

  it("shows no badge when only defaults are in place", () => {
    open([item(1, "Europe", { isDefault: true })]);
    expect(screen.queryByLabelText(/ set$/)).toBeNull();
  });

  it("heads the list with Set and Not set, only for groups that have rows", () => {
    open([item(1), item(2, "x")]);
    expect(screen.getByText("Set")).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Not set" })).toBeInTheDocument();
  });

  it("makes each group a list named by its heading", () => {
    open([item(1), item(2, "x"), item(3, "y")]);
    const set = within(screen.getByRole("list", { name: "Set" }));
    const unset = within(screen.getByRole("list", { name: "Not set" }));
    expect(
      set
        .getAllByRole("listitem")
        .map((r) => /Filter \d/.exec(r.textContent ?? "")?.[0]),
    ).toEqual(["Filter 2", "Filter 3"]);
    expect(
      unset
        .getAllByRole("listitem")
        .map((r) => /Filter \d/.exec(r.textContent ?? "")?.[0]),
    ).toEqual(["Filter 1"]);
  });

  it("has no Set heading when nothing is set", () => {
    open([item(1)]);
    expect(screen.queryByText("Set")).toBeNull();
    expect(screen.getByRole("list", { name: "Not set" })).toBeInTheDocument();
  });

  it("finds a filter by its value as well as its name, and says when nothing matches", () => {
    open([...many(8), item(9, "Western EU")]);
    const box = screen.getByRole("searchbox", { name: "Find a filter" });
    fireEvent.change(box, { target: { value: "western" } });
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("Filter 9");
    fireEvent.change(box, { target: { value: "zzz" } });
    expect(screen.getByText("No filter matches")).toBeInTheDocument();
  });

  it("keeps focus on the row after its × is pressed, since the row turns into Not set", () => {
    open([item(1, "a"), item(2, "b")]);
    fireEvent.click(screen.getByRole("button", { name: "Clear Filter 2" }));
    expect(
      screen.getByRole("button", { name: "Go to Filter 2 selector" }),
    ).toHaveFocus();
  });

  it("keeps focus on the row when clearing it moves it from Set to Not set", () => {
    const props = { onClear: vi.fn(), onClearAll: vi.fn() };
    const { rerender } = render(
      <FiltersButton items={[item(1, "a"), item(2, "b")]} {...props} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
    fireEvent.click(screen.getByRole("button", { name: "Clear Filter 1" }));
    // The app sorts set filters first, so the cleared row changes group.
    rerender(<FiltersButton items={[item(2, "b"), item(1)]} {...props} />);
    expect(
      screen.getByRole("button", { name: "Go to Filter 1 selector" }),
    ).toHaveFocus();
  });

  it("keeps focus on the menu's row when the filter bar, earlier on the page, shows a chip for the same filter (#2625)", () => {
    const props = { onClear: vi.fn(), onClearAll: vi.fn() };
    const page = (items: FiltersButtonItem[]) => (
      <>
        <FilterStrip
          filters={[{ id: "p1", label: "Filter 1", value: "a" }]}
          onRemove={() => {}}
          onClearAll={() => {}}
        />
        <FiltersButton items={items} {...props} />
      </>
    );
    const { rerender } = render(page([item(1, "a"), item(2, "b")]));
    fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
    fireEvent.click(screen.getByRole("button", { name: "Clear Filter 1" }));
    rerender(page([item(2, "b"), item(1)]));
    expect(
      screen.getByRole("button", { name: "Go to Filter 1 selector" }),
    ).toHaveFocus();
  });

  it("names the jump button short and describes it with the value and where", () => {
    open([item(1, "1990s")]);
    const jump = screen.getByRole("button", {
      name: "Go to Filter 1 selector",
    });
    expect(jump).toHaveAccessibleName("Go to Filter 1 selector");
    expect(jump).toHaveAccessibleDescription("1990s on Page 1");
  });

  it("puts the full value in the jump button's title, since it covers the row", () => {
    open([item(1, "a very long value")]);
    expect(
      screen.getByRole("button", { name: "Go to Filter 1 selector" }),
    ).toHaveAttribute("title", "Filter 1: a very long value");
  });

  it("titles the value with the full text only where no jump button carries it", () => {
    open([
      item(1, "a very long value", { onSelect: undefined }),
      item(2, "another long value"),
    ]);
    const [plain, jump] = screen.getAllByRole("listitem");
    expect(plain.querySelector("[data-filter-value]")).toHaveAttribute(
      "title",
      "Filter 1: a very long value",
    );
    expect(jump.querySelector("[data-filter-value]")).not.toHaveAttribute(
      "title",
    );
  });

  it("opens a row's editor beside it, keeps the menu open and does not jump", () => {
    const onSelect = vi.fn();
    open([
      item(1, "a", {
        onSelect,
        editor: () => <p>the editor</p>,
      }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Change Filter 1" }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByText("the editor")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Filters" })).toBeInTheDocument();
  });

  it("an editor that sets its filter stays open while the row changes group, and focus returns to the row on close", () => {
    function Harness() {
      const [v, setV] = React.useState<string | undefined>(undefined);
      return (
        <FiltersButton
          items={[
            item(1, v, {
              editor: () => (
                <button type="button" onClick={() => setV("EU")}>
                  tick
                </button>
              ),
            }),
            item(2, "x"),
          ]}
          onClear={() => {}}
          onClearAll={() => {}}
        />
      );
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
    fireEvent.click(screen.getByRole("button", { name: "Change Filter 1" }));
    fireEvent.click(screen.getByRole("button", { name: "tick" }));
    // The row now reads "EU" (it was "Not set"): its editor is still there.
    expect(screen.getByRole("button", { name: "tick" })).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Filter 1" }),
    ).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Filter 1" }), {
      key: "Escape",
    });
    expect(screen.queryByRole("dialog", { name: "Filter 1" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Change Filter 1" }),
    ).toHaveFocus();
  });

  it("the row being edited stays listed when its new value no longer matches the search", () => {
    function Harness() {
      const [v, setV] = React.useState("EU");
      return (
        <FiltersButton
          items={[
            ...many(8).map((it, i) => ({ ...it, id: `q${i}`, value: "EU" })),
            item(9, v, {
              editor: () => (
                <button type="button" onClick={() => setV("US")}>
                  tick
                </button>
              ),
            }),
          ]}
          onClear={() => {}}
          onClearAll={() => {}}
        />
      );
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a filter" }), {
      target: { value: "EU" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Change Filter 9" }));
    fireEvent.click(screen.getByRole("button", { name: "tick" }));
    expect(screen.getByRole("button", { name: "tick" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(9);
  });

  it("a row that opens an editor shows no jump arrow", () => {
    open([item(1, "a", { editor: () => <p>the editor</p> })]);
    expect(
      screen.getByRole("listitem").querySelector("[data-filter-arrow]"),
    ).toBeNull();
  });

  it("offers no jump, arrow or Go to name on a row that cannot jump", () => {
    open([item(1, "a", { onSelect: undefined })]);
    expect(screen.queryByRole("button", { name: /^Go to/ })).toBeNull();
    const li = screen.getByRole("listitem");
    expect(li.querySelector("[data-filter-arrow]")).toBeNull();
    expect(li).toHaveTextContent("Filter 1");
  });

  it("hides the → from assistive tech", () => {
    open([item(1, "a")]);
    const jump = screen.getByRole("button", {
      name: "Go to Filter 1 selector",
    });
    expect(
      jump.closest("li")!.querySelector("[data-filter-arrow]"),
    ).toHaveAttribute("aria-hidden", "true");
  });

  it("offers no switch when the app gave no handler", () => {
    open([item(1, "a")]);
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it.each([true, false])(
    "the Show filter bar switch reflects %s and toggles it",
    (shown) => {
      const onShowChange = vi.fn();
      render(
        <FiltersButton
          items={[item(1, "a")]}
          onClear={() => {}}
          onClearAll={() => {}}
          barShown={shown}
          onShowChange={onShowChange}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
      const sw = screen.getByRole("switch", { name: "Show filter bar" });
      expect(sw).toHaveAttribute("aria-checked", String(shown));
      fireEvent.click(sw);
      expect(onShowChange).toHaveBeenCalledWith(!shown);
    },
  );
});
