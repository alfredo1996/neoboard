import type { Meta, StoryObj } from "@storybook/react";
import { SingleValueChart } from "@/charts/single-value-chart";

const meta = {
  title: "Charts/SingleValueChart",
  component: SingleValueChart,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
} satisfies Meta<typeof SingleValueChart>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    value: 12847,
    format: (v: number) => v.toLocaleString("en-US"),
  },
};

export const WithTrend: Story = {
  args: {
    value: 45231,
    prefix: "$",
    format: (v: number) => v.toLocaleString("en-US"),
    trend: { direction: "up", label: "+12.5% from last month" },
  },
};

export const DownwardTrend: Story = {
  args: {
    value: 24.5,
    suffix: "%",
    trend: { direction: "down", label: "-3.2% from last week" },
  },
};

export const Loading: Story = {
  args: {
    value: 0,
    loading: true,
  },
};

export const ErrorState: Story = {
  args: {
    value: 0,
    error: new Error("Failed to fetch data"),
  },
};

export const Dashboard: Story = {
  args: { value: 45231, prefix: "$" },
  render: () => (
    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
      {[
        {
          label: "Revenue",
          props: {
            value: 45231,
            prefix: "$",
            format: (v: number) => v.toLocaleString("en-US"),
            trend: { direction: "up" as const, label: "+12.5%" },
          },
        },
        {
          label: "Users",
          props: {
            value: 12847,
            format: (v: number) => v.toLocaleString("en-US"),
            trend: { direction: "up" as const, label: "+4.2%" },
          },
        },
        {
          label: "Conversion",
          props: {
            value: 24.5,
            suffix: "%",
            trend: { direction: "down" as const, label: "-3.2%" },
          },
        },
        {
          label: "Session length",
          props: {
            value: "3m 42s",
            trend: { direction: "neutral" as const, label: "No change" },
          },
        },
      ].map(({ label, props }) => (
        <div key={label}>
          <p className="text-sm font-medium text-muted-foreground">{label}</p>
          <SingleValueChart {...props} />
        </div>
      ))}
    </div>
  ),
};

export const CompactWithFullValue: Story = {
  args: {
    value: 3250044.58,
    prefix: "$",
    numberFormat: "compact",
    decimalPlaces: 1,
  },
};
