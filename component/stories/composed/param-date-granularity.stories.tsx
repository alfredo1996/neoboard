"use client";
import * as React from "react";
import type { Meta, StoryObj } from "@storybook/react";
import { DatePickerParameter, DateRangeParameter } from "@/components/composed";
import { userEvent, waitFor } from "storybook/test";
import { FormatLocaleProvider } from "@/lib/format-locale";

/** Opens the popover so the grid is in the axe scan. */
const openGrid: Story["play"] = async ({ canvasElement }) => {
  const trigger = canvasElement.querySelector("button");
  if (trigger) await userEvent.click(trigger);
  await waitFor(() => {
    if (!document.querySelector("[data-slot=period-grid]")) {
      throw new Error("grid not open");
    }
  });
};

const meta = {
  title: "Composed/Date selector granularity",
  parameters: { layout: "centered" },
  tags: ["autodocs"],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function Single({
  granularity,
  initial,
  locale,
}: Readonly<{
  granularity: "month" | "year";
  initial: string;
  locale?: string;
}>) {
  const [value, setValue] = React.useState(initial);
  return (
    <div className="w-64">
      <FormatLocaleProvider locale={locale}>
        <DatePickerParameter
          parameterName="period"
          value={value}
          granularity={granularity}
          onChange={setValue}
        />
      </FormatLocaleProvider>
    </div>
  );
}

function Range({
  granularity,
  locale,
}: Readonly<{ granularity: "month" | "year"; locale?: string }>) {
  const [from, setFrom] = React.useState("2019-03");
  const [to, setTo] = React.useState("2019-06");
  return (
    <div className="w-72">
      <FormatLocaleProvider locale={locale}>
        <DateRangeParameter
          parameterName="period"
          from={from}
          to={to}
          granularity={granularity}
          onChange={(f, t) => {
            setFrom(f);
            setTo(t);
          }}
        />
      </FormatLocaleProvider>
    </div>
  );
}

export const MonthSingle: Story = {
  play: openGrid,
  render: () => <Single granularity="month" initial="2019-03" />,
};

export const MonthSingleItalian: Story = {
  play: openGrid,
  render: () => <Single granularity="month" initial="2019-03" locale="it-IT" />,
};

export const YearSingle: Story = {
  play: openGrid,
  render: () => <Single granularity="year" initial="2019" />,
};

export const MonthRange: Story = {
  play: openGrid,
  render: () => <Range granularity="month" locale="it-IT" />,
};
