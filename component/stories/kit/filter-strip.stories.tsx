import type { Meta, StoryObj } from "@storybook/react";
import { expect, userEvent, within } from "storybook/test";
import { FilterStrip } from "@/components/kit/filter-strip";

const filters = [
  { id: "region", label: "Region", value: "North" },
  { id: "year", label: "Year", value: "2026", isDefault: true },
  { id: "segment", label: "Segment" },
];

const meta = {
  title: "Kit/FilterStrip",
  component: FilterStrip,
  parameters: { layout: "fullscreen" },
  args: {
    filters,
    onRemove: () => {},
    onClearAll: () => {},
    onExpandedChange: () => {},
  },
  decorators: [
    (Story) => (
      <div className="bg-background px-7">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof FilterStrip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One chip per selector: differs (value and ×), holds its default, not set. */
export const ChipStates: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(c.getAllByRole("listitem")).toHaveLength(3);
    await expect(
      c.getByRole("button", { name: "Remove Region filter" }),
    ).toBeVisible();
    await expect(c.getAllByRole("listitem")[2]).toHaveTextContent(
      "Segment: not set",
    );
  },
};

/** The thin line the chevron folds the bar to. */
export const Collapsed: Story = {
  args: { expanded: false },
  play: async ({ canvasElement }) => {
    const line = within(canvasElement).getByRole("button", {
      name: "Filters · 1 set · Region: North",
    });
    await expect(line).toHaveAttribute("aria-expanded", "false");
    await userEvent.hover(line);
  },
};

export const NothingSet: Story = {
  args: { filters: filters.slice(1) },
};
