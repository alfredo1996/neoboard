import type { ComponentProps } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeAll } from "vitest";
import { ParamSelector } from "../parameter-widgets/param-selector";
import { ParamMultiSelector } from "../parameter-widgets/param-multi-selector";
import { ParamLabelScope } from "../parameter-widgets/param-label";
import { NumberRangeSlider } from "../parameter-widgets/number-range-slider";

// cmdk calls scrollIntoView which jsdom doesn't implement
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

describe("ParamLabelScope (#2232)", () => {
  it("names the control after the widget title, with a placeholder and no label line", () => {
    render(
      <ParamLabelScope label="Region">
        <ParamSelector
          parameterName="gallery_region"
          options={[]}
          value=""
          onChange={vi.fn()}
        />
      </ParamLabelScope>,
    );
    const trigger = screen.getByRole("combobox", { name: "Region" });
    expect(trigger).toHaveTextContent("Pick a region…");
    // The card header shows the title: no second line of it in the body
    expect(screen.queryByText("Region")).toBeNull();
    expect(screen.queryByText("Gallery region")).toBeNull();
  });

  it("names the clear button, and the cascade hints, by the page's names", () => {
    const { rerender } = render(
      <ParamLabelScope label="Movie" parentLabel="Director">
        <ParamSelector
          parameterName="test_movie"
          parentParameterName="test_director"
          options={[]}
          value=""
          onChange={vi.fn()}
        />
      </ParamLabelScope>,
    );
    expect(screen.getByRole("combobox")).toHaveTextContent(
      "Select Director first…",
    );
    expect(screen.getByText("Filtered by Director")).toBeInTheDocument();
    rerender(
      <ParamLabelScope label="Movie" parentLabel="Director">
        <ParamSelector
          parameterName="test_movie"
          parentParameterName="test_director"
          parentValue="x"
          options={[{ value: "m", label: "M" }]}
          value="m"
          onChange={vi.fn()}
        />
      </ParamLabelScope>,
    );
    expect(
      screen.getByRole("button", { name: "Clear Movie" }),
    ).toBeInTheDocument();
  });

  it("the multi-select hint uses the parent's name on the page too", () => {
    render(
      <ParamLabelScope parentLabel="Director">
        <ParamMultiSelector
          parameterName="movies"
          parentParameterName="test_director"
          options={[]}
          values={[]}
          onChange={vi.fn()}
        />
      </ParamLabelScope>,
    );
    expect(screen.getByText("Filtered by Director")).toBeInTheDocument();
  });

  it("without a scope, still draws the humanised key as a visible label", () => {
    render(
      <ParamSelector
        parameterName="gallery_region"
        options={[]}
        value=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText("Gallery region")).toBeInTheDocument();
  });
});

describe("ParamSelector — empty options message", () => {
  it("shows 'No options available' in dropdown when options is empty and loading is false", () => {
    render(
      <ParamSelector
        parameterName="movie"
        options={[]}
        value=""
        onChange={vi.fn()}
        loading={false}
      />,
    );

    // Open the select by clicking the trigger
    const trigger = screen.getByRole("combobox");
    fireEvent.click(trigger);

    expect(screen.getByText("No options available")).toBeInTheDocument();
  });

  it("does not show 'No options available' when options are present", () => {
    render(
      <ParamSelector
        parameterName="movie"
        options={[{ value: "a", label: "A" }]}
        value=""
        onChange={vi.fn()}
        loading={false}
      />,
    );

    const trigger = screen.getByRole("combobox");
    fireEvent.click(trigger);

    expect(screen.queryByText("No options available")).toBeNull();
  });

  it("does not show 'No options available' while loading", () => {
    render(
      <ParamSelector
        parameterName="movie"
        options={[]}
        value=""
        onChange={vi.fn()}
        loading={true}
      />,
    );

    // Loading renders skeletons, not the select
    expect(screen.queryByText("No options available")).toBeNull();
  });
});

const searchOptions = [
  { value: "apple", label: "Apple" },
  { value: "banana", label: "Banana" },
  { value: "cherry", label: "Cherry" },
];

describe("ParamSelector — searchable mode", () => {
  it("filters options client-side when typing", async () => {
    const user = userEvent.setup();
    render(
      <ParamSelector
        parameterName="fruit"
        options={searchOptions}
        value=""
        onChange={vi.fn()}
        searchable
      />,
    );

    // Open the popover
    await user.click(screen.getByRole("combobox"));

    // All options visible initially
    expect(screen.getByText("Apple")).toBeInTheDocument();
    expect(screen.getByText("Banana")).toBeInTheDocument();
    expect(screen.getByText("Cherry")).toBeInTheDocument();

    // Type in search
    const input = screen.getByPlaceholderText("Search…");
    await user.type(input, "ban");

    // Only matching option visible
    expect(screen.getByText("Banana")).toBeInTheDocument();
    expect(screen.queryByText("Apple")).not.toBeInTheDocument();
    expect(screen.queryByText("Cherry")).not.toBeInTheDocument();
  });

  it("re-selecting the shown option does not call onChange; the X still clears (#2326)", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ParamSelector
        parameterName="fruit"
        options={searchOptions}
        value="apple"
        onChange={onChange}
        searchable
      />,
    );
    await user.click(screen.getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: /Apple/ }));
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /clear/i }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith("");
  });

  it("calls onSearch callback when typing", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();
    render(
      <ParamSelector
        parameterName="fruit"
        options={searchOptions}
        value=""
        onChange={vi.fn()}
        searchable
        onSearch={onSearch}
      />,
    );

    await user.click(screen.getByRole("combobox"));
    const input = screen.getByPlaceholderText("Search…");
    await user.type(input, "ch");

    expect(onSearch).toHaveBeenCalled();
    // Last call should contain the full typed text
    const lastCall = onSearch.mock.calls[onSearch.mock.calls.length - 1][0];
    expect(lastCall).toContain("ch");
  });
});

describe("ParamMultiSelector — searchable mode", () => {
  it("filters options client-side when typing", async () => {
    const user = userEvent.setup();
    render(
      <ParamMultiSelector
        parameterName="fruits"
        options={searchOptions}
        values={[]}
        onChange={vi.fn()}
        searchable
      />,
    );

    await user.click(screen.getByRole("combobox"));

    expect(screen.getByText("Apple")).toBeInTheDocument();
    expect(screen.getByText("Banana")).toBeInTheDocument();
    expect(screen.getByText("Cherry")).toBeInTheDocument();

    const input = screen.getByPlaceholderText("Search…");
    await user.type(input, "app");

    expect(screen.getByText("Apple")).toBeInTheDocument();
    expect(screen.queryByText("Banana")).not.toBeInTheDocument();
    expect(screen.queryByText("Cherry")).not.toBeInTheDocument();
  });

  it("retains search input after selecting an option", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ParamMultiSelector
        parameterName="fruits"
        options={searchOptions}
        values={[]}
        onChange={onChange}
        searchable
      />,
    );

    await user.click(screen.getByRole("combobox"));
    const input = screen.getByPlaceholderText("Search…");
    await user.type(input, "a");

    // Select Apple — multi-select stays open
    await user.click(screen.getByText("Apple"));
    expect(onChange).toHaveBeenCalledWith(["apple"]);

    // Search input should still be functional (popover stays open for multi-select)
    expect(input).toBeInTheDocument();
  });
});

// #1411: the realistic seed shape is `id AS value, name AS label`. cmdk used
// to score items on `value`, so typing a visible label hid its own option.
const idOptions = [
  { value: "4:p:1", label: "Keanu Reeves" },
  { value: "4:p:2", label: "Carrie-Anne Moss" },
  { value: "4:p:3", label: "Laurence Fishburne" },
];
// Two people can share a name; only the id tells them apart.
const sameNameOptions = [
  { value: "4:p:10", label: "Tom Smith" },
  { value: "4:p:11", label: "Tom Smith" },
];

describe("ParamSelector — filters on the visible label (#1411)", () => {
  async function openAndType(
    props: Partial<ComponentProps<typeof ParamSelector>>,
    term: string,
  ) {
    const user = userEvent.setup();
    render(
      <ParamSelector
        parameterName="actor"
        options={idOptions}
        value=""
        onChange={vi.fn()}
        searchable
        {...props}
      />,
    );
    await user.click(screen.getByRole("combobox"));
    const input = screen.getByPlaceholderText("Search…");
    await user.click(input);
    if (term) await user.type(input, term);
    return user;
  }

  it("keeps an option whose label matches although its value does not", async () => {
    await openAndType({}, "Keanu");
    expect(screen.getByText("Keanu Reeves")).toBeInTheDocument();
    expect(screen.queryByText("Carrie-Anne Moss")).not.toBeInTheDocument();
    expect(screen.queryByText("No options found.")).not.toBeInTheDocument();
  });

  it("does not match on the hidden value", async () => {
    await openAndType({}, "4:p");
    expect(screen.getByText("No options found.")).toBeInTheDocument();
  });

  it("still passes the typed term to onSearch", async () => {
    const onSearch = vi.fn();
    await openAndType({ onSearch }, "Keanu");
    expect(onSearch).toHaveBeenLastCalledWith("Keanu");
  });

  // #1743: closing unmounts the search box without cmdk reporting the empty
  // value, so the caller kept filtering on a term nobody could see.
  it("clears the search term when Escape closes the popover (#1743)", async () => {
    const onSearch = vi.fn();
    const user = await openAndType({ onSearch }, "Keanu");
    await user.keyboard("{Escape}");
    expect(screen.queryByPlaceholderText("Search…")).not.toBeInTheDocument();
    expect(onSearch).toHaveBeenLastCalledWith("");
  });

  it("clears the search term when picking an option closes the popover (#1743)", async () => {
    const onSearch = vi.fn();
    const user = await openAndType({ onSearch }, "Keanu");
    await user.click(screen.getByText("Keanu Reeves"));
    expect(screen.queryByPlaceholderText("Search…")).not.toBeInTheDocument();
    expect(onSearch).toHaveBeenLastCalledWith("");
  });

  it("selects the underlying value, not the label", async () => {
    const onChange = vi.fn();
    const user = await openAndType({ onChange }, "Keanu");
    await user.click(screen.getByText("Keanu Reeves"));
    expect(onChange).toHaveBeenCalledWith("4:p:1");
  });

  it("keeps options that share a label distinct for keyboard selection", async () => {
    const onChange = vi.fn();
    const user = await openAndType({ onChange, options: sameNameOptions }, "");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith("4:p:11");
  });

  it("keeps an option with an empty value findable by its label", async () => {
    await openAndType(
      { options: [{ value: "", label: "(none)" }, ...idOptions] },
      "none",
    );
    expect(screen.getByRole("option", { name: "(none)" })).toBeInTheDocument();
  });

  it("keeps values that differ only by whitespace distinct for keyboard selection", async () => {
    const onChange = vi.fn();
    const user = await openAndType(
      {
        onChange,
        options: [
          { value: "NY", label: "New York" },
          { value: "NY ", label: "New York (padded)" },
        ],
      },
      "",
    );
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith("NY ");
  });

  it("renders server-filtered results unfiltered", async () => {
    // The seed matched "keanu@" on an email column; the label cannot match.
    await openAndType({ serverFiltered: true }, "keanu@");
    expect(screen.getByText("Keanu Reeves")).toBeInTheDocument();
    expect(screen.getByText("Carrie-Anne Moss")).toBeInTheDocument();
    expect(screen.queryByText("No options found.")).not.toBeInTheDocument();
  });
});

describe("ParamMultiSelector — filters on the visible label (#1411)", () => {
  async function openAndType(
    props: Partial<ComponentProps<typeof ParamMultiSelector>>,
    term: string,
  ) {
    const user = userEvent.setup();
    render(
      <ParamMultiSelector
        parameterName="actors"
        options={idOptions}
        values={[]}
        onChange={vi.fn()}
        searchable
        {...props}
      />,
    );
    await user.click(screen.getByRole("combobox"));
    const input = screen.getByPlaceholderText("Search…");
    await user.click(input);
    if (term) await user.type(input, term);
    return user;
  }

  it("keeps an option whose label matches although its value does not", async () => {
    await openAndType({}, "Keanu");
    expect(screen.getByText("Keanu Reeves")).toBeInTheDocument();
    expect(screen.queryByText("Carrie-Anne Moss")).not.toBeInTheDocument();
  });

  it("still passes the typed term to onSearch", async () => {
    const onSearch = vi.fn();
    await openAndType({ onSearch }, "Keanu");
    expect(onSearch).toHaveBeenLastCalledWith("Keanu");
  });

  it("clears the search term when Escape closes the popover (#1743)", async () => {
    const onSearch = vi.fn();
    const user = await openAndType({ onSearch }, "Keanu");
    await user.keyboard("{Escape}");
    expect(screen.queryByPlaceholderText("Search…")).not.toBeInTheDocument();
    expect(onSearch).toHaveBeenLastCalledWith("");
  });

  it("keeps the search term while a pick leaves the popover open", async () => {
    const onSearch = vi.fn();
    const user = await openAndType({ onSearch }, "Keanu");
    await user.click(screen.getByText("Keanu Reeves"));
    expect(onSearch).toHaveBeenLastCalledWith("Keanu");
  });

  it("selects the underlying value, not the label", async () => {
    const onChange = vi.fn();
    const user = await openAndType({ onChange }, "Keanu");
    await user.click(screen.getByText("Keanu Reeves"));
    expect(onChange).toHaveBeenCalledWith(["4:p:1"]);
  });

  it("keeps options that share a label distinct for keyboard selection", async () => {
    const onChange = vi.fn();
    const user = await openAndType({ onChange, options: sameNameOptions }, "");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith(["4:p:11"]);
  });

  it("does not match on the hidden value", async () => {
    await openAndType({}, "4:p");
    expect(screen.getByText("No options found.")).toBeInTheDocument();
  });

  it("keeps an option with an empty value findable by its label", async () => {
    await openAndType(
      { options: [{ value: "", label: "(none)" }, ...idOptions] },
      "none",
    );
    expect(screen.getByRole("option", { name: "(none)" })).toBeInTheDocument();
  });

  it("keeps values that differ only by whitespace distinct for keyboard selection", async () => {
    const onChange = vi.fn();
    const user = await openAndType(
      {
        onChange,
        options: [
          { value: "NY", label: "New York" },
          { value: "NY ", label: "New York (padded)" },
        ],
      },
      "",
    );
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith(["NY "]);
  });

  it("renders server-filtered results unfiltered", async () => {
    // The seed matched "keanu@" on an email column; the label cannot match.
    await openAndType({ serverFiltered: true }, "keanu@");
    expect(screen.getByText("Keanu Reeves")).toBeInTheDocument();
    expect(screen.getByText("Carrie-Anne Moss")).toBeInTheDocument();
    expect(screen.queryByText("No options found.")).not.toBeInTheDocument();
  });
});

// #1744: a debounced search refetch replaces `options` under an open popover.
// The bug lived in useSeedQuery (#1747 keeps `loading` false across that
// refetch); these pin the component half, so they pass on today's code and
// cannot be shown red first. Closing the popover on an options change turns
// both red.
const refetchedOptions = [
  { value: "4:p:1", label: "Keanu Reeves" },
  { value: "4:p:9", label: "Keanu Jr" },
];

describe("searchable selectors keep the typed term when options are replaced (#1744)", () => {
  it("ParamSelector stays open with the term and lists the new options", async () => {
    const user = userEvent.setup();
    const props = {
      parameterName: "actor",
      value: "",
      onChange: vi.fn(),
      loading: false,
      searchable: true,
    };
    const { rerender } = render(
      <ParamSelector {...props} options={idOptions} />,
    );
    await user.click(screen.getByRole("combobox"));
    await user.type(screen.getByPlaceholderText("Search…"), "Keanu");

    rerender(<ParamSelector {...props} options={refetchedOptions} />);

    expect(screen.getByPlaceholderText("Search…")).toHaveValue("Keanu");
    expect(screen.getByText("Keanu Reeves")).toBeInTheDocument();
    expect(screen.getByText("Keanu Jr")).toBeInTheDocument();
  });

  it("ParamMultiSelector stays open with the term and lists the new options", async () => {
    const user = userEvent.setup();
    const props = {
      parameterName: "actors",
      values: [],
      onChange: vi.fn(),
      loading: false,
      searchable: true,
    };
    const { rerender } = render(
      <ParamMultiSelector {...props} options={idOptions} />,
    );
    await user.click(screen.getByRole("combobox"));
    await user.type(screen.getByPlaceholderText("Search…"), "Keanu");

    rerender(<ParamMultiSelector {...props} options={refetchedOptions} />);

    expect(screen.getByPlaceholderText("Search…")).toHaveValue("Keanu");
    expect(screen.getByText("Keanu Reeves")).toBeInTheDocument();
    expect(screen.getByText("Keanu Jr")).toBeInTheDocument();
  });
});

// #2159: a value set past the seed's LIMIT has no loaded option.
describe("selectors show a value that is not among the loaded options (#2159)", () => {
  const props = {
    parameterName: "fruit",
    options: searchOptions,
    onChange: vi.fn(),
  };
  it.each([
    ["ParamSelector", () => <ParamSelector {...props} value="durian" />],
    [
      "ParamSelector (searchable)",
      () => <ParamSelector {...props} value="durian" searchable />,
    ],
    [
      "ParamMultiSelector",
      () => <ParamMultiSelector {...props} values={["durian"]} />,
    ],
  ])("%s shows it in the field", (_, ui) => {
    render(ui());
    expect(screen.getByText("durian")).toBeInTheDocument();
  });
});

describe("ParamLabelScope inline (#2626)", () => {
  const opts = [
    { label: "Europe", value: "EU" },
    { label: "Asia", value: "AS" },
  ];
  const inline = (ui: React.ReactNode) =>
    render(<ParamLabelScope inline>{ui}</ParamLabelScope>);

  it("a single select lists its values on arrival, with search, and has no clear", async () => {
    const onChange = vi.fn();
    inline(
      <ParamSelector
        parameterName="region"
        options={opts}
        value="EU"
        onChange={onChange}
        searchable
      />,
    );
    expect(screen.queryByRole("combobox", { name: /region/i })).toBeNull();
    expect(screen.getByPlaceholderText("Search…")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Europe" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /clear/i })).toBeNull();
    await userEvent.click(screen.getByRole("option", { name: "Asia" }));
    expect(onChange).toHaveBeenCalledWith("AS");
  });

  it("a multi-select lists its values on arrival, checks the current ones and has no Clear", () => {
    inline(
      <ParamMultiSelector
        parameterName="region"
        options={opts}
        values={["AS"]}
        onChange={vi.fn()}
        searchable
      />,
    );
    expect(screen.getByRole("option", { name: "Asia" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("option", { name: "Europe" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(screen.queryByRole("button", { name: /clear/i })).toBeNull();
  });

  it("a number range has no Reset, with its inputs shown as the app shows them", () => {
    inline(
      <NumberRangeSlider
        parameterName="price"
        min={0}
        max={10}
        value={[2, 8]}
        onChange={vi.fn()}
        onClear={vi.fn()}
        showInputs
      />,
    );
    expect(screen.queryByRole("button", { name: /reset|clear/i })).toBeNull();
  });

  it("a multi-select draws no label of its own: the popover's heading names it", () => {
    inline(
      <ParamMultiSelector
        parameterName="region"
        options={opts}
        values={[]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByText("Region")).toBeNull();
  });

  it("a multi-select keeps its 'Filtered by' hint, named as the card names the parent", () => {
    render(
      <ParamLabelScope inline parentLabel="Continent">
        <ParamMultiSelector
          parameterName="country"
          parentParameterName="continent"
          parentValue="EU"
          options={opts}
          values={[]}
          onChange={vi.fn()}
        />
      </ParamLabelScope>,
    );
    expect(screen.getByText("Filtered by Continent")).toBeInTheDocument();
  });

  it.each([
    [
      "single",
      <ParamSelector
        key="s"
        parameterName="country"
        parentParameterName="continent"
        waitingFor="year"
        options={opts}
        value=""
        onChange={vi.fn()}
      />,
    ],
    [
      "multi",
      <ParamMultiSelector
        key="m"
        parameterName="country"
        parentParameterName="continent"
        waitingFor="year"
        options={opts}
        values={[]}
        onChange={vi.fn()}
      />,
    ],
  ])(
    "a %s select held back by another parameter names that one, not the set parent",
    (_n, ui) => {
      render(
        <ParamLabelScope inline parentLabel="Continent">
          {ui}
        </ParamLabelScope>,
      );
      expect(screen.getByText("Select Year first…")).toBeInTheDocument();
      expect(screen.queryByText(/Continent/)).toBeNull();
    },
  );

  it.each([
    [
      "single",
      <ParamSelector
        key="s"
        parameterName="country"
        parentParameterName="continent"
        options={opts}
        value=""
        onChange={vi.fn()}
      />,
    ],
    [
      "multi",
      <ParamMultiSelector
        key="m"
        parameterName="country"
        parentParameterName="continent"
        options={opts}
        values={[]}
        onChange={vi.fn()}
      />,
    ],
  ])(
    "a %s select whose parent is unset offers no options, only what to pick first",
    (_n, ui) => {
      render(
        <ParamLabelScope inline parentLabel="Continent">
          {ui}
        </ParamLabelScope>,
      );
      expect(screen.queryAllByRole("option")).toHaveLength(0);
      expect(screen.getByText("Select Continent first…")).toBeInTheDocument();
      expect(screen.getByText("Filtered by Continent")).toBeInTheDocument();
    },
  );

  it("onPick fires when a value is picked, including the one already shown", async () => {
    const onPick = vi.fn();
    render(
      <ParamLabelScope inline onPick={onPick}>
        <ParamSelector
          parameterName="region"
          options={opts}
          value="EU"
          onChange={vi.fn()}
        />
      </ParamLabelScope>,
    );
    await userEvent.click(screen.getByRole("option", { name: "Asia" }));
    await userEvent.click(screen.getByRole("option", { name: "Europe" }));
    expect(onPick).toHaveBeenCalledTimes(2);
  });

  it("a multi-select toggle does not fire onPick", async () => {
    const onPick = vi.fn();
    render(
      <ParamLabelScope inline onPick={onPick}>
        <ParamMultiSelector
          parameterName="region"
          options={opts}
          values={[]}
          onChange={vi.fn()}
        />
      </ParamLabelScope>,
    );
    await userEvent.click(screen.getByRole("option", { name: "Asia" }));
    expect(onPick).not.toHaveBeenCalled();
  });

  // Inside the popover the list always has its search box: cmdk announces the
  // active option through that input, a bare focused div announces nothing.
  it("a single select with search off still shows the search box, focused by Tab, narrowed by typing, picked by arrows and Enter", async () => {
    const onChange = vi.fn();
    inline(
      <ParamSelector
        parameterName="region"
        options={opts}
        value=""
        onChange={onChange}
        searchable={false}
      />,
    );
    await userEvent.tab();
    expect(screen.getByPlaceholderText("Search…")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith("AS");
  });

  it("a multi-select with search off still shows the search box, narrowed by typing, toggled by arrows and Enter", async () => {
    const onChange = vi.fn();
    inline(
      <ParamMultiSelector
        parameterName="region"
        options={opts}
        values={[]}
        onChange={onChange}
        searchable={false}
      />,
    );
    await userEvent.tab();
    expect(screen.getByPlaceholderText("Search…")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith(["AS"]);
  });

  it("typing in the search box of a search-off select narrows its options", async () => {
    inline(
      <ParamSelector
        parameterName="region"
        options={opts}
        value=""
        onChange={vi.fn()}
      />,
    );
    await userEvent.type(screen.getByPlaceholderText("Search…"), "Asi");
    expect(screen.queryByRole("option", { name: "Europe" })).toBeNull();
    expect(screen.getByRole("option", { name: "Asia" })).toBeInTheDocument();
  });
});

describe("selector lists while their options query runs (#2675)", () => {
  const OPTS = [{ label: "Keanu", value: "k" }];
  // Both selectors share the rule; the dropdown opens on click.
  const cases = [
    {
      name: "ParamSelector",
      el: (options: typeof OPTS, fetching: boolean) => (
        <ParamSelector
          parameterName="movie"
          options={options}
          value=""
          onChange={vi.fn()}
          searchable
          fetching={fetching}
        />
      ),
    },
    {
      name: "ParamMultiSelector",
      el: (options: typeof OPTS, fetching: boolean) => (
        <ParamMultiSelector
          parameterName="movie"
          options={options}
          values={[]}
          onChange={vi.fn()}
          searchable
          fetching={fetching}
        />
      ),
    },
  ];

  describe.each(cases)("$name", ({ el }) => {
    const open = () => fireEvent.click(screen.getByRole("combobox"));

    it("shows Loading, not 'No options found.', when fetching with no options", () => {
      render(el([], true));
      open();
      expect(screen.getByText("Loading…")).toBeInTheDocument();
      expect(screen.queryByText("No options found.")).not.toBeInTheDocument();
    });

    it("shows 'No options found.' when not fetching with no options", () => {
      render(el([], false));
      open();
      expect(screen.getByText("No options found.")).toBeInTheDocument();
      expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
    });

    it("announces Loading through an always-mounted status outside the listbox, not a progressbar (F1)", () => {
      const { rerender } = render(el([], false));
      open();
      const status = screen.getByRole("status");
      expect(status).toHaveTextContent("");
      expect(screen.getByRole("listbox")).not.toContainElement(status);
      expect(screen.getByRole("listbox")).not.toHaveAttribute("aria-busy");

      rerender(el([], true));
      expect(screen.getByRole("status")).toBe(status);
      expect(status).toHaveTextContent("Loading…");
      expect(screen.queryByRole("progressbar")).toBeNull();
      expect(screen.getByRole("listbox")).toHaveAttribute("aria-busy", "true");
    });

    it("keeps the options beside the Loading row when fetching with options", () => {
      render(el(OPTS, true));
      open();
      expect(screen.getByText("Loading…")).toBeInTheDocument();
      expect(screen.getByText("Keanu")).toBeInTheDocument();
    });
  });
});

describe("the plain (non-searchable) select while its options query runs (#2675)", () => {
  const open = () => fireEvent.click(screen.getByRole("combobox"));

  it("shows a disabled Loading row, not 'No options available', while fetching", () => {
    render(
      <ParamSelector
        parameterName="movie"
        options={[]}
        value=""
        onChange={vi.fn()}
        fetching
      />,
    );
    open();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByText("No options available")).toBeNull();
  });

  it("keeps 'No options available' once settled", () => {
    render(
      <ParamSelector
        parameterName="movie"
        options={[]}
        value=""
        onChange={vi.fn()}
      />,
    );
    open();
    expect(screen.getByText("No options available")).toBeInTheDocument();
  });
});
