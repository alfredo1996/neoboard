import * as React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import {
  DatePickerParameter,
  DateRangeParameter,
  DateRelativePicker,
} from "../parameter-widgets";
import { FormatLocaleProvider } from "../../../lib/format-locale";

// #2629: Granularity (Month, Year) and dates in the dashboard's locale.
describe("date selectors' granularity (#2629)", () => {
  const openSingle = (g: "month" | "year", value = "") => {
    const onChange = vi.fn();
    render(
      <DatePickerParameter
        parameterName="d"
        value={value}
        granularity={g}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "D" }));
    return onChange;
  };
  // The range feeds its own value back, as the dashboard does.
  const openRange = (g: "month" | "year", from = "", to = "") => {
    const onChange = vi.fn();
    function Host() {
      const [v, setV] = React.useState({ from, to });
      return (
        <DateRangeParameter
          parameterName="r"
          from={v.from}
          to={v.to}
          granularity={g}
          onChange={(f, t) => {
            onChange(f, t);
            setV({ from: f, to: t });
          }}
        />
      );
    }
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "R" }));
    return onChange;
  };
  const chooseYear = (year: number) =>
    fireEvent.change(screen.getByRole("combobox", { name: /year/i }), {
      target: { value: String(year) },
    });

  it("Month mode yields YYYY-MM from the year menu and a month", () => {
    const onChange = openSingle("month");
    chooseYear(2019);
    fireEvent.click(screen.getByRole("button", { name: "March 2019" }));
    expect(onChange).toHaveBeenCalledWith("2019-03");
  });

  it("Month mode's All of 2019 yields the bare year", () => {
    const onChange = openSingle("month");
    chooseYear(2019);
    fireEvent.click(screen.getByRole("button", { name: "All of 2019" }));
    expect(onChange).toHaveBeenCalledWith("2019");
  });

  it("Year mode yields YYYY", () => {
    const onChange = openSingle("year", "2019");
    fireEvent.click(screen.getByRole("button", { name: "2019" }));
    expect(onChange).toHaveBeenCalledWith("2019");
  });

  it("Year mode pages twelve years at a time", () => {
    openSingle("year", "2019");
    const first = screen.getAllByRole("button", { name: /^\d{4}$/ });
    expect(first).toHaveLength(12);
    fireEvent.click(screen.getByRole("button", { name: /previous/i }));
    const prev = screen.getAllByRole("button", { name: /^\d{4}$/ });
    expect(Number(first[0].textContent) - Number(prev[0].textContent)).toBe(12);
  });

  it("a Month range takes two clicks on one grid and has no presets", () => {
    const onChange = openRange("month");
    expect(screen.queryByRole("button", { name: "Today" })).toBeNull();
    chooseYear(2019);
    fireEvent.click(screen.getByRole("button", { name: "March 2019" }));
    expect(onChange).toHaveBeenLastCalledWith("2019-03", "");
    fireEvent.click(screen.getByRole("button", { name: "June 2019" }));
    expect(onChange).toHaveBeenLastCalledWith("2019-03", "2019-06");
  });

  it("a Month range's All of 2019 sets both bounds to the year", () => {
    const onChange = openRange("month");
    chooseYear(2019);
    fireEvent.click(screen.getByRole("button", { name: "All of 2019" }));
    expect(onChange).toHaveBeenCalledWith("2019", "2019");
  });

  // #2787: the ghost Button's hover fill must not take the selected fill's
  // place under the pointer, where the text stays in the on-primary colour.
  it.each([
    ["March 2019", "bg-primary"],
    ["All of 2019", "bg-primary"],
    ["April 2019", "bg-accent"],
  ])("%s keeps its fill under the pointer", (name, fill) => {
    openRange("month", name === "All of 2019" ? "2019" : "2019-03", "2019-06");
    const cell = screen.getByRole("button", { name });
    expect(cell).toHaveClass(fill, `hover:${fill}`);
    expect(cell).not.toHaveClass("hover:bg-active");
  });

  it("a Year range yields YYYY for From and To, swapped when To is earlier", () => {
    const onChange = openRange("year");
    fireEvent.click(screen.getByRole("button", { name: "2024" }));
    fireEvent.click(screen.getByRole("button", { name: "2022" }));
    expect(onChange).toHaveBeenLastCalledWith("2022", "2024");
    fireEvent.click(screen.getByRole("button", { name: "R" }));
    fireEvent.click(screen.getByRole("button", { name: "2025" }));
    fireEvent.click(screen.getByRole("button", { name: "2021" }));
    expect(onChange).toHaveBeenLastCalledWith("2021", "2025");
  });

  it("a Year range keeps its page when the window shrinks under a pick", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 15));
    try {
      const onChange = openRange("year", "1950", "1950");
      for (let i = 0; i < 5; i++) {
        fireEvent.click(screen.getByRole("button", { name: /next years/i }));
      }
      fireEvent.click(screen.getByRole("button", { name: "2020" }));
      expect(onChange).toHaveBeenLastCalledWith("2020", "");
      fireEvent.click(screen.getByRole("button", { name: "2021" }));
      expect(onChange).toHaveBeenLastCalledWith("2020", "2021");
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens on a stored year outside the window and keeps it reachable", () => {
    openSingle("month", "1950-05");
    const menu = screen.getByRole("combobox", { name: /year/i });
    expect((menu as HTMLSelectElement).value).toBe("1950");
    expect(
      screen.getByRole("button", { name: "May 1950" }),
    ).toBeInTheDocument();
  });

  it("shows a value of another shape as given", () => {
    render(
      <DatePickerParameter
        parameterName="d"
        value="2019-03-15"
        granularity="month"
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText("2019-03-15")).toBeInTheDocument();
  });
});

describe("date selectors' text follows the dashboard locale (#2629)", () => {
  const withLocale = (locale: string | undefined, ui: React.ReactElement) =>
    render(<FormatLocaleProvider locale={locale}>{ui}</FormatLocaleProvider>);

  it.each([
    ["day", "2019-03-15", "15 mar 2019"],
    ["month", "2019-03", "marzo 2019"],
    ["year", "2019", "2019"],
  ] as const)("it-IT %s: %s reads %s", (granularity, value, text) => {
    withLocale(
      "it-IT",
      <DatePickerParameter
        parameterName="d"
        value={value}
        granularity={granularity}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("it-IT month range reads mar 2019 – giu 2019", () => {
    withLocale(
      "it-IT",
      <DateRangeParameter
        parameterName="r"
        from="2019-03"
        to="2019-06"
        granularity="month"
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText("mar 2019 – giu 2019")).toBeInTheDocument();
  });

  it("it-IT month grid names its months in Italian, the button stays English", () => {
    withLocale(
      "it-IT",
      <DatePickerParameter
        parameterName="d"
        value="2019-03"
        granularity="month"
        onChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "D" }));
    expect(
      screen.getByRole("button", { name: "marzo 2019" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Tutto il 2019" }),
    ).toBeInTheDocument();
  });

  it("it-IT day range presets and relative presets read Italian", () => {
    withLocale(
      "it-IT",
      <>
        <DateRangeParameter
          parameterName="r"
          from=""
          to=""
          onChange={vi.fn()}
        />
        <DateRelativePicker parameterName="rel" value="" onChange={vi.fn()} />
      </>,
    );
    expect(screen.getByRole("radio", { name: "Ieri" })).toBeInTheDocument();
    fireEvent.click(screen.getByText("Scegli un intervallo…"));
    expect(
      screen.getByRole("button", { name: "Ultimi 7 giorni" }),
    ).toBeInTheDocument();
  });

  it("it-IT empty pickers read Italian placeholders, English without a locale", () => {
    const ui = (
      <>
        <DatePickerParameter parameterName="d" value="" onChange={vi.fn()} />
        <DateRangeParameter
          parameterName="r"
          from=""
          to=""
          onChange={vi.fn()}
        />
      </>
    );
    const { unmount } = withLocale("it-IT", ui);
    expect(screen.getByText("Scegli una data…")).toBeInTheDocument();
    expect(screen.getByText("Scegli un intervallo…")).toBeInTheDocument();
    unmount();
    withLocale(undefined, ui);
    expect(screen.getByText("Pick a date…")).toBeInTheDocument();
    expect(screen.getByText("Pick a date range…")).toBeInTheDocument();
  });

  it("it-IT day calendar has Italian month names", () => {
    withLocale(
      "it-IT",
      <DatePickerParameter
        parameterName="d"
        value="2019-03-15"
        onChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "D" }));
    expect(screen.getByRole("option", { name: "mar" })).toBeInTheDocument();
  });

  it.each([undefined, "en-US"])(
    "locale %s keeps today's English text",
    (locale) => {
      withLocale(
        locale,
        <DatePickerParameter
          parameterName="d"
          value="2019-03-15"
          onChange={vi.fn()}
        />,
      );
      expect(screen.getByText("Mar 15, 2019")).toBeInTheDocument();
    },
  );
});

describe("date selectors' review fixes (#2629)", () => {
  function Stateful() {
    const [r, setR] = React.useState({ from: "", to: "" });
    return (
      <>
        <output data-testid="value">{`${r.from}|${r.to}`}</output>
        <DateRangeParameter
          parameterName="r"
          from={r.from}
          to={r.to}
          granularity="month"
          onChange={(from, to) => setR({ from, to })}
        />
      </>
    );
  }
  const pick = (year: number, name: string) => {
    fireEvent.change(screen.getByRole("combobox", { name: /year/i }), {
      target: { value: String(year) },
    });
    fireEvent.click(screen.getByRole("button", { name }));
  };

  it("a cleared From is not brought back by the next click", () => {
    render(<Stateful />);
    fireEvent.click(screen.getByRole("button", { name: "R" }));
    pick(2019, "March 2019");
    fireEvent.click(screen.getByRole("button", { name: /^Clear/ }));
    pick(2020, "June 2020");
    expect(screen.getByTestId("value")).toHaveTextContent("2020-06|");
  });

  const monthCells = () =>
    screen
      .getAllByRole("button", { name: /^\w+ 2019$/ })
      .filter((b) => b.dataset.state === "between")
      .map((b) => b.getAttribute("aria-label"));
  const openMonthRange = (from: string, to: string) => {
    render(
      <DateRangeParameter
        parameterName="r"
        from={from}
        to={to}
        granularity="month"
        onChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "R" }));
  };

  it.each([
    ["2019", "", 12],
    ["2019", "2019", 12],
    ["2019-03", "", 0],
    ["2019-03", "2019-06", 2],
  ])("From %s To %s highlights %i months between", (from, to, n) => {
    openMonthRange(from, to);
    expect(monthCells()).toHaveLength(n);
  });

  it("a Month range with only To set shows the To bound", () => {
    render(
      <DateRangeParameter
        parameterName="r"
        from=""
        to="2019-06"
        granularity="month"
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByText("Pick a date range…")).toBeNull();
  });

  it("a value that is no day shows as given in Day mode", () => {
    render(
      <>
        <DatePickerParameter
          parameterName="d"
          value="2019-03"
          onChange={vi.fn()}
        />
        <DateRangeParameter
          parameterName="r"
          from="2019-03"
          to="2019-06"
          onChange={vi.fn()}
        />
      </>,
    );
    expect(screen.getByText("2019-03")).toBeInTheDocument();
    expect(screen.getByText("2019-03 – 2019-06")).toBeInTheDocument();
  });

  it("the popover is named by the field's own label", () => {
    render(
      <>
        <span id="lbl">Start date</span>
        <DatePickerParameter
          parameterName="start_dt"
          value=""
          labelledBy="lbl"
          onChange={vi.fn()}
        />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Start date" }));
    expect(screen.getByRole("dialog", { name: "Start date" })).toBeTruthy();
  });

  it.each(["it", "it-CH"])(
    "locale %s gives the Day calendar Italian",
    (tag) => {
      render(
        <FormatLocaleProvider locale={tag}>
          <DatePickerParameter
            parameterName="d"
            value="2019-03-15"
            onChange={vi.fn()}
          />
        </FormatLocaleProvider>,
      );
      fireEvent.click(screen.getByRole("button", { name: "D" }));
      expect(screen.getByRole("option", { name: "mar" })).toBeInTheDocument();
    },
  );
});
