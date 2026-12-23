import type { ReactElement } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeAll } from "vitest";
import { Combobox } from "../combobox";
import { DataGridFacetedFilter } from "../data-grid-faceted-filter";
import { MultiSelect } from "../multi-select";
import { ParamMultiSelector } from "../parameter-widgets/param-multi-selector";
import { ParamSelector } from "../parameter-widgets/param-selector";

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

const options = [{ value: "a", label: "Alpha" }];
const noop = () => {};

// #1676: cmdk's search box is a combobox named only by its Command's label.
describe("the search box of an open dropdown has a name", () => {
  it.each<[string, string, ReactElement]>([
    [
      "Combobox",
      "Search letters...",
      <Combobox
        key="c"
        options={options}
        searchPlaceholder="Search letters..."
      />,
    ],
    [
      "MultiSelect",
      "Search letters...",
      <MultiSelect
        key="m"
        options={options}
        value={[]}
        onChange={noop}
        searchPlaceholder="Search letters..."
      />,
    ],
    [
      "DataGridFacetedFilter",
      "Letter",
      <DataGridFacetedFilter key="f" title="Letter" options={options} />,
    ],
    [
      "ParamSelector",
      "Search…",
      <ParamSelector
        key="p"
        parameterName="letter"
        options={options}
        value=""
        onChange={noop}
        searchable
      />,
    ],
    [
      "ParamMultiSelector",
      "Search…",
      <ParamMultiSelector
        key="pm"
        parameterName="letters"
        options={options}
        values={[]}
        onChange={noop}
        searchable
      />,
    ],
  ])("%s", async (_component, name, element) => {
    render(element);
    await userEvent.click(
      screen.queryByRole("combobox") ?? screen.getByRole("button"),
    );
    expect(screen.getByRole("combobox", { name })).toHaveAttribute(
      "cmdk-input",
    );
  });
});
