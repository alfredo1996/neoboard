import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../select";

describe("SelectContent", () => {
  it("floats on the one overlay shadow and the menus' radius (#2223)", () => {
    render(
      <Select open value="a">
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent data-testid="content">
          <SelectItem value="a">Alpha</SelectItem>
        </SelectContent>
      </Select>,
    );
    const content = screen.getByTestId("content");
    expect(content.className).toContain("shadow-overlay");
    expect(content.className).toContain("rounded-md");
    expect(content.className).not.toContain("shadow-lg");
  });
});

describe("Select inside a form", () => {
  // Radix mirrors the value into a hidden native <select>: one with no item yet
  // reads back "" and was reported as a pick of nothing (#2779).
  it("does not report a value that has no item yet as a change", () => {
    const onValueChange = vi.fn();
    const select = (value: string) => (
      <form>
        <Select value={value} onValueChange={onValueChange}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="a">Alpha</SelectItem>
          </SelectContent>
        </Select>
      </form>
    );
    const { rerender } = render(select("a"));

    rerender(select("not-loaded"));

    expect(onValueChange).not.toHaveBeenCalled();
  });
});
