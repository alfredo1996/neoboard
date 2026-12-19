import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { DatePickerParameter, DateRangeParameter } from "../parameter-widgets";

// #2646: the shared Calendar header has month and year menus.
function chooseMonth(index: number, year: number, month: number) {
  fireEvent.change(screen.getAllByRole("combobox", { name: /year/i })[index], {
    target: { value: String(year) },
  });
  fireEvent.change(screen.getAllByRole("combobox", { name: /month/i })[index], {
    target: { value: String(month) },
  });
}

describe("date selectors' calendar menus", () => {
  it("DatePickerParameter reaches March 2019 from the menus", () => {
    const onChange = vi.fn();
    render(
      <DatePickerParameter parameterName="d" value="" onChange={onChange} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "D" }));
    chooseMonth(0, 2019, 2);
    fireEvent.click(screen.getByRole("button", { name: /March 15th, 2019/ }));
    expect(onChange).toHaveBeenCalledWith("2019-03-15");
  });

  it("DateRangeParameter has menus on each month and both bounds come from them", () => {
    const onChange = vi.fn();
    render(
      <DateRangeParameter
        parameterName="r"
        from=""
        to=""
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "R" }));
    expect(screen.getAllByRole("combobox", { name: /month/i })).toHaveLength(2);
    expect(screen.getAllByRole("combobox", { name: /year/i })).toHaveLength(2);
    // Presets still render beside the calendar.
    expect(screen.getByRole("button", { name: "Today" })).toBeInTheDocument();
    chooseMonth(0, 2019, 2);
    fireEvent.click(screen.getByRole("button", { name: /March 15th, 2019/ }));
    fireEvent.click(screen.getByRole("button", { name: /March 20th, 2019/ }));
    expect(onChange).toHaveBeenLastCalledWith("2019-03-15", "2019-03-20");
  });

  it("DateRangeParameter's second month has menus of its own", () => {
    const onChange = vi.fn();
    render(
      <DateRangeParameter
        parameterName="r"
        from=""
        to=""
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "R" }));
    chooseMonth(1, 2019, 2);
    // The first month now shows February 2019.
    expect(
      screen.getByRole("button", { name: /February 15th, 2019/ }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /March 15th, 2019/ }));
    fireEvent.click(screen.getByRole("button", { name: /March 20th, 2019/ }));
    expect(onChange).toHaveBeenLastCalledWith("2019-03-15", "2019-03-20");
  });

  it("DatePickerParameter opens on a stored 1980 date", () => {
    render(
      <DatePickerParameter
        parameterName="d"
        value="1980-06-15"
        onChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "D" }));
    expect(
      screen.getByRole("button", { name: /June 15th, 1980/ }),
    ).toBeInTheDocument();
  });
});
