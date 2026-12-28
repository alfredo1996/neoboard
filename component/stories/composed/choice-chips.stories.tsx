import type { Meta, StoryObj } from "@storybook/react";
import { useState } from "react";
import { Gauge, Hash, Table2 } from "lucide-react";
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
