import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, afterEach } from "vitest";
import { Calendar } from "../calendar";

const thisYear = new Date().getFullYear();
const yearOptions = () =>
  Array.from(
    (screen.getByRole("combobox", { name: /year/i }) as HTMLSelectElement)
      .options,
  ).map((o) => Number(o.value));

describe("Calendar header menus", () => {
  it("renders a month menu and a year menu by default", () => {
    render(<Calendar mode="single" />);
    expect(
      screen.getByRole("combobox", { name: /month/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /year/i })).toBeInTheDocument();
  });

  it("offers years from 30 back to 5 ahead of today", () => {
    render(<Calendar mode="single" />);
    const years = yearOptions();
    expect(years[0]).toBe(thisYear - 30);
    expect(years.at(-1)).toBe(thisYear + 5);
  });

  it("moves the displayed month when a year and a month are chosen", () => {
    render(<Calendar mode="single" />);
    fireEvent.change(screen.getByRole("combobox", { name: /year/i }), {
      target: { value: String(thisYear - 5) },
    });
    fireEvent.change(screen.getByRole("combobox", { name: /month/i }), {
      target: { value: "2" },
    });
    const day = document.querySelector("button[data-day]");
    expect(day?.getAttribute("data-day")).toContain(String(thisYear - 5));
    expect(
      screen.getByRole("button", {
        name: new RegExp(`March 1st, ${thisYear - 5}`),
      }),
    ).toBeInTheDocument();
  });

  it("keeps a selected date outside the window in the year menu", () => {
    render(<Calendar mode="single" selected={new Date(1980, 5, 1)} />);
    expect(yearOptions()).toContain(1980);
  });

  it("keeps a range bound and a defaultMonth outside the window reachable", () => {
    render(
      <Calendar
        mode="range"
        selected={{ from: new Date(2040, 0, 1), to: new Date(2041, 0, 1) }}
        defaultMonth={new Date(1975, 0, 1)}
      />,
    );
    expect(yearOptions()).toEqual(expect.arrayContaining([1975, 2041]));
  });

  it("renders the plain label when captionLayout is label", () => {
    render(<Calendar mode="single" captionLayout="label" />);
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it.each([
    ["endMonth only", { endMonth: new Date(1980, 11, 31) }, 1980],
    ["startMonth only", { startMonth: new Date(2060, 0, 1) }, 2060],
  ])("renders months and a year menu with %s", (_n, bounds, year) => {
    render(<Calendar mode="single" {...bounds} />);
    expect(document.querySelector("button[data-day]")).not.toBeNull();
    expect(yearOptions()).toContain(year);
  });

  it("ignores an Invalid Date in selected", () => {
    render(<Calendar mode="single" selected={new Date("nope")} />);
    expect(yearOptions()[0]).toBe(thisYear - 30);
  });

  it("opens on the selected date when no month is given", () => {
    render(<Calendar mode="single" selected={new Date(1980, 5, 15)} />);
    expect(
      screen.getByRole("button", { name: /June 15th, 1980/ }),
    ).toBeInTheDocument();
  });

  it("keeps two months showing after the last year's December is picked", () => {
    render(<Calendar mode="range" numberOfMonths={2} />);
    fireEvent.change(screen.getAllByRole("combobox", { name: /year/i })[0], {
      target: { value: String(thisYear + 5) },
    });
    fireEvent.change(screen.getAllByRole("combobox", { name: /month/i })[0], {
      target: { value: "11" },
    });
    expect(screen.getAllByRole("combobox", { name: /month/i })).toHaveLength(2);
  });

  it("keeps the displayed month when the selection is cleared", () => {
    const { rerender } = render(
      <Calendar mode="single" selected={new Date(2040, 5, 1)} />,
    );
    rerender(<Calendar mode="single" selected={undefined} />);
    expect(
      screen.getByRole("button", { name: /June 1st, 2040/ }),
    ).toBeInTheDocument();
    expect(yearOptions()).toContain(2040);
  });

  it("offers no year past the last one and still shows two months from its December", () => {
    render(<Calendar mode="range" numberOfMonths={2} />);
    const options = (
      screen.getAllByRole("combobox", { name: /year/i })[0] as HTMLSelectElement
    ).options;
    expect(Number(options[options.length - 1].value)).toBe(thisYear + 5);
    fireEvent.change(screen.getAllByRole("combobox", { name: /year/i })[0], {
      target: { value: String(thisYear + 5) },
    });
    fireEvent.change(screen.getAllByRole("combobox", { name: /month/i })[0], {
      target: { value: "11" },
    });
    const months = screen.getAllByRole("combobox", { name: /month/i });
    expect(months).toHaveLength(2);
    expect((months[0] as HTMLSelectElement).value).toBe("10");
  });

  it("opens on the caller's today when nothing else names a month", () => {
    render(<Calendar mode="single" today={new Date(2024, 5, 15)} />);
    expect(
      screen.getByRole("button", { name: /June 15th, 2024/ }),
    ).toBeInTheDocument();
  });

  it("does not open on a navigation bound when today is inside the range", () => {
    render(
      <Calendar
        mode="single"
        today={new Date(2024, 5, 15)}
        startMonth={new Date(2020, 0, 1)}
        endMonth={new Date(2030, 11, 1)}
      />,
    );
    expect(
      screen.getByRole("button", { name: /June 15th, 2024/ }),
    ).toBeInTheDocument();
  });

  it("opens on the stored date when defaultMonth is passed as undefined", () => {
    render(
      <Calendar
        mode="range"
        selected={{ from: undefined, to: new Date(1980, 5, 15) }}
        defaultMonth={undefined}
      />,
    );
    expect(
      screen.getByRole("button", { name: /June 15th, 1980/ }),
    ).toBeInTheDocument();
  });

  it("keeps a controlled month outside the window", () => {
    render(<Calendar mode="single" month={new Date(1980, 5, 1)} />);
    expect(
      screen.getByRole("button", { name: /June 1st, 1980/ }),
    ).toBeInTheDocument();
  });

  it("tells the caller when the month changes", () => {
    const onMonthChange = vi.fn();
    render(<Calendar mode="single" onMonthChange={onMonthChange} />);
    fireEvent.change(screen.getByRole("combobox", { name: /year/i }), {
      target: { value: String(thisYear - 1) },
    });
    expect(onMonthChange).toHaveBeenCalledOnce();
  });

  it("keeps the same year menu, and its focus, when the month changes", async () => {
    const user = userEvent.setup();
    render(<Calendar mode="single" />);
    const menu = screen.getByRole("combobox", { name: /year/i });
    await user.selectOptions(menu, String(thisYear - 1));
    expect(menu.isConnected).toBe(true);
    expect(menu).toHaveFocus();
  });

  it("keeps the generated bound when endMonth is passed as undefined", () => {
    render(
      <Calendar
        mode="single"
        month={new Date(2040, 5, 1)}
        endMonth={undefined}
      />,
    );
    expect(screen.getByRole("combobox", { name: /year/i })).toHaveValue("2040");
  });

  it("honours a caller endMonth for a two-month view opened on it", () => {
    render(
      <Calendar
        mode="single"
        numberOfMonths={2}
        month={new Date(2026, 11, 1)}
        endMonth={new Date(2026, 11, 1)}
      />,
    );
    expect(screen.getAllByRole("grid").map((g) => g.ariaLabel)).toEqual([
      "November 2026",
      "December 2026",
    ]);
  });

  describe("month names", () => {
    afterEach(() => vi.restoreAllMocks());
    it("are English whatever the browser language", () => {
      vi.spyOn(Date.prototype, "toLocaleString").mockReturnValue("mois");
      render(<Calendar mode="single" />);
      const names = Array.from(
        (screen.getByRole("combobox", { name: /month/i }) as HTMLSelectElement)
          .options,
      ).map((o) => o.textContent);
      expect(names).toEqual([
        "Jan",
        "Feb",
        "Mar",
        "Apr",
        "May",
        "Jun",
        "Jul",
        "Aug",
        "Sep",
        "Oct",
        "Nov",
        "Dec",
      ]);
    });
  });
});
