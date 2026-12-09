import {
  render,
  screen,
  fireEvent,
  act,
  waitFor,
} from "@testing-library/react";
import { StrictMode, useState } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { FilterStrip, type FilterStripFilter } from "../filter-strip";

const filters = [
  { id: "decade", label: "Decade", value: "1990s" },
  { id: "actor", label: "Actor", value: "Tom Hanks" },
];

function renderStrip(over: object = {}) {
  const props = { onRemove: vi.fn(), onClearAll: vi.fn(), ...over };
  render(<FilterStrip filters={filters} {...props} />);
  return props;
}

function stubSizes(scrollWidth: number, clientWidth: number) {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(
    scrollWidth,
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
    clientWidth,
  );
}

afterEach(() => vi.restoreAllMocks());

describe("FilterStrip", () => {
  it("renders nothing while no filter is set", () => {
    const { container } = render(
      <FilterStrip filters={[]} onRemove={() => {}} onClearAll={() => {}} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("words a chip 'Name: value' with a named remove button", () => {
    renderStrip();
    expect(screen.getAllByRole("listitem")[0].textContent).toBe(
      "Decade: 1990s",
    );
    expect(
      screen.getByRole("button", { name: "Remove Decade filter" }),
    ).toBeInTheDocument();
  });

  it("cuts a value over 24 characters with an ellipsis and keeps the full text on the chip title", () => {
    const long = "A".repeat(30);
    render(
      <FilterStrip
        filters={[{ id: "x", label: "Title", value: long }]}
        onRemove={() => {}}
        onClearAll={() => {}}
      />,
    );
    expect(screen.getByRole("listitem").textContent).toBe(
      `Title: ${"A".repeat(24)}…`,
    );
    expect(screen.getByTitle(`Title: ${long}`)).toBeInTheDocument();
  });

  it("does not cut a value of exactly 24 characters", () => {
    const v = "B".repeat(24);
    render(
      <FilterStrip
        filters={[{ id: "x", label: "T", value: v }]}
        onRemove={() => {}}
        onClearAll={() => {}}
      />,
    );
    expect(screen.getByRole("listitem").textContent).toBe(`T: ${v}`);
  });

  it("stays one line: the chips scroll sideways and never wrap", () => {
    renderStrip();
    const tokens = screen.getByRole("list").className.split(/\s+/);
    expect(tokens).toContain("overflow-x-auto");
    expect(tokens).toContain("flex-nowrap");
    expect(tokens).not.toContain("flex-wrap");
  });

  it("removes one filter by id and clears all", () => {
    const { onRemove, onClearAll } = renderStrip();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove Actor filter" }),
    );
    expect(onRemove).toHaveBeenCalledWith("actor");
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(onClearAll).toHaveBeenCalledOnce();
  });

  it("selects from the chip text", () => {
    const onSelect = vi.fn();
    render(
      <FilterStrip
        filters={[{ ...filters[0], onSelect }]}
        onRemove={() => {}}
        onClearAll={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Decade: 1990s" }));
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it("opens the editor under the chip, without jumping, and the × still clears", () => {
    const onSelect = vi.fn();
    const props = {
      onRemove: vi.fn(),
      onClearAll: vi.fn(),
    };
    render(
      <FilterStrip
        filters={[
          {
            ...filters[0],
            onSelect,
            editor: ({ close }) => (
              <button type="button" onClick={close}>
                the editor
              </button>
            ),
          },
        ]}
        {...props}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Decade: 1990s" }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Decade" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "the editor" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove Decade filter" }),
    );
    expect(props.onRemove).toHaveBeenCalledWith("decade");
  });

  it("hands focus back to the chip without scrolling to it", async () => {
    render(
      <FilterStrip
        filters={[{ ...filters[0], editor: () => <p>the editor</p> }]}
        onRemove={() => {}}
        onClearAll={() => {}}
      />,
    );
    const chip = screen.getByRole("button", { name: "Decade: 1990s" });
    fireEvent.click(chip);
    const focus = vi.spyOn(chip, "focus");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() =>
      expect(focus).toHaveBeenCalledWith({ preventScroll: true }),
    );
  });

  it("puts focus in the editor's search box on open, so typing goes into it", async () => {
    render(
      <FilterStrip
        filters={[
          {
            ...filters[0],
            editor: () => (
              <div>
                <button type="button">Go to selector</button>
                <input aria-label="Search" />
              </div>
            ),
          },
        ]}
        onRemove={() => {}}
        onClearAll={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Decade: 1990s" }));
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Search" })).toHaveFocus(),
    );
  });

  it("opens nothing on a chip without an editor", () => {
    renderStrip();
    fireEvent.click(screen.getByText("Decade:"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows no arrows when everything fits", () => {
    stubSizes(300, 300);
    renderStrip();
    expect(screen.queryByLabelText("More filters")).toBeNull();
    expect(screen.queryByLabelText("Earlier filters")).toBeNull();
  });

  it("shows only the forward arrow at the start of an overflowing strip, then the back one once scrolled", () => {
    stubSizes(900, 300);
    renderStrip();
    expect(screen.getByLabelText("More filters")).toBeInTheDocument();
    expect(screen.queryByLabelText("Earlier filters")).toBeNull();
    const list = screen.getByRole("list");
    act(() => {
      list.scrollLeft = 200;
      fireEvent.scroll(list);
    });
    expect(screen.getByLabelText("Earlier filters")).toBeInTheDocument();
    act(() => {
      list.scrollLeft = 600;
      fireEvent.scroll(list);
    });
    expect(screen.queryByLabelText("More filters")).toBeNull();
  });

  it("scrolls by most of a view when an arrow is pressed", () => {
    stubSizes(900, 300);
    renderStrip();
    const by = vi.fn();
    screen.getByRole("list").scrollBy = by;
    fireEvent.click(screen.getByLabelText("More filters"));
    expect(by).toHaveBeenCalledWith({ left: 240, behavior: "smooth" });
  });

  it("keeps the arrows out of the tab order and the accessibility tree: Tab already reaches every chip", () => {
    stubSizes(900, 300);
    renderStrip();
    const more = screen.getByLabelText("More filters");
    expect(more).toHaveAttribute("tabindex", "-1");
    expect(more).toHaveAttribute("aria-hidden", "true");
  });

  it("mutes the name in a chip", () => {
    renderStrip();
    expect(screen.getByText("Decade:")).toHaveClass("text-muted-foreground");
  });

  it("keeps the full value in the title next to where it was set", () => {
    const value = "a".repeat(30);
    render(
      <FilterStrip
        filters={[{ id: "x", label: "Name", value, title: "Set by Selector" }]}
        onRemove={() => {}}
        onClearAll={() => {}}
      />,
    );
    expect(screen.getByRole("listitem")).toHaveAttribute(
      "title",
      `Name: ${value}\nSet by Selector`,
    );
  });
});

describe("FilterStrip: every selector has a chip (#2625)", () => {
  const noop = { onRemove: () => {}, onClearAll: () => {} };
  const trio = [
    { id: "a", label: "Region", value: "North" },
    { id: "b", label: "Year", value: "2026", isDefault: true },
    { id: "c", label: "Segment" },
  ];

  it.each([
    ["differs from its default", 0, "Region: North", true, false],
    ["holds its default", 1, "Year: 2026", false, false],
    ["has no value", 2, "Segment: not set", false, true],
  ])("a filter that %s", (_n, i, text, hasRemove, dashed) => {
    render(<FilterStrip filters={trio} {...noop} />);
    const chip = screen.getAllByRole("listitem")[i];
    expect(chip.textContent).toBe(text);
    expect(!!chip.querySelector('button[aria-label^="Remove"]')).toBe(
      hasRemove,
    );
    expect(chip.className.includes("border-dashed")).toBe(dashed);
  });

  it("labels the line 'Filters'", () => {
    render(<FilterStrip filters={trio} {...noop} />);
    expect(screen.getByText("Filters")).toBeInTheDocument();
    expect(screen.queryByText("Filtered by")).toBeNull();
  });

  it("shows Clear all only while something differs from its default", () => {
    const { rerender } = render(<FilterStrip filters={trio} {...noop} />);
    expect(screen.getByRole("button", { name: "Clear all" })).toBeVisible();
    rerender(<FilterStrip filters={trio.slice(1)} {...noop} />);
    expect(screen.queryByRole("button", { name: "Clear all" })).toBeNull();
  });

  it("folds to a thin line naming what is set, and the line opens it again", () => {
    const onExpandedChange = vi.fn();
    render(
      <FilterStrip
        filters={trio}
        {...noop}
        expanded={false}
        onExpandedChange={onExpandedChange}
      />,
    );
    expect(screen.queryByRole("list")).toBeNull();
    const line = screen.getByRole("button", {
      name: /Filters · 1 set · Region: North/,
    });
    expect(line).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(line);
    expect(onExpandedChange).toHaveBeenCalledWith(true);
  });

  it("says 'none set' on the thin line when nothing differs", () => {
    render(
      <FilterStrip
        filters={trio.slice(1)}
        {...noop}
        expanded={false}
        onExpandedChange={() => {}}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Filters · none set" }),
    ).toBeInTheDocument();
  });

  it("folds from the chevron", () => {
    const onExpandedChange = vi.fn();
    render(
      <FilterStrip
        filters={trio}
        {...noop}
        onExpandedChange={onExpandedChange}
      />,
    );
    const chevron = screen.getByRole("button", {
      name: "Hide the filter bar",
    });
    expect(chevron).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(chevron);
    expect(onExpandedChange).toHaveBeenCalledWith(false);
  });

  it("keeps a chip's popover open, and its focus inside, when its last value is unticked", () => {
    const editor = () => <input aria-label="search" />;
    const view = (value?: string) => (
      <StrictMode>
        <FilterStrip
          filters={[{ id: "a", label: "Region", value, editor }]}
          {...noop}
        />
      </StrictMode>
    );
    const { rerender } = render(view("North"));
    fireEvent.click(screen.getByRole("button", { name: "Region: North" }));
    screen.getByLabelText("search").focus();
    rerender(view(undefined));
    expect(screen.getByRole("dialog", { name: "Region" })).toBeInTheDocument();
    expect(screen.getByLabelText("search")).toHaveFocus();
    expect(
      screen.getByRole("button", { name: "Region: not set" }),
    ).toBeVisible();
  });
});

describe("FilterStrip: focus follows what the user pressed (#2625)", () => {
  // The parent decides what a press does: a chip that goes, or one that stays
  // as "not set"; `menu` stands in for the Filters menu's switch.
  const base: FilterStripFilter[] = [
    { id: "a", label: "Region", value: "North", onSelect: () => {} },
    { id: "b", label: "Year", value: "2026", onSelect: () => {} },
    { id: "c", label: "Tier", value: "Gold", onSelect: () => {} },
  ];
  function Harness({ stays }: Readonly<{ stays: boolean }>) {
    const [filters, setFilters] = useState(base);
    const [expanded, setExpanded] = useState(true);
    return (
      <>
        <button onClick={() => setExpanded((e) => !e)}>menu</button>
        <FilterStrip
          filters={filters}
          expanded={expanded}
          onExpandedChange={setExpanded}
          onRemove={(id) =>
            setFilters((fs) =>
              stays
                ? fs.map((f) => (f.id === id ? { ...f, value: undefined } : f))
                : fs.filter((f) => f.id !== id),
            )
          }
          onClearAll={() =>
            setFilters((fs) => fs.map((f) => ({ ...f, value: undefined })))
          }
        />
      </>
    );
  }
  const remove = (name: string) => {
    const x = screen.getByRole("button", { name: `Remove ${name} filter` });
    x.focus();
    fireEvent.click(x);
  };

  it("hands focus to the next chip when the chip goes", () => {
    render(<Harness stays={false} />);
    remove("Region");
    expect(screen.getByRole("button", { name: /Year: 2026/ })).toHaveFocus();
  });

  it("keeps focus on the chip's own text when it stays as 'not set'", () => {
    render(<Harness stays />);
    remove("Year");
    expect(screen.getByRole("button", { name: "Year: not set" })).toHaveFocus();
  });

  it("puts focus on the first chip when Clear all goes away", () => {
    render(<Harness stays />);
    const clear = screen.getByRole("button", { name: "Clear all" });
    clear.focus();
    fireEvent.click(clear);
    expect(
      screen.getByRole("button", { name: "Region: not set" }),
    ).toHaveFocus();
  });

  it("follows the chevron both ways, and only when the chevron was used", () => {
    render(<Harness stays />);
    fireEvent.click(
      screen.getByRole("button", { name: "Hide the filter bar" }),
    );
    expect(screen.getByRole("button", { name: /^Filters · / })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: /^Filters · / }));
    expect(
      screen.getByRole("button", { name: "Hide the filter bar" }),
    ).toHaveFocus();
    // The menu's switch folds it too: focus is not pulled off the menu.
    const menu = screen.getByRole("button", { name: "menu" });
    menu.focus();
    fireEvent.click(menu);
    expect(menu).toHaveFocus();
  });

  it("points the chevron at the chips it folds", () => {
    render(<Harness stays />);
    const id = screen
      .getByRole("button", { name: "Hide the filter bar" })
      .getAttribute("aria-controls");
    expect(screen.getByRole("list")).toHaveAttribute("id", id);
  });
});
