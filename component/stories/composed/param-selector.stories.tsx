import type { Meta, StoryObj } from "@storybook/react";
import { useState } from "react";
import { ParamMultiSelector } from "@/components/composed/parameter-widgets/param-multi-selector";
import { ParamSelector } from "@/components/composed/parameter-widgets/param-selector";
import { ParamLabelScope } from "@/components/composed/parameter-widgets/param-label";

const cities = [
  { value: "IT-ROM", label: "Rome" },
  { value: "IT-MIL", label: "Milan" },
  { value: "IT-NAP", label: "Naples" },
  { value: "IT-TRN", label: "Turin" },
];

const meta = {
  title: "Composed/ParamSelector",
  component: ParamSelector,
  parameters: {
    layout: "centered",
    docs: {
      description: {
        component:
          "Single-select parameter widget. `searchable` swaps the Radix select for a Command popover with a search input. Setting `parentParameterName` makes it **cascading**: the control is disabled and prompts for the parent until `parentValue` arrives (#1360 — this replaced the separate `CascadingSelector`, which had no way to type into it).",
      },
    },
  },
  tags: ["autodocs"],
  argTypes: {
    searchable: { control: "boolean" },
    loading: { control: "boolean" },
    parentValue: { control: "text" },
    parentParameterName: { control: "text" },
  },
} satisfies Meta<typeof ParamSelector>;

export default meta;
type Story = StoryObj<typeof meta>;

function Controlled(args: React.ComponentProps<typeof ParamSelector>) {
  const [value, setValue] = useState(args.value ?? "");
  return (
    <div className="w-[280px]">
      <ParamSelector {...args} value={value} onChange={setValue} />
    </div>
  );
}

export const Default: Story = {
  render: (args) => <Controlled {...args} />,
  args: {
    parameterName: "city",
    options: cities,
    value: "",
    onChange: () => {},
  },
};

export const Searchable: Story = {
  render: (args) => <Controlled {...args} />,
  args: {
    parameterName: "city",
    options: cities,
    value: "",
    onChange: () => {},
    searchable: true,
  },
};

/** Cascading, parent not yet chosen: disabled, prompting for the parent. */
export const CascadingWaitingForParent: Story = {
  // #1676: the trigger is not associated with its visible label
  parameters: { a11y: { test: "todo" } },
  render: (args) => <Controlled {...args} />,
  args: {
    parameterName: "city",
    options: [],
    value: "",
    onChange: () => {},
    searchable: true,
    parentParameterName: "country",
  },
};

/** Cascading, parent chosen: enabled, options loaded, search available. */
export const CascadingParentSet: Story = {
  // #1676: the trigger is not associated with its visible label
  parameters: { a11y: { test: "todo" } },
  render: (args) => <Controlled {...args} />,
  args: {
    parameterName: "city",
    options: cities,
    value: "IT-MIL",
    onChange: () => {},
    searchable: true,
    parentParameterName: "country",
    parentValue: "IT",
  },
};

/** The non-searchable variant is gated the same way. */
export const CascadingWaitingForParentPlain: Story = {
  render: (args) => <Controlled {...args} />,
  args: {
    parameterName: "city",
    options: [],
    value: "",
    onChange: () => {},
    parentParameterName: "country",
  },
};

export const Loading: Story = {
  render: (args) => <Controlled {...args} />,
  args: {
    parameterName: "city",
    options: [],
    value: "",
    onChange: () => {},
    loading: true,
  },
};

/** Inside a widget card that already shows the title: one name, no label line (#2232). */
export const NamedByTheWidgetTitle: Story = {
  render: (args) => (
    <ParamLabelScope label="Region">
      <Controlled {...args} />
    </ParamLabelScope>
  ),
  args: {
    parameterName: "gallery_region",
    options: cities,
    value: "",
    onChange: () => {},
  },
};

export const NamedByTheWidgetTitleDark: Story = {
  ...NamedByTheWidgetTitle,
  globals: { theme: "dark" },
};

/** A cascading child names its parent as the page does (#2232). */
export const CascadeNamedByParent: Story = {
  render: (args) => (
    <ParamLabelScope label="Movie" parentLabel="Director">
      <Controlled {...args} />
    </ParamLabelScope>
  ),
  args: {
    parameterName: "movie",
    parentParameterName: "test_director",
    options: cities,
    value: "",
    onChange: () => {},
  },
};

const LOOKS: [string, string][] = [
  ["default", "default"],
  ["azure", "azure"],
  ["citrine", "citrine"],
  ["sage", "sage"],
  ["rose", "ink"],
];

/**
 * A filter card per preset pair (#2368). The app sets data-field-fill and
 * data-field-border on the filter's wrapper; design-tokens.css redefines the
 * field tokens for that subtree. The axe gate runs on this story in both themes.
 */
export const FillAndBorderPresets: Story = {
  render: (args) => (
    <div className="grid w-[640px] grid-cols-2 gap-3">
      {LOOKS.map(([fill, border]) => (
        <div
          key={fill}
          className="rounded-md border bg-card p-4"
          data-field-fill={fill === "default" ? undefined : fill}
          data-field-border={border === "default" ? undefined : border}
        >
          <Controlled {...args} parameterName={`look_${fill}`} />
        </div>
      ))}
    </div>
  ),
  args: {
    parameterName: "city",
    options: cities,
    value: "",
    onChange: () => {},
  },
};

export const FillAndBorderPresetsDark: Story = {
  ...FillAndBorderPresets,
  globals: { theme: "dark" },
};

/**
 * An independent and a dependent selector side by side, single and multi, in
 * titled cards (#2523): the fields start at the same height and the dependency
 * reads "Filtered by Year" below the field.
 */
export const DependentBesideIndependent: Story = {
  parameters: { layout: "padded" },
  args: {
    parameterName: "year",
    options: cities,
    value: "",
    onChange: () => {},
  },
  render: () => (
    <div className="grid w-[640px] grid-cols-2 items-start gap-4">
      <ParamLabelScope label="Year">
        <ParamSelector
          parameterName="year"
          options={cities}
          value=""
          onChange={() => {}}
        />
      </ParamLabelScope>
      <ParamLabelScope label="Movie" parentLabel="Year">
        <ParamSelector
          parameterName="movie"
          options={cities}
          value=""
          onChange={() => {}}
          parentParameterName="year"
          parentValue="2020"
        />
      </ParamLabelScope>
      <ParamLabelScope label="Years">
        <ParamMultiSelector
          parameterName="years"
          options={cities}
          values={[]}
          onChange={() => {}}
        />
      </ParamLabelScope>
      <ParamLabelScope label="Movies" parentLabel="Year">
        <ParamMultiSelector
          parameterName="movies"
          options={cities}
          values={[]}
          onChange={() => {}}
          parentParameterName="year"
          parentValue="2020"
        />
      </ParamLabelScope>
    </div>
  ),
};

/**
 * The list of a filter chip's popover while its options query runs (#2675): a
 * status line outside the listbox, the old options kept. Gated by axe.
 */
export const FetchingInline: Story = {
  render: (args) => (
    <ParamLabelScope label="City" inline>
      <Controlled {...args} />
    </ParamLabelScope>
  ),
  args: {
    parameterName: "city",
    options: cities,
    value: "",
    onChange: () => {},
    searchable: true,
    fetching: true,
  },
};

export const FetchingInlineEmpty: Story = {
  ...FetchingInline,
  args: { ...FetchingInline.args, options: [] },
};
