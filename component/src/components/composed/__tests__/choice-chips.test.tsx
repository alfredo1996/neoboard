import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi } from "vitest";
import { Hash } from "lucide-react";
import { ChoiceChips } from "../choice-chips";

const options = [
  { value: "a", label: "Alpha", icon: Hash },
  { value: "b", label: "Beta", icon: Hash },
];

describe("ChoiceChips", () => {
  it("is a radio group named by its label, with the selected chip checked", () => {
    render(<ChoiceChips label="Pick one" options={options} value="b" />);
    expect(
      screen.getByRole("radiogroup", { name: "Pick one" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Beta" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Alpha" })).not.toBeChecked();
  });

  it("calls back with the clicked chip, the selected one included", async () => {
    const onChange = vi.fn();
    render(
      <ChoiceChips
        label="Pick one"
        options={options}
        value="b"
        onChange={onChange}
      />,
    );
    await userEvent.click(screen.getByRole("radio", { name: "Alpha" }));
    await userEvent.click(screen.getByRole("radio", { name: "Beta" }));
    expect(onChange.mock.calls).toEqual([["a"], ["b"]]);
  });

  it("picks with the arrow keys", async () => {
    const onChange = vi.fn();
    render(
      <ChoiceChips
        label="Pick one"
        options={options}
        value="a"
        onChange={onChange}
      />,
    );
    await userEvent.tab();
    await userEvent.keyboard("{ArrowRight>}{/ArrowRight}");
    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("renders nothing for an empty list", () => {
    const { container } = render(
      <ChoiceChips label="Pick one" options={[]} value="a" />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
