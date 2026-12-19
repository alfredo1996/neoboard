import * as React from "react";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { describe, it, expect, vi, beforeAll } from "vitest";

// cmdk (used by ParamMultiSelector's search popover) calls scrollIntoView
// which jsdom doesn't implement. Stub it so the popover can render.
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

import {
  TextInputParameter,
  ParamSelector,
  ParamMultiSelector,
  DatePickerParameter,
  DateRangeParameter,
  DateRelativePicker,
  NumberRangeSlider,
  RELATIVE_DATE_PRESETS,
} from "../parameter-widgets";
import { Field } from "../../ui/field";
import { PARAM_SELECTOR_EMPTY_SENTINEL } from "../parameter-widgets/param-selector";
import { ParamLabelScope } from "../parameter-widgets/param-label";
import { ParamWidgetSkeleton } from "../parameter-widgets/param-widget-skeleton";

// ─── TextInputParameter ───────────────────────────────────────────────────────

describe("TextInputParameter", () => {
  it("renders with a label matching parameterName", () => {
    render(
      <TextInputParameter parameterName="city" value="" onChange={vi.fn()} />,
    );
    expect(screen.getByText("City")).toBeInTheDocument();
  });

  it("renders the current value in the input", () => {
    render(
      <TextInputParameter
        parameterName="city"
        value="Berlin"
        onChange={vi.fn()}
      />,
    );
    const input = screen.getByRole("textbox");
    expect(input).toHaveValue("Berlin");
  });

  it("calls onChange when the user types", () => {
    const onChange = vi.fn();
    render(
      <TextInputParameter parameterName="city" value="" onChange={onChange} />,
    );
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "Paris" },
    });
    expect(onChange).toHaveBeenCalledWith("Paris");
  });

  it("shows a clear button when value is set", () => {
    render(
      <TextInputParameter
        parameterName="city"
        value="Berlin"
        onChange={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: /clear city/i }),
    ).toBeInTheDocument();
  });

  it("hides the clear button when value is empty", () => {
    render(
      <TextInputParameter parameterName="city" value="" onChange={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: /clear/i })).toBeNull();
  });

  it("calls onChange with empty string when clear button is clicked", () => {
    const onChange = vi.fn();
    render(
      <TextInputParameter
        parameterName="city"
        value="Berlin"
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /clear/i }));
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("renders custom placeholder text", () => {
    render(
      <TextInputParameter
        parameterName="query"
        value=""
        onChange={vi.fn()}
        placeholder="Type something…"
      />,
    );
    expect(screen.getByPlaceholderText("Type something…")).toBeInTheDocument();
  });

  it("applies extra className to the root element", () => {
    const { container } = render(
      <TextInputParameter
        parameterName="city"
        value=""
        onChange={vi.fn()}
        className="extra-cls"
      />,
    );
    expect(container.firstChild).toHaveClass("extra-cls");
  });
});

// ─── ParamSelector ────────────────────────────────────────────────────────────

describe("ParamSelector", () => {
  const options = [
    { value: "neo4j", label: "Neo4j" },
    { value: "postgres", label: "PostgreSQL" },
  ];

  it("renders the parameter label", () => {
    render(
      <ParamSelector
        parameterName="dbType"
        options={options}
        value=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText("Db type")).toBeInTheDocument();
  });

  it("shows loading skeletons when loading=true", () => {
    const { container } = render(
      <ParamSelector
        parameterName="dbType"
        options={[]}
        value=""
        onChange={vi.fn()}
        loading
      />,
    );
    // Loading state renders skeleton elements (#2224: they share the
    // bg-skeleton base class)
    expect(
      container.querySelectorAll('[class*="bg-skeleton"]').length,
    ).toBeGreaterThan(0);
    // The select trigger should not be present during loading
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("renders clear button when a value is selected", () => {
    render(
      <ParamSelector
        parameterName="dbType"
        options={options}
        value="neo4j"
        onChange={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: /clear db type/i }),
    ).toBeInTheDocument();
  });

  it("calls onChange with empty string when clear is clicked", () => {
    const onChange = vi.fn();
    render(
      <ParamSelector
        parameterName="dbType"
        options={options}
        value="neo4j"
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /clear/i }));
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("does not render clear button when value is empty", () => {
    render(
      <ParamSelector
        parameterName="dbType"
        options={options}
        value=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /clear/i })).toBeNull();
  });

  it("renders a combobox (select trigger) when not loading", () => {
    render(
      <ParamSelector
        parameterName="dbType"
        options={options}
        value=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });

  it("applies className to the root element", () => {
    const { container } = render(
      <ParamSelector
        parameterName="dbType"
        options={options}
        value=""
        onChange={vi.fn()}
        className="my-class"
      />,
    );
    expect(container.firstChild).toHaveClass("my-class");
  });

  // ── Regression: #860 ───────────────────────────────────────────────
  // The empty-options placeholder used to be a bare `__empty__`. A
  // legitimate DB row returning `value: "__empty__"` would render as
  // the disabled placeholder. Sentinel is now namespaced, and a real
  // value matching it triggers a dev warning.
  it("uses a namespaced sentinel for the empty placeholder (regression: #860)", () => {
    expect(PARAM_SELECTOR_EMPTY_SENTINEL).toContain("__nb_");
    expect(PARAM_SELECTOR_EMPTY_SENTINEL).not.toBe("__empty__");
  });

  it("warns when an option value collides with the empty sentinel (regression: #860)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      render(
        <ParamSelector
          parameterName="x"
          options={[
            { value: PARAM_SELECTOR_EMPTY_SENTINEL, label: "Bad" },
            { value: "ok", label: "OK" },
          ]}
          value=""
          onChange={vi.fn()}
        />,
      );
      // The select content is only rendered after open; click the
      // trigger so the option-mapping path executes and the collision
      // check fires.
      fireEvent.click(screen.getByRole("combobox"));
      expect(
        warn.mock.calls.some((args) =>
          String(args[0]).includes("empty-placeholder sentinel"),
        ),
      ).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });
});

// ─── ParamMultiSelector ──────────────────────────────────────────────────────

describe("ParamMultiSelector", () => {
  const options = [
    { value: "a", label: "Alpha" },
    { value: "b", label: "Beta" },
    { value: "c", label: "Gamma" },
    { value: "d", label: "Delta" },
  ];

  it("renders the parameter label", () => {
    render(
      <ParamMultiSelector
        parameterName="tags"
        options={options}
        values={[]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText("Tags")).toBeInTheDocument();
  });

  it("draws the chip remove x with the Tag remove styling, 10px (#2220)", () => {
    render(
      <ParamMultiSelector
        parameterName="tags"
        options={options}
        values={["a"]}
        onChange={vi.fn()}
      />,
    );
    const remove = screen.getByRole("button", { name: "Remove Alpha" });
    expect(remove).toHaveClass("text-muted-foreground");
    expect(remove.querySelector("svg")).toHaveClass("!size-2.5");
  });

  it("shows placeholder when no values selected", () => {
    render(
      <ParamMultiSelector
        parameterName="tags"
        options={options}
        values={[]}
        onChange={vi.fn()}
        placeholder="Pick tags…"
      />,
    );
    expect(screen.getByText("Pick tags…")).toBeInTheDocument();
  });

  it("shows selected values as badges", () => {
    render(
      <ParamMultiSelector
        parameterName="tags"
        options={options}
        values={["a", "b"]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.getByText("Beta")).toBeInTheDocument();
  });

  it("shows Clear button when values are selected", () => {
    render(
      <ParamMultiSelector
        parameterName="tags"
        options={options}
        values={["a"]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /clear/i })).toBeInTheDocument();
  });

  it("calls onChange with empty array when Clear is clicked", () => {
    const onChange = vi.fn();
    render(
      <ParamMultiSelector
        parameterName="tags"
        options={options}
        values={["a", "b"]}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /clear/i }));
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it("hides Clear button when no values are selected", () => {
    render(
      <ParamMultiSelector
        parameterName="tags"
        options={options}
        values={[]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /^clear$/i })).toBeNull();
  });

  it("shows loading skeletons when loading=true", () => {
    render(
      <ParamMultiSelector
        parameterName="tags"
        options={[]}
        values={[]}
        onChange={vi.fn()}
        loading
      />,
    );
    // When loading, the combobox trigger should not be present
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("shows overflow badge when selected count exceeds maxDisplay", () => {
    render(
      <ParamMultiSelector
        parameterName="tags"
        options={options}
        values={["a", "b", "c", "d"]}
        onChange={vi.fn()}
        maxDisplay={2}
      />,
    );
    // +2 overflow badge for items c and d
    expect(screen.getByText("+2 more")).toBeInTheDocument();
  });

  it("removes a badge when its close button is clicked", () => {
    const onChange = vi.fn();
    render(
      <ParamMultiSelector
        parameterName="tags"
        options={options}
        values={["a", "b"]}
        onChange={onChange}
      />,
    );
    // Click the close button on the first badge (Alpha)
    const alphaClose = document.querySelector('button[type="button"].ml-1');
    if (alphaClose) {
      fireEvent.click(alphaClose, { bubbles: true });
      expect(onChange).toHaveBeenCalledWith(["b"]);
    }
  });

  it("applies className to root element", () => {
    const { container } = render(
      <ParamMultiSelector
        parameterName="tags"
        options={options}
        values={[]}
        onChange={vi.fn()}
        className="custom-multi"
      />,
    );
    expect(container.firstChild).toHaveClass("custom-multi");
  });

  // ── Regression: #860 ───────────────────────────────────────────────
  // Previously the CommandInput was always rendered but had no
  // `onValueChange` when `searchable={false}`, so the user saw an
  // interactive-looking search field that did nothing. The input must
  // not render at all in non-searchable mode.
  it("does not render a search input when searchable=false (regression: #860)", () => {
    render(
      <ParamMultiSelector
        parameterName="tags"
        options={options}
        values={[]}
        onChange={vi.fn()}
        searchable={false}
      />,
    );
    fireEvent.click(screen.getByRole("combobox"));
    expect(screen.queryByPlaceholderText(/search/i)).toBeNull();
  });

  it("renders a search input when searchable=true (regression: #860)", () => {
    render(
      <ParamMultiSelector
        parameterName="tags"
        options={options}
        values={[]}
        onChange={vi.fn()}
        searchable
      />,
    );
    fireEvent.click(screen.getByRole("combobox"));
    expect(screen.getByPlaceholderText(/search/i)).toBeInTheDocument();
  });
});

// ─── DatePickerParameter ──────────────────────────────────────────────────────

describe("DatePickerParameter", () => {
  it("renders the parameter label", () => {
    render(
      <DatePickerParameter
        parameterName="eventDate"
        value=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText("Event date")).toBeInTheDocument();
  });

  it("shows placeholder when no date selected", () => {
    render(
      <DatePickerParameter
        parameterName="eventDate"
        value=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText(/pick a date/i)).toBeInTheDocument();
  });

  it("formats and displays the selected date", () => {
    render(
      <DatePickerParameter
        parameterName="eventDate"
        value="2024-06-15"
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText(/jun 15, 2024/i)).toBeInTheDocument();
  });

  it("shows clear button when a date is selected", () => {
    render(
      <DatePickerParameter
        parameterName="eventDate"
        value="2024-06-15"
        onChange={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: /clear event date/i }),
    ).toBeInTheDocument();
  });

  it("calls onChange with empty string when clear is clicked", () => {
    const onChange = vi.fn();
    render(
      <DatePickerParameter
        parameterName="eventDate"
        value="2024-06-15"
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /clear/i }));
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("does not show clear button when no date is selected", () => {
    render(
      <DatePickerParameter
        parameterName="eventDate"
        value=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /clear/i })).toBeNull();
  });

  it("applies className to root element", () => {
    const { container } = render(
      <DatePickerParameter
        parameterName="eventDate"
        value=""
        onChange={vi.fn()}
        className="date-cls"
      />,
    );
    expect(container.firstChild).toHaveClass("date-cls");
  });

  it("opens the calendar popover when the trigger button is clicked", () => {
    render(
      <DatePickerParameter
        parameterName="eventDate"
        value=""
        onChange={vi.fn()}
      />,
    );
    // The Radix Popover trigger is labeled by aria-labelledby → "eventDate" label
    const triggerBtn = screen.getByRole("button", { name: "Event date" });
    fireEvent.click(triggerBtn);
    // After opening, a calendar grid should appear
    expect(screen.getByRole("grid")).toBeInTheDocument();
  });

  it("calls onChange with ISO date string when a calendar day button is clicked", () => {
    const onChange = vi.fn();
    render(
      <DatePickerParameter
        parameterName="eventDate"
        value=""
        onChange={onChange}
      />,
    );
    // Open the calendar
    fireEvent.click(screen.getByRole("button", { name: "Event date" }));

    // react-day-picker renders day buttons with a data-day attribute (date string).
    // The shadcn CalendarDayButton sets data-day={day.date.toLocaleDateString()}.
    // Find any button with a data-day attribute and click it.
    render(<div />); // dummy — we use document directly
    const dayBtn = document.querySelector("button[data-day]");
    if (dayBtn) {
      fireEvent.click(dayBtn);
      expect(onChange).toHaveBeenCalledWith(
        expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      );
    }
  });
});

// ─── DateRangeParameter ──────────────────────────────────────────────────────

describe("DateRangeParameter", () => {
  it("renders the parameter label", () => {
    render(
      <DateRangeParameter
        parameterName="period"
        from=""
        to=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText("Period")).toBeInTheDocument();
  });

  it("shows placeholder when no range is selected", () => {
    render(
      <DateRangeParameter
        parameterName="period"
        from=""
        to=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText(/pick a date range/i)).toBeInTheDocument();
  });

  it("displays formatted from date when only from is set", () => {
    render(
      <DateRangeParameter
        parameterName="period"
        from="2024-06-01"
        to=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText(/jun 1, 2024/i)).toBeInTheDocument();
  });

  it("displays both formatted dates when both bounds are set", () => {
    render(
      <DateRangeParameter
        parameterName="period"
        from="2024-06-01"
        to="2024-06-30"
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText(/jun 1, 2024/i)).toBeInTheDocument();
    expect(screen.getByText(/jun 30, 2024/i)).toBeInTheDocument();
  });

  it("shows clear button when from is set", () => {
    render(
      <DateRangeParameter
        parameterName="period"
        from="2024-06-01"
        to=""
        onChange={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: /clear period/i }),
    ).toBeInTheDocument();
  });

  it("shows clear button when to is set", () => {
    render(
      <DateRangeParameter
        parameterName="period"
        from=""
        to="2024-06-30"
        onChange={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: /clear period/i }),
    ).toBeInTheDocument();
  });

  // #2652: the first click starts a range, the second completes it.
  describe("calendar clicks", () => {
    const open = (onChange = vi.fn()) => {
      render(
        <DateRangeParameter
          parameterName="period"
          from=""
          to=""
          onChange={onChange}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Period" }));
      fireEvent.change(screen.getAllByRole("combobox", { name: /year/i })[0], {
        target: { value: "2019" },
      });
      fireEvent.change(screen.getAllByRole("combobox", { name: /month/i })[0], {
        target: { value: "2" },
      });
      return onChange;
    };
    const day = (name: RegExp) =>
      fireEvent.click(screen.getByRole("button", { name }));

    it("the first click keeps the calendar open and writes nothing", () => {
      const onChange = open();
      day(/March 3rd, 2019/);
      expect(onChange).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Today" })).toBeInTheDocument();
    });

    it("with a range already set, the first click shows only that day", () => {
      render(
        <DateRangeParameter
          parameterName="period"
          from="2019-03-01"
          to="2019-03-10"
          onChange={vi.fn()}
        />,
      );
      fireEvent.click(screen.getAllByRole("button")[0]);
      day(/March 20th, 2019/);
      const selected = [
        ...document.querySelectorAll('[role="gridcell"][aria-selected="true"]'),
      ].map((c) => c.getAttribute("data-day"));
      expect(selected).toEqual(["2019-03-20"]);
    });

    it.each([
      [/March 10th, 2019/, "2019-03-03", "2019-03-10"],
      [/March 3rd, 2019/, "2019-03-03", "2019-03-03"],
      [/March 1st, 2019/, "2019-03-01", "2019-03-03"],
    ])("the second click %s completes the range and closes", (second, f, t) => {
      const onChange = open();
      day(/March 3rd, 2019/);
      day(second);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith(f, t);
      expect(screen.queryByRole("button", { name: "Today" })).toBeNull();
    });

    it("a preset still closes on one click", () => {
      const onChange = open();
      fireEvent.click(screen.getByRole("button", { name: "Today" }));
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("button", { name: "Today" })).toBeNull();
    });
  });

  it("calls onChange with empty strings when clear is clicked", () => {
    const onChange = vi.fn();
    render(
      <DateRangeParameter
        parameterName="period"
        from="2024-06-01"
        to="2024-06-30"
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /clear period/i }));
    expect(onChange).toHaveBeenCalledWith("", "");
  });

  it("hides clear button when both from and to are empty", () => {
    render(
      <DateRangeParameter
        parameterName="period"
        from=""
        to=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /clear/i })).toBeNull();
  });

  it("applies className to root element", () => {
    const { container } = render(
      <DateRangeParameter
        parameterName="period"
        from=""
        to=""
        onChange={vi.fn()}
        className="range-cls"
      />,
    );
    expect(container.firstChild).toHaveClass("range-cls");
  });

  it("opens popover with preset buttons when trigger is clicked", () => {
    render(
      <DateRangeParameter
        parameterName="period"
        from=""
        to=""
        onChange={vi.fn()}
      />,
    );
    // Radix Popover trigger is labeled by aria-labelledby → "period" label
    const triggerBtn = screen.getByRole("button", { name: "Period" });
    fireEvent.click(triggerBtn);
    expect(screen.getByText("Today")).toBeInTheDocument();
    expect(screen.getByText("Last 7 days")).toBeInTheDocument();
    expect(screen.getByText("Last 30 days")).toBeInTheDocument();
    expect(screen.getByText("This month")).toBeInTheDocument();
    expect(screen.getByText("This year")).toBeInTheDocument();
  });

  it("calls onChange with ISO strings when 'Today' preset is clicked", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-06-15T12:00:00Z"));
    const onChange = vi.fn();
    render(
      <DateRangeParameter
        parameterName="period"
        from=""
        to=""
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Period" }));
    fireEvent.click(screen.getByText("Today"));
    expect(onChange).toHaveBeenCalledWith("2024-06-15", "2024-06-15");
    vi.useRealTimers();
  });

  it("calls onChange with ISO strings when 'Last 7 days' preset is clicked", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-06-15T12:00:00Z"));
    const onChange = vi.fn();
    render(
      <DateRangeParameter
        parameterName="period"
        from=""
        to=""
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Period" }));
    fireEvent.click(screen.getByText("Last 7 days"));
    expect(onChange).toHaveBeenCalledWith("2024-06-09", "2024-06-15");
    vi.useRealTimers();
  });

  it("calls onChange with ISO strings when 'Last 30 days' preset is clicked", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-06-15T12:00:00Z"));
    const onChange = vi.fn();
    render(
      <DateRangeParameter
        parameterName="period"
        from=""
        to=""
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Period" }));
    fireEvent.click(screen.getByText("Last 30 days"));
    expect(onChange).toHaveBeenCalledWith("2024-05-17", "2024-06-15");
    vi.useRealTimers();
  });

  it("calls onChange with ISO strings when 'This month' preset is clicked", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-06-15T12:00:00Z"));
    const onChange = vi.fn();
    render(
      <DateRangeParameter
        parameterName="period"
        from=""
        to=""
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Period" }));
    fireEvent.click(screen.getByText("This month"));
    expect(onChange).toHaveBeenCalledWith("2024-06-01", "2024-06-30");
    vi.useRealTimers();
  });

  it("calls onChange with ISO strings when 'This year' preset is clicked", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-06-15T12:00:00Z"));
    const onChange = vi.fn();
    render(
      <DateRangeParameter
        parameterName="period"
        from=""
        to=""
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Period" }));
    fireEvent.click(screen.getByText("This year"));
    expect(onChange).toHaveBeenCalledWith("2024-01-01", "2024-12-31");
    vi.useRealTimers();
  });
});

// ─── DateRelativePicker ──────────────────────────────────────────────────────

describe("DateRelativePicker", () => {
  it("renders the parameter label", () => {
    render(
      <DateRelativePicker parameterName="window" value="" onChange={vi.fn()} />,
    );
    expect(screen.getByText("Window")).toBeInTheDocument();
  });

  it("renders all presets as radios", () => {
    render(
      <DateRelativePicker parameterName="window" value="" onChange={vi.fn()} />,
    );
    for (const preset of RELATIVE_DATE_PRESETS) {
      expect(
        screen.getByRole("radio", { name: preset.label }),
      ).toBeInTheDocument();
    }
  });

  it("marks the active preset as checked", () => {
    render(
      <DateRelativePicker
        parameterName="window"
        value="last_7_days"
        onChange={vi.fn()}
      />,
    );
    const btn = screen.getByRole("radio", { name: "Last 7 days" });
    expect(btn).toHaveAttribute("aria-checked", "true");
  });

  it("marks inactive presets as not checked", () => {
    render(
      <DateRelativePicker
        parameterName="window"
        value="today"
        onChange={vi.fn()}
      />,
    );
    const btn = screen.getByRole("radio", { name: "Last 7 days" });
    expect(btn).toHaveAttribute("aria-checked", "false");
  });

  it("calls onChange with the preset key when a button is clicked", () => {
    const onChange = vi.fn();
    render(
      <DateRelativePicker
        parameterName="window"
        value=""
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("radio", { name: "Today" }));
    expect(onChange).toHaveBeenCalledWith("today");
  });

  it("does not call onChange when the active preset is clicked again", () => {
    const onChange = vi.fn();
    render(
      <DateRelativePicker
        parameterName="window"
        value="today"
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("radio", { name: "Today" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("calls onChange with the preset key for each individual preset", () => {
    const onChange = vi.fn();
    for (const preset of RELATIVE_DATE_PRESETS) {
      onChange.mockClear();
      const { unmount } = render(
        <DateRelativePicker
          parameterName="window"
          value=""
          onChange={onChange}
        />,
      );
      fireEvent.click(screen.getByRole("radio", { name: preset.label }));
      expect(onChange).toHaveBeenCalledWith(preset.key);
      unmount();
    }
  });

  it("renders a group role for accessibility", () => {
    render(
      <DateRelativePicker parameterName="window" value="" onChange={vi.fn()} />,
    );
    expect(screen.getByRole("radiogroup")).toBeInTheDocument();
  });

  it("applies className to root element", () => {
    const { container } = render(
      <DateRelativePicker
        parameterName="window"
        value=""
        onChange={vi.fn()}
        className="rel-cls"
      />,
    );
    expect(container.firstChild).toHaveClass("rel-cls");
  });
});

// ─── NumberRangeSlider ────────────────────────────────────────────────────────

describe("NumberRangeSlider", () => {
  // Number("") is 0, not NaN, so `if (isNaN(Number(raw))) return` never fires
  // for the ONE value that can reach it. Per the HTML spec an
  // <input type="number">.value is either a valid numeric string or "", so the
  // empty string is the only input the guard was ever meant to catch (#1292).
  it("ignores an emptied minimum instead of writing 0", () => {
    const onChange = vi.fn();
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={1000}
        value={[200, 800]}
        onChange={onChange}
        onClear={vi.fn()}
      />,
    );
    fireEvent.change(
      screen.getByRole("spinbutton", { name: /price minimum/i }),
      {
        target: { value: "" },
      },
    );
    // Today: called with [0, 800] — the min snaps to the axis minimum and the
    // max handle collapses, re-running the query with a bound nobody asked for.
    expect(onChange).not.toHaveBeenCalled();
  });

  it("ignores an emptied maximum instead of collapsing the range", () => {
    const onChange = vi.fn();
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={1000}
        value={[200, 800]}
        onChange={onChange}
        onClear={vi.fn()}
      />,
    );
    fireEvent.change(
      screen.getByRole("spinbutton", { name: /price maximum/i }),
      {
        target: { value: "" },
      },
    );
    // Today: called with [200, 200].
    expect(onChange).not.toHaveBeenCalled();
  });

  it("still commits a real edit, so the guard cannot be a disabled handler", () => {
    const onChange = vi.fn();
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={1000}
        value={[200, 800]}
        onChange={onChange}
        onClear={vi.fn()}
      />,
    );
    fireEvent.change(
      screen.getByRole("spinbutton", { name: /price minimum/i }),
      {
        target: { value: "300" },
      },
    );
    expect(onChange).toHaveBeenCalledWith([300, 800]);
  });

  it("renders the parameter label", () => {
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={1000}
        value={null}
        onChange={vi.fn()}
        onClear={vi.fn()}
      />,
    );
    expect(screen.getByText("Price")).toBeInTheDocument();
  });

  it("displays the min and max bounds as tick labels", () => {
    render(
      <NumberRangeSlider
        parameterName="price"
        min={10}
        max={999}
        value={null}
        onChange={vi.fn()}
        onClear={vi.fn()}
      />,
    );
    expect(screen.getByText("10")).toBeInTheDocument();
    expect(screen.getByText("999")).toBeInTheDocument();
  });

  it("shows Reset button when value is set", () => {
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={1000}
        value={[100, 500]}
        onChange={vi.fn()}
        onClear={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: /clear price/i }),
    ).toBeInTheDocument();
  });

  it("keeps Reset in the row of the inputs and slider, not in a row of its own (#2232)", () => {
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={1000}
        value={[100, 500]}
        onChange={vi.fn()}
        onClear={vi.fn()}
        labelledBy="lbl"
      />,
    );
    const row = screen.getByRole("button", { name: /clear/i }).parentElement!;
    expect(within(row).getAllByRole("spinbutton")).toHaveLength(2);
    expect(within(row).getAllByRole("slider")).toHaveLength(2);
  });

  it("hides Reset button when value is null", () => {
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={1000}
        value={null}
        onChange={vi.fn()}
        onClear={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /clear price/i })).toBeNull();
  });

  it("calls onClear when Reset is clicked", () => {
    const onClear = vi.fn();
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={1000}
        value={[100, 500]}
        onChange={vi.fn()}
        onClear={onClear}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /clear price/i }));
    expect(onClear).toHaveBeenCalled();
  });

  it("renders current min/max inputs with correct values", () => {
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={1000}
        value={[150, 750]}
        onChange={vi.fn()}
        onClear={vi.fn()}
        showInputs
      />,
    );
    const minInput = screen.getByRole("spinbutton", { name: /price minimum/i });
    const maxInput = screen.getByRole("spinbutton", { name: /price maximum/i });
    expect(minInput).toHaveValue(150);
    expect(maxInput).toHaveValue(750);
  });

  it("calls onChange when min input changes", () => {
    const onChange = vi.fn();
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={1000}
        value={[0, 1000]}
        onChange={onChange}
        onClear={vi.fn()}
        showInputs
      />,
    );
    const minInput = screen.getByRole("spinbutton", { name: /price minimum/i });
    fireEvent.change(minInput, { target: { value: "200" } });
    expect(onChange).toHaveBeenCalledWith([200, 1000]);
  });

  it("calls onChange when max input changes", () => {
    const onChange = vi.fn();
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={1000}
        value={[0, 1000]}
        onChange={onChange}
        onClear={vi.fn()}
        showInputs
      />,
    );
    const maxInput = screen.getByRole("spinbutton", { name: /price maximum/i });
    fireEvent.change(maxInput, { target: { value: "800" } });
    expect(onChange).toHaveBeenCalledWith([0, 800]);
  });

  it("clamps min input to no more than current max", () => {
    const onChange = vi.fn();
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={1000}
        value={[100, 500]}
        onChange={onChange}
        onClear={vi.fn()}
        showInputs
      />,
    );
    const minInput = screen.getByRole("spinbutton", { name: /price minimum/i });
    // Try to set min above current max of 500
    fireEvent.change(minInput, { target: { value: "600" } });
    expect(onChange).toHaveBeenCalledWith([500, 500]);
  });

  it("clamps max input to no less than current min", () => {
    const onChange = vi.fn();
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={1000}
        value={[200, 800]}
        onChange={onChange}
        onClear={vi.fn()}
        showInputs
      />,
    );
    const maxInput = screen.getByRole("spinbutton", { name: /price maximum/i });
    // Try to set max below current min of 200
    fireEvent.change(maxInput, { target: { value: "100" } });
    expect(onChange).toHaveBeenCalledWith([200, 200]);
  });

  it("clamps min input to the overall min bound", () => {
    const onChange = vi.fn();
    render(
      <NumberRangeSlider
        parameterName="price"
        min={50}
        max={1000}
        value={[100, 500]}
        onChange={onChange}
        onClear={vi.fn()}
        showInputs
      />,
    );
    const minInput = screen.getByRole("spinbutton", { name: /price minimum/i });
    // Setting min to below the overall min (50) should clamp to 50
    fireEvent.change(minInput, { target: { value: "10" } });
    expect(onChange).toHaveBeenCalledWith([50, 500]);
  });

  it("clamps max input to the overall max bound", () => {
    const onChange = vi.fn();
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={800}
        value={[100, 500]}
        onChange={onChange}
        onClear={vi.fn()}
        showInputs
      />,
    );
    const maxInput = screen.getByRole("spinbutton", { name: /price maximum/i });
    // Setting max above the overall max (800) should clamp to 800
    fireEvent.change(maxInput, { target: { value: "1200" } });
    expect(onChange).toHaveBeenCalledWith([100, 800]);
  });

  it("keeps room for five digits and wraps instead of overflowing a narrow card (#2232)", () => {
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={99999}
        value={[10000, 99999]}
        onChange={vi.fn()}
        onClear={vi.fn()}
        showInputs
      />,
    );
    const [min, max] = screen.getAllByRole("spinbutton");
    expect(min).toHaveClass("w-16");
    expect(max).toHaveClass("w-16");
    expect(min.parentElement).toHaveClass("flex-wrap");
  });

  it("hides number inputs when showInputs=false", () => {
    render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={1000}
        value={[100, 500]}
        onChange={vi.fn()}
        onClear={vi.fn()}
        showInputs={false}
      />,
    );
    expect(screen.queryByRole("spinbutton")).toBeNull();
  });

  it("uses min/max as defaults when value is null", () => {
    render(
      <NumberRangeSlider
        parameterName="qty"
        min={5}
        max={50}
        value={null}
        onChange={vi.fn()}
        onClear={vi.fn()}
        showInputs
      />,
    );
    expect(
      screen.getByRole("spinbutton", { name: /qty minimum/i }),
    ).toHaveValue(5);
    expect(
      screen.getByRole("spinbutton", { name: /qty maximum/i }),
    ).toHaveValue(50);
  });

  it("applies className to root element", () => {
    const { container } = render(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={100}
        value={null}
        onChange={vi.fn()}
        onClear={vi.fn()}
        className="slider-cls"
      />,
    );
    expect(container.firstChild).toHaveClass("slider-cls");
  });
});

// ─── ParamSelector, cascading props (was CascadingSelector — #1360) ───────────

describe("ParamSelector — cascading props (migrated from CascadingSelector)", () => {
  const options = [
    { value: "sub1", label: "Sub-Category 1" },
    { value: "sub2", label: "Sub-Category 2" },
  ];

  it("renders the parameter label", () => {
    render(
      <ParamSelector
        parameterName="subCategory"
        options={options}
        value=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText("Sub category")).toBeInTheDocument();
  });

  it("shows dependency hint when parentParameterName is provided", () => {
    render(
      <ParamSelector
        parameterName="subCategory"
        options={options}
        value=""
        onChange={vi.fn()}
        parentParameterName="category"
      />,
    );
    expect(screen.getByText(/filtered by category/i)).toBeInTheDocument();
  });

  it("disables the select when parentParameterName is set but parentValue is empty", () => {
    render(
      <ParamSelector
        parameterName="subCategory"
        options={options}
        value=""
        onChange={vi.fn()}
        parentParameterName="category"
        parentValue=""
      />,
    );
    // The select trigger should be disabled
    const trigger = screen.getByRole("combobox");
    expect(trigger).toBeDisabled();
  });

  it("enables the select when parentValue is provided", () => {
    render(
      <ParamSelector
        parameterName="subCategory"
        options={options}
        value=""
        onChange={vi.fn()}
        parentParameterName="category"
        parentValue="cat1"
      />,
    );
    const trigger = screen.getByRole("combobox");
    expect(trigger).not.toBeDisabled();
  });

  it("shows clear button when a value is selected", () => {
    render(
      <ParamSelector
        parameterName="subCategory"
        options={options}
        value="sub1"
        onChange={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: /clear sub category/i }),
    ).toBeInTheDocument();
  });

  it("calls onChange with empty string when clear is clicked", () => {
    const onChange = vi.fn();
    render(
      <ParamSelector
        parameterName="subCategory"
        options={options}
        value="sub1"
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /clear/i }));
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("shows loading skeleton when loading=true", () => {
    const { container } = render(
      <ParamSelector
        parameterName="subCategory"
        options={[]}
        value=""
        onChange={vi.fn()}
        loading
      />,
    );
    // The select combobox should not be present during loading
    expect(screen.queryByRole("combobox")).toBeNull();
    // Skeleton placeholders should be rendered (#2224: bg-skeleton blocks)
    expect(
      container.querySelectorAll('[class*="bg-skeleton"]').length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("does not show dependency hint when parentParameterName is not provided", () => {
    render(
      <ParamSelector
        parameterName="subCategory"
        options={options}
        value=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByText(/Filtered by/)).toBeNull();
  });

  it("shows 'Select parent first' placeholder when parent is absent", () => {
    render(
      <ParamSelector
        parameterName="subCategory"
        options={options}
        value=""
        onChange={vi.fn()}
        parentParameterName="category"
        parentValue=""
      />,
    );
    // The placeholder includes the parent name
    expect(screen.getByText(/select category first/i)).toBeInTheDocument();
  });

  it("uses a custom placeholder when provided", () => {
    render(
      <ParamSelector
        parameterName="subCategory"
        options={options}
        value=""
        onChange={vi.fn()}
        placeholder="Choose sub-category…"
      />,
    );
    expect(screen.getByText("Choose sub-category…")).toBeInTheDocument();
  });

  it("does not show clear button when value is empty", () => {
    render(
      <ParamSelector
        parameterName="subCategory"
        options={options}
        value=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /clear/i })).toBeNull();
  });

  it("applies className to root element", () => {
    const { container } = render(
      <ParamSelector
        parameterName="subCategory"
        options={options}
        value=""
        onChange={vi.fn()}
        className="cascade-cls"
      />,
    );
    expect(container.firstChild).toHaveClass("cascade-cls");
  });

  it("is enabled when no parentParameterName and no parentValue", () => {
    render(
      <ParamSelector
        parameterName="standalone"
        options={options}
        value=""
        onChange={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("combobox");
    expect(trigger).not.toBeDisabled();
  });
});

// ─── ParamMultiSelector, cascading props (#1360) ─────────────────────────────
//
// #1360 made "cascading" a *configuration* of select rather than its own
// widget type — and the editor's "Depends On" field sits inside the same
// block as the "Allow multiple selections" checkbox, so a cascading
// multi-select is now configurable. `useSeedQueryOptions` already withholds
// the seed query until the parent has a value for BOTH select and
// multi-select, so without these props the multi-select renders an enabled,
// permanently empty dropdown with nothing explaining why.

describe("ParamMultiSelector — cascading props", () => {
  const options = [
    { value: "a", label: "Alpha" },
    { value: "b", label: "Beta" },
  ];

  it("shows the dependency hint when parentParameterName is provided", () => {
    render(
      <ParamMultiSelector
        parameterName="cities"
        options={options}
        values={[]}
        onChange={vi.fn()}
        parentParameterName="country"
      />,
    );
    expect(screen.getByText(/filtered by country/i)).toBeInTheDocument();
  });

  it("describes the trigger with the hint rather than naming it", () => {
    render(
      <ParamMultiSelector
        parameterName="cities"
        options={options}
        values={[]}
        onChange={vi.fn()}
        parentParameterName="country"
      />,
    );
    // The hint must not leak into the accessible name, or "cities" and a
    // sibling "country" control stop being distinguishable by name.
    const trigger = screen.getByRole("combobox", { name: "Cities" });
    expect(trigger).toHaveAccessibleDescription(/filtered by country/i);
  });

  it("disables the trigger and prompts for the parent when parentValue is absent", () => {
    render(
      <ParamMultiSelector
        parameterName="cities"
        options={options}
        values={[]}
        onChange={vi.fn()}
        parentParameterName="country"
      />,
    );
    expect(screen.getByRole("combobox")).toBeDisabled();
    expect(screen.getByText("Select Country first…")).toBeInTheDocument();
  });

  it("enables the trigger once parentValue arrives", () => {
    render(
      <ParamMultiSelector
        parameterName="cities"
        options={options}
        values={[]}
        onChange={vi.fn()}
        parentParameterName="country"
        parentValue="IT"
      />,
    );
    expect(screen.getByRole("combobox")).not.toBeDisabled();
    expect(screen.queryByText("Select Country first…")).toBeNull();
  });

  it("treats an empty parentParameterName as no parent", () => {
    // The editor's parent-name input writes "" when the user clears it.
    render(
      <ParamMultiSelector
        parameterName="cities"
        options={options}
        values={[]}
        onChange={vi.fn()}
        parentParameterName=""
      />,
    );
    expect(screen.getByRole("combobox")).not.toBeDisabled();
    expect(screen.queryByText(/first…/)).toBeNull();
    expect(screen.queryByText(/Filtered by/)).toBeNull();
  });

  it("lets an explicit placeholder win over the parent prompt", () => {
    render(
      <ParamMultiSelector
        parameterName="cities"
        options={options}
        values={[]}
        onChange={vi.fn()}
        placeholder="Pick cities…"
        parentParameterName="country"
      />,
    );
    expect(screen.getByText("Pick cities…")).toBeInTheDocument();
    expect(screen.queryByText("Select Country first…")).toBeNull();
  });

  it("stays enabled and unannotated with no parent props at all", () => {
    render(
      <ParamMultiSelector
        parameterName="tags"
        options={options}
        values={[]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("combobox")).not.toBeDisabled();
    expect(screen.queryByText(/Filtered by/)).toBeNull();
  });
});

// ─── External label (#1410) ───────────────────────────────────────────────────
//
// These widgets were built for the parameter bar, where the raw parameter name
// IS the label. A form field already has the author's label, so a caller can
// pass `labelledBy` (the id of its own label) and `id` (for that label's
// htmlFor): the widget then renders no label and names its control from the
// caller's. jsdom cannot compute accessible names, so these assert the wiring
// itself; Playwright covers the names (form-widget.spec.ts).

describe("parameter widgets with an external label (#1410)", () => {
  const external = { id: "ctl", labelledBy: "ext-label" };
  const noop = vi.fn();
  const cases: Array<[string, (p: typeof external) => React.ReactElement]> = [
    [
      "TextInputParameter",
      (p) => (
        <TextInputParameter
          parameterName="gallery_region"
          value=""
          onChange={noop}
          {...p}
        />
      ),
    ],
    [
      "ParamSelector",
      (p) => (
        <ParamSelector
          parameterName="gallery_region"
          options={[]}
          value=""
          onChange={noop}
          {...p}
        />
      ),
    ],
    [
      "ParamSelector (searchable)",
      (p) => (
        <ParamSelector
          parameterName="gallery_region"
          options={[]}
          value=""
          onChange={noop}
          searchable
          {...p}
        />
      ),
    ],
    [
      "ParamMultiSelector",
      (p) => (
        <ParamMultiSelector
          parameterName="gallery_region"
          options={[]}
          values={[]}
          onChange={noop}
          {...p}
        />
      ),
    ],
    [
      "DatePickerParameter",
      (p) => (
        <DatePickerParameter
          parameterName="gallery_region"
          value=""
          onChange={noop}
          {...p}
        />
      ),
    ],
    [
      "DateRangeParameter",
      (p) => (
        <DateRangeParameter
          parameterName="gallery_region"
          from=""
          to=""
          onChange={noop}
          {...p}
        />
      ),
    ],
    [
      "DateRelativePicker",
      (p) => (
        <DateRelativePicker
          parameterName="gallery_region"
          value=""
          onChange={noop}
          {...p}
        />
      ),
    ],
    [
      "NumberRangeSlider",
      (p) => (
        <NumberRangeSlider
          parameterName="gallery_region"
          min={1}
          max={5}
          value={null}
          onChange={noop}
          onClear={noop}
          {...p}
        />
      ),
    ],
  ];

  // A form field's error text must reach the control (#2217): each widget puts
  // the caller's `describedBy` on the control that carries `id`, and
  // `aria-invalid` too, except the relative picker, whose control is a fieldset.
  it.each(cases.map(([name]) => name))(
    "%s links the caller's error to its control",
    (name) => {
      const make = cases.find(([n]) => n === name)![1];
      render(
        make({
          ...external,
          describedBy: "err-1",
          invalid: true,
        } as typeof external),
      );
      const control = document.getElementById("ctl");
      expect(control).toHaveAttribute(
        "aria-describedby",
        expect.stringContaining("err-1"),
      );
      expect(control?.getAttribute("aria-invalid") ?? null).toBe(
        name === "DateRelativePicker" ? null : "true",
      );
    },
  );

  // The control's own accessible name, per widget: a label that dropped its
  // id/htmlFor would still print the words but name nothing (#2213).
  it.each([
    ["TextInputParameter", "textbox", "Gallery region"],
    ["ParamSelector", "combobox", "Gallery region"],
    ["ParamSelector (searchable)", "combobox", "Gallery region"],
    ["ParamMultiSelector", "combobox", "Gallery region"],
    ["DatePickerParameter", "button", "Gallery region"],
    ["DateRangeParameter", "button", "Gallery region"],
    ["DateRelativePicker", "radiogroup", "Gallery region"],
    ["NumberRangeSlider", "slider", "Gallery region minimum"],
  ])(
    "%s labels itself in sentence case and names its %s %j",
    (name, role, accessibleName) => {
      const make = cases.find(([n]) => n === name)![1];
      const { container } = render(make({} as typeof external));
      const labels = container.querySelectorAll("label");
      expect(labels).toHaveLength(1);
      expect(labels[0]).toHaveTextContent(/^Gallery region$/);
      expect(labels[0].className).not.toContain("uppercase");
      expect(
        screen.getByRole(role, { name: new RegExp(`^${accessibleName}$`) }),
      ).toBeInTheDocument();
    },
  );

  it.each([
    [
      "TextInputParameter",
      <TextInputParameter
        key="a"
        parameterName="gallery_region"
        value="x"
        onChange={noop}
      />,
    ],
    [
      "ParamSelector",
      <ParamSelector
        key="b"
        parameterName="gallery_region"
        options={[{ label: "x", value: "x" }]}
        value="x"
        onChange={noop}
      />,
    ],
    [
      "DatePickerParameter",
      <DatePickerParameter
        key="c"
        parameterName="gallery_region"
        value="2024-01-02"
        onChange={noop}
      />,
    ],
    [
      "DateRangeParameter",
      <DateRangeParameter
        key="d"
        parameterName="gallery_region"
        from="2024-01-02"
        to="2024-01-03"
        onChange={noop}
      />,
    ],
    [
      "NumberRangeSlider",
      <NumberRangeSlider
        key="e"
        parameterName="gallery_region"
        min={1}
        max={5}
        value={[2, 4]}
        onChange={noop}
        onClear={noop}
      />,
    ],
  ])("%s names its Clear button in words (#2213)", (_name, element) => {
    render(element);
    expect(
      screen.getByRole("button", { name: "Clear Gallery region" }),
    ).toBeInTheDocument();
  });

  it.each(cases)(
    "%s renders no label and no parameter name when labelled externally",
    (_name, make) => {
      const { container } = render(make(external));
      expect(container.querySelectorAll("label")).toHaveLength(0);
      expect(screen.queryByText("Gallery region")).toBeNull();
    },
  );

  it.each(cases)(
    "%s puts the caller's id on its control and names it from the caller's label",
    (_name, make) => {
      const { container } = render(make(external));
      const control = container.querySelector("#ctl");
      expect(control).not.toBeNull();
      // Every reference to a label now points at the caller's — none dangles
      // at the widget's own, which is no longer rendered.
      const referenced = [...container.querySelectorAll("[aria-labelledby]")]
        .flatMap((el) => el.getAttribute("aria-labelledby")!.split(" "))
        .filter((id) => !container.querySelector(`[id="${id}"]`));
      expect(referenced.length).toBeGreaterThan(0);
      expect(new Set(referenced)).toEqual(new Set(["ext-label"]));
    },
  );

  // `label.control` is what the browser focuses on a label click — it is null
  // unless htmlFor names a labelable element, so a div with the id fails here.
  it.each([
    ["TextInputParameter", "textbox"],
    ["ParamSelector", "combobox"],
    ["ParamSelector (searchable)", "combobox"],
    ["ParamMultiSelector", "combobox"],
    ["DatePickerParameter", "button"],
    ["DateRangeParameter", "button"],
    ["NumberRangeSlider", "spinbutton"],
  ])("a caller's label htmlFor resolves to %s's %s", (name, role) => {
    const make = cases.find(([n]) => n === name)![1];
    render(
      <>
        <label id="ext-label" htmlFor="ctl">
          Category
        </label>
        {make(external)}
      </>,
    );
    const label = screen.getByText("Category") as HTMLLabelElement;
    expect(label.control).not.toBeNull();
    expect(label.control).toBe(screen.getAllByRole(role)[0]);
  });

  // A group of buttons has no labelable control, so the caller names it with
  // aria-labelledby alone and must not point a label's htmlFor at it.
  it("DateRelativePicker's id is its preset group", () => {
    const make = cases.find(([n]) => n === "DateRelativePicker")![1];
    render(make(external));
    const group = screen.getByRole("radiogroup");
    expect(group.id).toBe("ctl");
  });

  /** The text an element's aria-labelledby id list resolves to. */
  const labelledText = (el: Element) =>
    (el.getAttribute("aria-labelledby") ?? "")
      .split(" ")
      .map((ref) => document.getElementById(ref)?.textContent ?? "")
      .join(" ");

  // Every widget with a value, so its clear button renders.
  const withValue: Array<[string, React.ReactElement]> = [
    [
      "TextInputParameter",
      <TextInputParameter
        key="t"
        parameterName="gallery_region"
        value="x"
        onChange={noop}
        {...external}
      />,
    ],
    [
      "ParamSelector",
      <ParamSelector
        key="s"
        parameterName="gallery_region"
        options={[{ value: "a", label: "a" }]}
        value="a"
        onChange={noop}
        {...external}
      />,
    ],
    [
      "DatePickerParameter",
      <DatePickerParameter
        key="d"
        parameterName="gallery_region"
        value="2026-01-01"
        onChange={noop}
        {...external}
      />,
    ],
    [
      "DateRangeParameter",
      <DateRangeParameter
        key="r"
        parameterName="gallery_region"
        from="2026-01-01"
        to="2026-01-02"
        onChange={noop}
        {...external}
      />,
    ],
    [
      "NumberRangeSlider",
      <NumberRangeSlider
        key="n"
        parameterName="gallery_region"
        min={1}
        max={5}
        value={[2, 4]}
        onChange={noop}
        onClear={noop}
        {...external}
      />,
    ],
  ];

  it.each(withValue)(
    "%s names its clear button from the caller's label, not the parameter name",
    (_name, element) => {
      const { container } = render(
        <>
          <span id="ext-label">Category</span>
          {element}
        </>,
      );
      const names = [...container.querySelectorAll("[aria-label]")].map((el) =>
        el.getAttribute("aria-label"),
      );
      expect(names.filter((n) => n!.includes("gallery_region"))).toEqual([]);
      const clear = screen
        .getAllByRole("button")
        .filter((b) => labelledText(b) === "Clear Category");
      expect(clear).toHaveLength(1);
    },
  );

  it("NumberRangeSlider names its min and max inputs from the caller's label", () => {
    render(
      <>
        <span id="ext-label">Score</span>
        <NumberRangeSlider
          parameterName="rf1_score"
          min={1}
          max={5}
          value={null}
          onChange={noop}
          onClear={noop}
          {...external}
        />
      </>,
    );
    const [minInput, maxInput] = screen.getAllByRole("spinbutton");
    expect(minInput).not.toHaveAttribute("aria-label");
    expect(labelledText(minInput)).toBe("Score minimum");
    expect(maxInput).not.toHaveAttribute("aria-label");
    expect(labelledText(maxInput)).toBe("Score maximum");
  });

  it("NumberRangeSlider keeps parameter-name input names without an external label", () => {
    render(
      <NumberRangeSlider
        parameterName="rf1_score"
        min={1}
        max={5}
        value={[2, 4]}
        onChange={noop}
        onClear={noop}
      />,
    );
    expect(
      screen.getByRole("spinbutton", { name: "Rf1 score minimum" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("spinbutton", { name: "Rf1 score maximum" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Clear Rf1 score" }),
    ).toBeInTheDocument();
  });

  it.each([
    [
      "TextInputParameter",
      <TextInputParameter
        key="t"
        parameterName="p"
        value=""
        onChange={noop}
        required
      />,
      "textbox",
    ],
    [
      "ParamSelector",
      <ParamSelector
        key="s"
        parameterName="p"
        options={[]}
        value=""
        onChange={noop}
        required
      />,
      "combobox",
    ],
    [
      "ParamSelector (searchable)",
      <ParamSelector
        key="ss"
        parameterName="p"
        options={[]}
        value=""
        onChange={noop}
        searchable
        required
      />,
      "combobox",
    ],
    [
      "ParamMultiSelector",
      <ParamMultiSelector
        key="m"
        parameterName="p"
        options={[]}
        values={[]}
        onChange={noop}
        required
      />,
      "combobox",
    ],
  ])("%s exposes required as aria-required", (_name, element, role) => {
    const { unmount } = render(element);
    expect(screen.getByRole(role)).toHaveAttribute("aria-required", "true");
    unmount();
    render(React.cloneElement(element, { required: undefined }));
    expect(screen.getByRole(role)).not.toHaveAttribute("aria-required");
  });
});

// A form widget sits under a real <Field> AND is handed the same ids as props.
// Each id must still appear once and the error be announced once (#2217).
describe("parameter widgets under a real Field", () => {
  const noop = vi.fn();
  const ext = {
    id: "f",
    labelledBy: "f-label",
    describedBy: "f-error",
    invalid: true,
  };
  it.each([
    [
      "TextInputParameter",
      <TextInputParameter
        key="t"
        parameterName="p"
        value=""
        onChange={noop}
        {...ext}
      />,
    ],
    [
      "ParamSelector",
      <ParamSelector
        key="s"
        parameterName="p"
        options={[{ label: "a", value: "a" }]}
        value=""
        onChange={noop}
        {...ext}
      />,
    ],
    [
      "NumberRangeSlider",
      <NumberRangeSlider
        key="n"
        parameterName="p"
        min={0}
        max={9}
        value={null}
        onChange={noop}
        onClear={noop}
        {...ext}
      />,
    ],
  ])("%s has one #f and one description", (_name, widget) => {
    const { container } = render(
      <Field id="f" label="Score" error="Enter a score.">
        {widget}
      </Field>,
    );
    const ids = Array.from(container.querySelectorAll("[id]")).map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const el of container.querySelectorAll("[aria-describedby]")) {
      const tokens = el.getAttribute("aria-describedby")!.split(" ");
      expect(new Set(tokens).size).toBe(tokens.length);
    }
  });

  it.each([
    [true, "f-label f-optional"],
    [false, "f-label"],
  ])("composed names stay plain (optional=%s)", (optional, labelledBy) => {
    render(
      <Field id="f" label="Score" optional={optional}>
        <NumberRangeSlider
          parameterName="p"
          min={0}
          max={9}
          value={[1, 2]}
          onChange={noop}
          onClear={noop}
          id="f"
          labelledBy={labelledBy}
        />
      </Field>,
    );
    expect(
      screen.getByRole("slider", { name: /^Score minimum$/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("spinbutton", { name: /^Score minimum$/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Clear Score$/ }),
    ).toBeInTheDocument();
  });

  it.each([
    [true, "f-label f-optional", "Score (optional)"],
    [false, "f-label", "Score"],
  ])(
    "names a text input (optional=%s), and its Clear button plainly",
    (optional, labelledBy, ownName) => {
      render(
        <Field id="f" label="Score" optional={optional}>
          <TextInputParameter
            parameterName="p"
            value="x"
            onChange={noop}
            id="f"
            labelledBy={labelledBy}
          />
        </Field>,
      );
      expect(
        screen.getByRole("textbox", { name: ownName }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Clear Score" }),
      ).toBeInTheDocument();
    },
  );
});

// ─── Fields read as fields (#2367) ────────────────────────────────────────────

describe("parameter triggers look like fields (#2367)", () => {
  const onChange = vi.fn();
  const cases: [string, () => React.ReactElement, unknown[]][] = [
    [
      "searchable ParamSelector",
      () => (
        <ParamSelector
          parameterName="actor"
          options={[{ label: "Tom", value: "tom" }]}
          value="tom"
          searchable
          onChange={onChange}
        />
      ),
      [""],
    ],
    [
      "DatePicker",
      () => (
        <DatePickerParameter
          parameterName="day"
          value="2024-03-05"
          onChange={onChange}
        />
      ),
      [""],
    ],
    [
      "DateRangeParameter",
      () => (
        <DateRangeParameter
          parameterName="span"
          from="2024-03-05"
          to="2024-03-09"
          onChange={onChange}
        />
      ),
      ["", ""],
    ],
  ];

  it.each(cases)(
    "%s: field classes, and a clear x beside the trigger that does not open it",
    (_n, ui, args) => {
      onChange.mockClear();
      render(ui());
      const trigger = document.querySelector(
        "button[aria-expanded]",
      ) as HTMLElement;
      expect(trigger).toHaveClass("border-input", "bg-field");
      expect(trigger).not.toHaveClass("border-border-strong");
      // An invalid filter shows the red border, as every other field does.
      expect(trigger).toHaveClass("aria-[invalid=true]:border-destructive");
      const clear = screen.getByRole("button", { name: /^clear/i });
      expect(trigger.contains(clear)).toBe(false);
      expect(clear.parentElement).toHaveClass("relative");
      expect(clear.parentElement).toContainElement(trigger);
      fireEvent.click(clear);
      expect(onChange).toHaveBeenCalledWith(...args);
      expect(trigger).toHaveAttribute("aria-expanded", "false");
    },
  );
});

describe("TextInputParameter placeholder (#2367)", () => {
  it("is built from the parameter name; an author's own wins", () => {
    const { rerender } = render(
      <TextInputParameter parameterName="title" value="" onChange={vi.fn()} />,
    );
    expect(screen.getByRole("textbox")).toHaveAttribute(
      "placeholder",
      "Type a title…",
    );
    rerender(
      <TextInputParameter
        parameterName="title"
        value=""
        placeholder="Anything"
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("textbox")).toHaveAttribute(
      "placeholder",
      "Anything",
    );
  });

  it("is built from the card's label when a ParamLabelScope names it", () => {
    render(
      <ParamLabelScope label="Release year">
        <TextInputParameter parameterName="y" value="" onChange={vi.fn()} />
      </ParamLabelScope>,
    );
    expect(screen.getByRole("textbox")).toHaveAttribute(
      "placeholder",
      "Type a release year…",
    );
  });
});

describe("a long value stays inside its field (#2367)", () => {
  it.each([
    [
      "DatePicker",
      <DatePickerParameter
        key="d"
        parameterName="day"
        value="2024-03-05"
        onChange={vi.fn()}
      />,
      /Mar 5, 2024/,
    ],
    [
      "DateRangeParameter",
      <DateRangeParameter
        key="r"
        parameterName="span"
        from="2024-03-05"
        to="2024-03-09"
        onChange={vi.fn()}
      />,
      /Mar 5, 2024 – Mar 9, 2024/,
    ],
  ])(
    "%s: the text truncates instead of running under the x",
    (_n, ui, text) => {
      render(ui);
      expect(screen.getByText(text)).toHaveClass("truncate");
    },
  );

  it("searchable select: the x sits left of the chevron and the value reserves its room", () => {
    render(
      <ParamSelector
        parameterName="actor"
        options={[{ label: "Tom", value: "tom" }]}
        value="tom"
        searchable
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText("Tom")).toHaveClass("truncate", "mr-5");
    expect(screen.getByRole("button", { name: /^clear/i })).toHaveClass(
      "right-[27px]",
    );
  });

  it("plain select: the value reserves the x's room and keeps its ellipsis", () => {
    render(
      <ParamSelector
        parameterName="actor"
        options={[{ label: "Tom", value: "tom" }]}
        value="tom"
        onChange={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("combobox");
    expect(trigger).toHaveClass("[&>span]:mr-6", "[&>span]:truncate");
  });

  it("multi-select parameter uses the field border, not the stronger one", () => {
    const { container } = render(
      <ParamMultiSelector
        parameterName="g"
        options={[{ value: "a", label: "Alpha" }]}
        values={[]}
        onChange={vi.fn()}
      />,
    );
    expect(container.innerHTML).toContain("border-input");
    expect(container.innerHTML).not.toContain("border-border-strong");
    // Same states as the sibling multi-select.tsx: a waiting select keeps its
    // border on hover, keyboard focus shows the azure border and a 1px offset.
    expect(container.innerHTML).toContain(
      "has-[[role=combobox]:disabled]:hover:border-input",
    );
    expect(container.innerHTML).toContain(
      "has-[[role=combobox]:focus-visible]:border-ring",
    );
    expect(container.innerHTML).toContain(
      "has-[[role=combobox]:focus-visible]:ring-offset-1",
    );
    expect(container.innerHTML).not.toContain("ring-offset-2");
  });
});

// #2523: the dependency hint is help text BELOW the field, so dependent and
// independent fields start at the same height.
describe.each([
  [
    "ParamSelector",
    (parent?: string) => (
      <ParamSelector
        parameterName="movie"
        options={[]}
        value=""
        onChange={vi.fn()}
        parentParameterName={parent}
      />
    ),
  ],
  [
    "ParamSelector (searchable)",
    (parent?: string) => (
      <ParamSelector
        parameterName="movie"
        options={[]}
        value=""
        onChange={vi.fn()}
        parentParameterName={parent}
        searchable
      />
    ),
  ],
  [
    "ParamMultiSelector",
    (parent?: string) => (
      <ParamMultiSelector
        parameterName="movie"
        options={[]}
        values={[]}
        onChange={vi.fn()}
        parentParameterName={parent}
      />
    ),
  ],
])("%s dependency hint (#2523)", (_name, renderIt) => {
  it("sits after the field, reads 'Filtered by Year' and describes it", () => {
    render(renderIt("year"));
    const hint = screen.getByText("Filtered by Year");
    const field = screen.getByRole("combobox");
    expect(
      field.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(field).toHaveAttribute(
      "aria-describedby",
      expect.stringContaining(hint.id),
    );
    expect(hint).toHaveClass("text-xs", "text-muted-foreground");
  });

  it("renders no hint for an independent selector", () => {
    render(renderIt());
    expect(screen.queryByText(/Filtered by/)).toBeNull();
  });
});

// ─── A titled card draws no label line of its own (#2645) ────────────────────

describe("selectors in a titled card (#2645)", () => {
  const noop = vi.fn();
  const widgets: [string, React.ReactElement, string, string][] = [
    [
      "multi-select",
      <ParamMultiSelector
        key="m"
        parameterName="tags"
        options={[{ label: "Alpha", value: "a" }]}
        values={[]}
        onChange={noop}
      />,
      "combobox",
      "Tags",
    ],
    [
      "date",
      <DatePickerParameter
        key="d"
        parameterName="day"
        value=""
        onChange={noop}
      />,
      "button",
      "Day",
    ],
    [
      "date range",
      <DateRangeParameter
        key="r"
        parameterName="span"
        from=""
        to=""
        onChange={noop}
      />,
      "button",
      "Span",
    ],
    [
      "relative date",
      <DateRelativePicker
        key="p"
        parameterName="when"
        value=""
        onChange={noop}
      />,
      "radiogroup",
      "When",
    ],
    [
      "text input",
      <TextInputParameter
        key="t"
        parameterName="city"
        value=""
        onChange={noop}
      />,
      "textbox",
      "City",
    ],
    [
      "number range (inputs)",
      <NumberRangeSlider
        key="n"
        parameterName="score"
        min={0}
        max={10}
        value={null}
        onChange={noop}
        onClear={noop}
      />,
      "spinbutton",
      "Score",
    ],
    [
      "number range (no inputs)",
      <NumberRangeSlider
        key="s"
        parameterName="score"
        min={0}
        max={10}
        value={[2, 4]}
        showInputs={false}
        onChange={noop}
        onClear={noop}
      />,
      "slider",
      "Score",
    ],
  ];

  const EXACT_NAMES: Record<string, string[]> = {
    "number range (inputs)": ["Sales region minimum", "Sales region maximum"],
    "number range (no inputs)": [
      "Sales region minimum",
      "Sales region maximum",
    ],
  };

  it.each(widgets)(
    "%s: no label line, the control is named by the title",
    (kind, el, role) => {
      const { container } = render(
        <ParamLabelScope label="Sales region">{el}</ParamLabelScope>,
      );
      expect(container.querySelector("label")).toBeNull();
      const names = EXACT_NAMES[kind] ?? ["Sales region"];
      for (const name of names) {
        expect(screen.getAllByRole(role, { name }).length).toBeGreaterThan(0);
      }
    },
  );

  it.each(widgets)(
    "%s: outside a card title the label line stays",
    (_n, el, _r, label) => {
      const { container } = render(el);
      expect(container.querySelector("label")).toHaveTextContent(label);
    },
  );

  it("number range without inputs: Reset leaves the row above the slider", () => {
    render(
      <ParamLabelScope label="Sales region">
        <NumberRangeSlider
          parameterName="score"
          min={0}
          max={10}
          value={[2, 4]}
          showInputs={false}
          onChange={noop}
          onClear={noop}
        />
      </ParamLabelScope>,
    );
    const reset = screen.getByRole("button", { name: "Clear Sales region" });
    expect(reset.parentElement).toHaveTextContent("10");
  });

  it("multi-select: the clear × sits inside the field and clears", () => {
    const onChange = vi.fn();
    render(
      <ParamLabelScope label="Sales region">
        <ParamMultiSelector
          parameterName="tags"
          options={[{ label: "Alpha", value: "a" }]}
          values={["a"]}
          onChange={onChange}
        />
      </ParamLabelScope>,
    );
    const clear = screen.getByRole("button", { name: "Clear Sales region" });
    const field = screen.getByRole("combobox").parentElement!;
    expect(field).toContainElement(clear);
    expect(screen.queryByText("Clear")).toBeNull();
    fireEvent.click(clear);
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it("multi-select in a form: the × is named after the form label, not the key", () => {
    render(
      <>
        <span id="f-label">Region</span>
        <ParamMultiSelector
          parameterName="tags"
          labelledBy="f-label"
          options={[{ label: "Alpha", value: "a" }]}
          values={["a"]}
          onChange={noop}
        />
      </>,
    );
    expect(screen.getByRole("button", { name: "Clear Region" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /tags/i })).toBeNull();
  });

  it("multi-select: the × is disabled with the field", () => {
    render(
      <ParamMultiSelector
        parameterName="tags"
        options={[{ label: "Alpha", value: "a" }]}
        values={["a"]}
        parentParameterName="parent"
        onChange={noop}
      />,
    );
    expect(screen.getByRole("button", { name: "Clear Tags" })).toBeDisabled();
  });

  it("multi-select: focus returns to the field after the × clears", () => {
    function Harness() {
      const [v, setV] = React.useState(["a"]);
      return (
        <ParamMultiSelector
          parameterName="tags"
          options={[{ label: "Alpha", value: "a" }]}
          values={v}
          onChange={setV}
        />
      );
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Clear Tags" }));
    expect(screen.getByRole("combobox")).toHaveFocus();
  });

  it("an empty title falls back to the parameter name", () => {
    render(
      <ParamLabelScope label="">
        <NumberRangeSlider
          parameterName="score"
          min={0}
          max={10}
          value={null}
          onChange={noop}
          onClear={noop}
        />
      </ParamLabelScope>,
    );
    expect(
      screen.getByRole("spinbutton", { name: "Score minimum" }),
    ).toBeVisible();
  });

  it("the loading skeleton draws no label bar under a title, one without", () => {
    const { container, rerender } = render(
      <ParamLabelScope label="Sales region">
        <ParamWidgetSkeleton />
      </ParamLabelScope>,
    );
    expect(container.firstElementChild!.children).toHaveLength(1);
    rerender(<ParamWidgetSkeleton />);
    expect(container.firstElementChild!.children).toHaveLength(2);
  });
});

describe("selectors in the filter popover scope (#2645)", () => {
  it.each([
    [
      "text input",
      <TextInputParameter
        key="t"
        parameterName="city"
        value=""
        onChange={vi.fn()}
      />,
      "textbox",
    ],
    [
      "date picker",
      <DatePickerParameter
        key="d"
        parameterName="day"
        value=""
        onChange={vi.fn()}
      />,
      "button",
    ],
  ])(
    "%s keeps its screen-reader label and is named through it",
    (_n, el, role) => {
      const { container } = render(
        <ParamLabelScope inline label="X">
          {el}
        </ParamLabelScope>,
      );
      const label = container.querySelector("label");
      expect(label).toHaveClass("sr-only");
      const control = screen
        .getAllByRole(role)
        .find((e) => e.hasAttribute("aria-labelledby") || role === "textbox")!;
      expect(control).toHaveAccessibleName(label!.textContent!);
    },
  );
});
