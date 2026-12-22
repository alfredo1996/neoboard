import type { Meta, StoryObj } from "@storybook/react";
import { expect, waitFor, within } from "storybook/test";
import { PieChart } from "@/charts/pie-chart";
import { drawnLabels, labelClashes } from "./drawn-labels";

const meta = {
  title: "Charts/PieChart",
  component: PieChart,
  parameters: { layout: "padded" },
  tags: ["autodocs"],
  decorators: [
    (Story) => (
      <div style={{ width: "100%", height: 400 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PieChart>;

export default meta;
type Story = StoryObj<typeof meta>;

const segmentData = [
  { name: "Desktop", value: 1048 },
  { name: "Mobile", value: 735 },
  { name: "Tablet", value: 580 },
  { name: "Smart TV", value: 234 },
  { name: "Other", value: 154 },
];

export const Default: Story = {
  args: {
    data: segmentData,
  },
  // Slices, labels, legend and the donut hole are all canvas. What is left in
  // the DOM is the accessible name and the canvas itself — so this asserts the
  // chart mounted and describes its five segments, and nothing more than that.
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("img", { name: "Pie chart with 5 segments" });
    // The chart draws once IBM Plex Sans has loaded (#2226), so the canvas
    // appears a moment after mount.
    await waitFor(() =>
      expect(canvasElement.querySelector("canvas")).toBeInTheDocument(),
    );
    await expect(canvas.queryByRole("alert")).not.toBeInTheDocument();
  },
};

export const Donut: Story = {
  args: {
    data: segmentData,
    donut: true,
  },
};

export const NoLabels: Story = {
  args: {
    data: segmentData,
    showLabel: false,
  },
};

export const NoLegend: Story = {
  args: {
    data: segmentData,
    showLegend: false,
  },
};

export const EmptyState: Story = {
  args: {
    data: [],
  },
  // Unlike bar-chart, an empty pie still mounts a live canvas with "No data"
  // drawn into it — there is no DOM empty state to assert, only the label.
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole("img", {
      name: "Pie chart with 0 segments",
    });
  },
};

/** #2227: slice labels carry the share; the centre is the total with the author's label under it. */
export const DonutCountsOrders: Story = {
  args: {
    donut: true,
    donutCenterText: "orders",
    data: [
      ["refunded", 412],
      ["shipped", 404],
      ["cancelled", 401],
      ["delivered", 401],
      ["pending", 382],
    ].map(([name, value]) => ({
      name: String(name),
      value: Number(value),
    })),
  },
};

/** #2227: past 6 slices the legend returns, since overlapping labels get hidden. */
export const DonutCrowded: Story = {
  args: {
    donut: true,
    data: Array.from({ length: 9 }, (_, i) => ({
      name: `Region ${i + 1}`,
      value: 900 - i * 80,
    })),
  },
};

/**
 * #2330 — `labelLayout.hideOverlap` only works when ECharts' LabelLayout
 * feature is registered. #2708 — an inside label wider than its slice is
 * dropped, so a slice here is wide enough for a short name; the thin ones go.
 */
export const InsideLabelsDoNotOverlap: Story = {
  args: {
    labelPosition: "inside",
    showLegend: false,
    showPercentage: false,
    data: Array.from({ length: 6 }, (_, i) => ({
      name: `Seg ${i + 1}`,
      value: 100 - i * 8,
    })),
  },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole("img");
    await waitFor(
      () => expect(drawnLabels(canvasElement).length).toBeGreaterThan(3),
      { timeout: 5000 },
    );
    expect(labelClashes(drawnLabels(canvasElement))).toEqual([]);
  },
};
