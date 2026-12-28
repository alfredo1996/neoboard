import type { Meta, StoryObj } from "@storybook/react";
import { useState } from "react";
import { Gauge, Hash, Table2 } from "lucide-react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { ChoiceChips } from "@/components/composed/choice-chips";

const options = [
  { value: "single-value", label: "Single Value", icon: Hash },
  { value: "gauge", label: "Gauge", icon: Gauge },
  { value: "table", label: "Data Table", icon: Table2 },
];

const meta = {
  title: "Composed/ChoiceChips",
  component: ChoiceChips,
  tags: ["autodocs"],
  args: { label: "Fits this result", options, value: "single-value" },
} satisfies Meta<typeof ChoiceChips>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    return <ChoiceChips {...args} value={value} onChange={setValue} />;
  },
};

export const Wrapping: Story = {
  decorators: [(Story) => <div className="w-64">{Story()}</div>],
};

export const NothingSelected: Story = { args: { value: "bar" } };

/**
 * The selected chip has a 1px azure ring; focus adds the shared 2px ring with
 * an offset. Computed styles: only a browser resolves the two.
 */
export const SelectedAndFocused: Story = {
  // Room for the focus ring, so a capture of the story holds all of it.
  decorators: [(Story) => <div className="p-2">{Story()}</div>],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const selected = canvas.getByRole("radio", { name: "Single Value" });
    const other = canvas.getByRole("radio", { name: "Gauge" });
    const style = getComputedStyle(selected);
    // The azure --ring token, as the browser writes it.
    const probe = canvasElement.appendChild(document.createElement("i"));
    probe.style.color = "hsl(var(--ring))";
    const azure = getComputedStyle(probe).color;
    probe.remove();

    await expect(style.borderTopColor).toBe(azure);
    await expect(style.boxShadow).toContain(`${azure} 0px 0px 0px 1px`);
    await expect(style.borderTopLeftRadius).toBe("6px");
    await expect(style.fontWeight).toBe(getComputedStyle(other).fontWeight);

    await userEvent.tab();
    await expect(selected).toHaveFocus();
    // 2px offset plus a 2px ring.
    await waitFor(() =>
      expect(style.boxShadow).toContain(`${azure} 0px 0px 0px 4px`),
    );
  },
};
