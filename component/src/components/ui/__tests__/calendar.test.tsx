import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect } from "vitest";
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
});
