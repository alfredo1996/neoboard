import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  act,
  cleanup,
} from "@testing-library/react";

vi.mock("@neoboard/components", async () => ({
  Field: (await import("@/__tests__/helpers/field-stub")).FieldStub,
  // The rest reach the DOM so aria-describedby is asserted, not dropped (#1951).
  Button: ({
    children,
    variant: _variant,
    size: _size,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: string;
    size?: string;
  }) => <button {...props}>{children}</button>,
  Label: ({
    children,
    htmlFor,
  }: React.PropsWithChildren<{ htmlFor?: string }>) => (
    <label htmlFor={htmlFor}>{children}</label>
  ),
  Input: ({
    id,
    value,
    onChange,
    ...props
  }: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input
      id={id}
      value={value}
      onChange={onChange}
      data-testid={id}
      {...props}
    />
  ),
  Select: ({
    children,
    value,
    onValueChange,
  }: React.PropsWithChildren<{
    value: string;
    onValueChange: (v: string) => void;
  }>) => (
    // The real trigger is the labelled button, so its id goes on the <select>.
    <select
      id={
        React.Children.toArray(children)
          .filter((c) => React.isValidElement<{ id?: string }>(c))
          .find((c) => c.props.id)?.props.id
      }
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
    >
      {children}
    </select>
  ),
  SelectContent: ({ children }: React.PropsWithChildren) => <>{children}</>,
  SelectItem: ({
    children,
    value,
  }: React.PropsWithChildren<{ value: string }>) => (
    <option value={value}>{children}</option>
  ),
  SelectTrigger: ({ children }: React.PropsWithChildren) => <>{children}</>,
  SelectValue: ({ placeholder }: { placeholder?: string }) => (
    <span>{placeholder}</span>
  ),
  Switch: ({
    id,
    checked,
    onCheckedChange,
  }: {
    id?: string;
    checked?: boolean;
    onCheckedChange?: (v: boolean) => void;
  }) => (
    <input
      type="checkbox"
      role="switch"
      id={id}
      checked={checked}
      onChange={(e) => onCheckedChange?.(e.target.checked)}
      data-testid={id}
    />
  ),
}));

vi.mock("lucide-react", () => {
  const Icon = () => <span />;
  return {
    Calendar: Icon,
    Type: Icon,
    ListFilter: Icon,
    SlidersHorizontal: Icon,
    GitBranch: Icon,
  };
});

vi.mock("../lazy-query-editor", () => ({
  QueryEditor: ({
    value,
    onChange,
    language,
    placeholder,
    showRun,
    "aria-labelledby": labelledby,
  }: {
    value?: string;
    onChange?: (v: string) => void;
    language?: string;
    placeholder?: string;
    showRun?: boolean;
    "aria-labelledby"?: string;
  }) => (
    <textarea
      data-testid="query-editor"
      data-show-run={String(showRun)}
      aria-labelledby={labelledby}
      data-language={language}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange?.(e.target.value)}
    />
  ),
}));

const mockSetParamUIType = vi.fn();
const mockSetDateSub = vi.fn();
const mockSetMultiSelect = vi.fn();
const mockSetParamWidgetName = vi.fn();
const mockSetChartOptions = vi.fn();

let mockStoreState: Record<string, unknown> = {};

vi.mock("@/stores/widget-editor-store", () => ({
  useWidgetEditorStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector(mockStoreState),
}));

import { ParameterConfigSection } from "../parameter-config-section";
import { useParameterStore } from "@/stores/parameter-store";

const baseSeedExecution = {
  isPending: false,
  isError: false,
  error: null,
  mutate: vi.fn(),
};

// #1824: the dashboard card asks for the options on the selector's saved
// database (card-container.test.tsx), so the editor's check runs there too.
describe("ParameterConfigSection — Test Seed Query runs on the selector's database (#1824)", () => {
  function testSeedWith(database: string) {
    mockStoreState = {
      paramUIType: "select",
      setParamUIType: vi.fn(),
      paramWidgetName: "db",
      setParamWidgetName: vi.fn(),
      multiSelect: false,
      setMultiSelect: vi.fn(),
      dateSub: "single",
      setDateSub: vi.fn(),
      chartOptions: { seedQuery: "SELECT 1" },
      setChartOptions: vi.fn(),
      connectionId: "conn-1",
      database,
    };
    const mutate = vi.fn();
    render(
      <ParameterConfigSection
        seedQueryExecution={{ ...baseSeedExecution, mutate }}
        seedPreviewOptions={null}
      />,
    );
    fireEvent.click(screen.getByText("Test Seed Query"));
    expect(mutate).toHaveBeenCalledTimes(1);
    return mutate.mock.calls[0][0] as Record<string, unknown>;
  }

  it("sends the database the selector saves", () => {
    expect(testSeedWith("neoboard")).toEqual({
      connectionId: "conn-1",
      query: "SELECT 1",
      database: "neoboard",
    });
  });

  it("sends no database when the selector saves none", () => {
    expect(testSeedWith("")).not.toHaveProperty("database");
  });
});

// #1951: a cascading child's seed query references $param_<parent>. The
// dashboard binds the parent's current value (use-seed-query-options.ts), so
// the editor's check does too — and refuses to run without one.
describe("ParameterConfigSection — Test Seed Query binds the cascade parent (#1951)", () => {
  beforeEach(() => {
    useParameterStore.getState().clearAll();
    useParameterStore.getState().setOptionalNames(new Map());
    useParameterStore.getState().setOptionalEmpties(new Map());
  });

  function renderSeed(
    chartOptions: Record<string, unknown>,
    isLabMode = false,
  ) {
    mockStoreState = {
      paramUIType: "select",
      setParamUIType: vi.fn(),
      paramWidgetName: "city",
      setParamWidgetName: vi.fn(),
      multiSelect: false,
      setMultiSelect: vi.fn(),
      dateSub: "single",
      setDateSub: vi.fn(),
      chartOptions,
      setChartOptions: vi.fn(),
      connectionId: "conn-1",
      database: "",
    };
    const mutate = vi.fn();
    render(
      <ParameterConfigSection
        seedQueryExecution={{ ...baseSeedExecution, mutate }}
        seedPreviewOptions={null}
        isLabMode={isLabMode}
      />,
    );
    return mutate;
  }

  /** Click Test Seed Query and report what a held-back button must show. */
  function clickTestSeed(mutate: ReturnType<typeof vi.fn>) {
    const button = screen.getByText("Test Seed Query");
    fireEvent.click(button);
    return {
      disabled: button.hasAttribute("disabled"),
      ran: mutate.mock.calls.length > 0,
      // The button names its hint, so a screen reader says why it is disabled.
      describedBy: button.getAttribute("aria-describedby"),
    };
  }

  function heldBackBy(hint: string) {
    return {
      disabled: true,
      ran: false,
      describedBy: screen.getByText(hint).id,
    };
  }

  const cascading = {
    parentParameterName: "country",
    seedQuery: "SELECT name FROM city WHERE country = $param_country",
  };

  it("sends the parent's dashboard value as param_<parent>", () => {
    useParameterStore
      .getState()
      .setParameter("country", "Italy", "Country", "country", "select");
    const mutate = renderSeed(cascading);
    fireEvent.click(screen.getByText("Test Seed Query"));
    expect(mutate).toHaveBeenCalledWith({
      connectionId: "conn-1",
      query: cascading.seedQuery,
      params: { param_country: "Italy" },
    });
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
  ])("does not run and says why when the parent is %s", (_, value) => {
    if (value !== undefined) {
      useParameterStore
        .getState()
        .setParameter("country", value, "Country", "country", "select");
    }
    const mutate = renderSeed(cascading);
    expect(clickTestSeed(mutate)).toEqual(
      heldBackBy("Pick a country value on the dashboard first"),
    );
  });

  // An optional parent left empty is ready, as on the dashboard (#2694).
  it.each([
    ["null", undefined, null],
    ["the imported empty value", "" as const, ""],
  ])("runs with %s when the optional parent is empty", (_, empty, sent) => {
    const store = useParameterStore.getState();
    store.setParameter("country", "", "Country", "country", "select");
    store.setOptionalNames(new Map([["country", "country"]]));
    if (empty !== undefined) {
      store.setOptionalEmpties(new Map([["country", empty]]));
    }
    const mutate = renderSeed(cascading);
    expect(clickTestSeed(mutate)).toMatchObject({ disabled: false, ran: true });
    expect(mutate).toHaveBeenCalledWith({
      connectionId: "conn-1",
      query: cascading.seedQuery,
      params: { param_country: sent },
    });
  });

  // The dashboard holds a cascade back for a list or range parent too, so
  // asking the user to pick the value they already picked would be wrong.
  it("says the cascade needs a single value when the parent is a list", () => {
    useParameterStore
      .getState()
      .setParameter(
        "country",
        ["Italy", "France"],
        "Country",
        "country",
        "multi-select",
      );
    const mutate = renderSeed(cascading);
    expect(clickTestSeed(mutate)).toEqual(
      heldBackBy(
        "A cascade needs a single country value; the dashboard's is a list or range",
      ),
    );
  });

  // A seed reads every dashboard parameter it names (#2682), not only the parent.
  it("sends a non-parent parameter the seed reads, and waits for it when unset", () => {
    const seed = { parentParameterName: "", seedQuery: "RETURN $param_year" };
    const mutate = renderSeed(seed);
    expect(clickTestSeed(mutate)).toEqual(
      heldBackBy("Pick a year value on the dashboard first"),
    );
    cleanup();
    useParameterStore
      .getState()
      .setParameter("year", 2024, "Year", "year", "select");
    const run = renderSeed(seed);
    fireEvent.click(screen.getByText("Test Seed Query"));
    expect(run.mock.calls[0][0].params).toEqual({ param_year: 2024 });
  });

  // The Widget Library has no dashboard, and the store still holds the last
  // dashboard's values: binding one would test against an unrelated dashboard.
  it("never binds a store value in the Widget Library", () => {
    useParameterStore
      .getState()
      .setParameter("country", "Italy", "Country", "country", "select");
    const mutate = renderSeed(cascading, true);
    expect(clickTestSeed(mutate)).toEqual(
      heldBackBy(
        "Test Seed Query needs a country value, which a dashboard sets",
      ),
    );
  });

  it("runs a non-cascading seed query in the Widget Library", () => {
    const mutate = renderSeed(
      { parentParameterName: "", seedQuery: "SELECT 1" },
      true,
    );
    fireEvent.click(screen.getByText("Test Seed Query"));
    expect(mutate).toHaveBeenCalledTimes(1);
  });

  it("sends a non-cascading seed query with no params key", () => {
    useParameterStore
      .getState()
      .setParameter("country", "Italy", "Country", "country", "select");
    const mutate = renderSeed({
      parentParameterName: "",
      seedQuery: "SELECT 1",
    });
    fireEvent.click(screen.getByText("Test Seed Query"));
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0][0]).not.toHaveProperty("params");
  });

  // A searchable selector whose seed consumes $param_search always gets it
  // on the dashboard, "" before anything is typed (#1743); the editor's test
  // sends the same, built by the same helper (#2043).
  describe("param_search (#2043)", () => {
    const searching = "SELECT name FROM city WHERE name ILIKE $param_search";

    it('sends param_search: "" for a searchable seed that consumes it', () => {
      const mutate = renderSeed({ searchable: true, seedQuery: searching });
      fireEvent.click(screen.getByText("Test Seed Query"));
      expect(mutate.mock.calls[0][0].params).toEqual({ param_search: "" });
    });

    it("treats an unset searchable as searchable, as the dashboard does", () => {
      const mutate = renderSeed({ seedQuery: searching });
      fireEvent.click(screen.getByText("Test Seed Query"));
      expect(mutate.mock.calls[0][0].params).toEqual({ param_search: "" });
    });

    it("sends the cascade parent and param_search together", () => {
      useParameterStore
        .getState()
        .setParameter("country", "Italy", "Country", "country", "select");
      const mutate = renderSeed({
        parentParameterName: "country",
        seedQuery: `${searching} AND country = $param_country`,
      });
      fireEvent.click(screen.getByText("Test Seed Query"));
      expect(mutate.mock.calls[0][0].params).toEqual({
        param_country: "Italy",
        param_search: "",
      });
    });

    it("sends no param_search for a selector that is not searchable", () => {
      const mutate = renderSeed({ searchable: false, seedQuery: searching });
      fireEvent.click(screen.getByText("Test Seed Query"));
      expect(mutate.mock.calls[0][0]).not.toHaveProperty("params");
    });
  });
});

describe("ParameterConfigSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStoreState = {
      paramUIType: "select",
      setParamUIType: mockSetParamUIType,
      dateSub: "single",
      setDateSub: mockSetDateSub,
      multiSelect: false,
      setMultiSelect: mockSetMultiSelect,
      paramWidgetName: "",
      setParamWidgetName: mockSetParamWidgetName,
      chartOptions: { seedQuery: "" },
      setChartOptions: mockSetChartOptions,
      connectionId: "conn-1",
    };
  });

  it("renders parameter type selector", () => {
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    // #1676: the label names the dropdown.
    expect(
      screen.getByRole("combobox", { name: "Parameter Type" }),
    ).toBeInTheDocument();
  });

  it("renders parameter name input", () => {
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.getByText("Parameter Name")).toBeInTheDocument();
  });

  it("calls setParamWidgetName on name change", () => {
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    fireEvent.change(screen.getByTestId("param-widget-name"), {
      target: { value: "country" },
    });
    expect(mockSetParamWidgetName).toHaveBeenCalledWith("country");
  });

  it("shows reference hint when param name is set", () => {
    mockStoreState.paramWidgetName = "country";
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.getByTestId("param-reference-hint")).toBeInTheDocument();
    expect(screen.getByText("$param_country")).toBeInTheDocument();
  });

  it("does not show reference hint when param name is empty", () => {
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(
      screen.queryByTestId("param-reference-hint"),
    ).not.toBeInTheDocument();
  });

  // The seed query runs on every connector, so its placeholder names the
  // columns in words, not one language's query (#2066).
  it("the seed query placeholder describes the columns with no query", () => {
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    const placeholder = screen
      .getByTestId("query-editor")
      .getAttribute("placeholder");
    expect(placeholder).toMatch(/value and label/);
    expect(placeholder).not.toMatch(/\b(SELECT|FROM|MATCH|RETURN)\b/);
  });

  it("shows multi-select toggle for select type", () => {
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.getByText("Allow multiple selections")).toBeInTheDocument();
  });

  it("hides multi-select toggle for non-select types", () => {
    mockStoreState.paramUIType = "date";
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(
      screen.queryByText("Allow multiple selections"),
    ).not.toBeInTheDocument();
  });

  it("shows date mode selector for date type", () => {
    mockStoreState.paramUIType = "date";
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.getByText("Date Mode")).toBeInTheDocument();
  });

  describe("Granularity (#2629)", () => {
    beforeEach(() => {
      useParameterStore.getState().clearAll();
    });

    const granularitySelect = () =>
      screen
        .getByText("Granularity")
        .parentElement!.querySelector("select") as HTMLSelectElement;
    const renderDate = (dateSub: string) => {
      mockStoreState.paramUIType = "date";
      mockStoreState.dateSub = dateSub;
      mockStoreState.chartOptions = {
        granularity: "day",
        defaultValue: "2019",
      };
      render(
        <ParameterConfigSection
          seedQueryExecution={baseSeedExecution}
          seedPreviewOptions={null}
        />,
      );
    };

    it.each(["single", "range"])("is offered for a %s date", (sub) => {
      renderDate(sub);
      expect(granularitySelect().value).toBe("day");
    });

    it("is not offered for a relative date", () => {
      renderDate("relative");
      expect(screen.queryByText("Granularity")).not.toBeInTheDocument();
    });

    it.each([
      ["the editor", false, ["period", "period_from", "period_to"]],
      ["the Widget Library", true, []],
    ])(
      "changing it in %s clears the selector's own parameters, only",
      (_where, isLabMode, cleared) => {
        mockStoreState.paramUIType = "date";
        mockStoreState.dateSub = "range";
        mockStoreState.paramWidgetName = "period";
        mockStoreState.chartOptions = { granularity: "day" };
        const all = ["period", "period_from", "period_to", "other"];
        for (const k of all) {
          useParameterStore.getState().setParameter(k, "2019", "w", "f");
        }
        render(
          <ParameterConfigSection
            seedQueryExecution={baseSeedExecution}
            seedPreviewOptions={null}
            isLabMode={isLabMode}
          />,
        );
        fireEvent.change(granularitySelect(), { target: { value: "month" } });
        const left = Object.keys(useParameterStore.getState().parameters);
        expect(left.sort()).toEqual(
          all.filter((k) => !cleared.includes(k)).sort(),
        );
        expect(mockSetChartOptions).toHaveBeenCalled();
      },
    );

    it("labels the Granularity and Date Mode selects", () => {
      renderDate("single");
      expect(screen.getByText("Granularity")).toHaveAttribute(
        "for",
        "param-granularity",
      );
      expect(screen.getByText("Date Mode")).toHaveAttribute(
        "for",
        "param-date-mode",
      );
    });

    it("clears the default and sets the granularity when changed", () => {
      renderDate("single");
      fireEvent.change(granularitySelect(), { target: { value: "month" } });
      const update = mockSetChartOptions.mock.calls[0][0] as (
        prev: Record<string, unknown>,
      ) => Record<string, unknown>;
      expect(update({ granularity: "day", defaultValue: "2019" })).toEqual({
        granularity: "month",
        defaultValue: undefined,
      });
    });
  });

  describe("Empty means no filter (#2628)", () => {
    const renderIt = () =>
      render(
        <ParameterConfigSection
          seedQueryExecution={baseSeedExecution}
          seedPreviewOptions={null}
        />,
      );

    it.each(["select", "date", "number-range", "freetext"])(
      "offers a labelled switch, off by default, on %s",
      (type) => {
        mockStoreState.paramUIType = type;
        renderIt();
        expect(
          screen.getByRole("switch", { name: "Empty means no filter" }),
        ).not.toBeChecked();
      },
    );

    it("names the real parameter in the hint", () => {
      mockStoreState.paramWidgetName = "param_hotel";
      renderIt();
      expect(screen.getByText(/\$param_hotel IS NULL OR/)).toBeInTheDocument();
    });

    it.each([
      ["date", "range", "$param_period_from IS NULL OR"],
      ["number-range", "single", "$param_period_min IS NULL OR"],
      ["date", "single", "$param_period IS NULL OR"],
    ])("names a bound a range binds, on %s %s", (type, sub, text) => {
      mockStoreState.paramUIType = type;
      mockStoreState.dateSub = sub;
      mockStoreState.paramWidgetName = "period";
      renderIt();
      expect(
        screen.getByText(new RegExp(text.replace("$", "\\$"))),
      ).toBeInTheDocument();
    });

    it("saves optional through the chart options, keeping the rest", () => {
      renderIt();
      fireEvent.click(
        screen.getByRole("switch", { name: "Empty means no filter" }),
      );
      const update = mockSetChartOptions.mock.calls[0][0] as (
        prev: Record<string, unknown>,
      ) => Record<string, unknown>;
      expect(update({ granularity: "day" })).toStrictEqual({
        granularity: "day",
        optional: true,
        emptyValue: undefined,
      });
      // Switching it drops an imported empty value (#2683).
      expect(
        update({ optional: true, emptyValue: "" }).emptyValue,
      ).toBeUndefined();
    });

    it.each([
      ["select", { emptyValue: "" }, "= ''"],
      [
        "multi-select",
        { parameterType: "multi-select", emptyValue: [] },
        "= []",
      ],
      ["select", {}, "= null"],
    ])("tells a %s with %j that empty reads %s", (_t, opts, text) => {
      mockStoreState.chartOptions = { optional: true, ...opts };
      renderIt();
      expect(
        screen.getAllByText(text, { exact: false }).length,
      ).toBeGreaterThan(0);
    });

    it("shows a saved optional as on", () => {
      mockStoreState.chartOptions = { optional: true };
      renderIt();
      expect(
        screen.getByRole("switch", { name: "Empty means no filter" }),
      ).toBeChecked();
    });
  });

  it("hides date mode selector for non-date types", () => {
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.queryByText("Date Mode")).not.toBeInTheDocument();
  });

  it("shows seed query section for select type", () => {
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.getByText("Seed Query")).toBeInTheDocument();
    expect(screen.getByText("Test Seed Query")).toBeInTheDocument();
  });

  it("hides seed query section for freetext type", () => {
    mockStoreState.paramUIType = "freetext";
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.queryByText("Seed Query")).not.toBeInTheDocument();
  });

  it("disables test seed query button when no connection", () => {
    mockStoreState.connectionId = "";
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.getByText("Test Seed Query")).toBeDisabled();
  });

  it("disables test seed query button when seed query empty", () => {
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.getByText("Test Seed Query")).toBeDisabled();
  });

  it("shows Running... when seed query is pending", () => {
    render(
      <ParameterConfigSection
        seedQueryExecution={{ ...baseSeedExecution, isPending: true }}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.getByText("Running...")).toBeInTheDocument();
  });

  it("shows error message on seed query error", () => {
    render(
      <ParameterConfigSection
        seedQueryExecution={{
          ...baseSeedExecution,
          isError: true,
          error: new Error("Connection failed"),
        }}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.getByText("Connection failed")).toBeInTheDocument();
  });

  it("shows options count when seed preview has results", () => {
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={[
          { value: "a", label: "A" },
          { value: "b", label: "B" },
          { value: "c", label: "C" },
        ]}
      />,
    );
    expect(screen.getByText(/3 options loaded/)).toBeInTheDocument();
  });

  it("shows singular for 1 option", () => {
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={[{ value: "a", label: "A" }]}
      />,
    );
    expect(screen.getByText(/1 option loaded/)).toBeInTheDocument();
  });

  it("shows date range sub-parameters in reference hint", () => {
    mockStoreState.paramUIType = "date";
    mockStoreState.dateSub = "range";
    mockStoreState.paramWidgetName = "period";
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.getByText("$param_period_from")).toBeInTheDocument();
    expect(screen.getByText("$param_period_to")).toBeInTheDocument();
  });

  // ── number-range editor (regression: #861) ────────────────────────
  it("shows range-bounds inputs for number-range type", () => {
    mockStoreState.paramUIType = "number-range";
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.getByLabelText("Range minimum")).toBeInTheDocument();
    expect(screen.getByLabelText("Range maximum")).toBeInTheDocument();
    expect(screen.getByLabelText("Range step")).toBeInTheDocument();
  });

  it("shows number-range sub-parameters in reference hint", () => {
    mockStoreState.paramUIType = "number-range";
    mockStoreState.paramWidgetName = "year";
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.getByText("$param_year_min")).toBeInTheDocument();
    expect(screen.getByText("$param_year_max")).toBeInTheDocument();
  });

  it("writes rangeMax into chartOptions when user changes max input", () => {
    mockStoreState.paramUIType = "number-range";
    mockStoreState.chartOptions = { rangeMin: 0, rangeMax: 100, rangeStep: 1 };
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    fireEvent.change(screen.getByLabelText("Range maximum"), {
      target: { value: "250" },
    });
    // Either a direct object or a functional updater is acceptable —
    // we only need to confirm chartOptions was updated for the max field.
    expect(mockSetChartOptions).toHaveBeenCalled();
  });

  it.each(["Range minimum", "Range maximum", "Range step"])(
    "ignores a cleared %s instead of committing 0 (#1292)",
    (label) => {
      mockStoreState.paramUIType = "number-range";
      mockStoreState.chartOptions = {
        rangeMin: 0,
        rangeMax: 100,
        rangeStep: 1,
      };
      render(
        <ParameterConfigSection
          seedQueryExecution={baseSeedExecution}
          seedPreviewOptions={null}
        />,
      );
      fireEvent.change(screen.getByLabelText(label), { target: { value: "" } });
      // Number("") is 0 — clearing the field used to write 0, which the
      // controlled input rendered straight back, so it could not be retyped.
      expect(mockSetChartOptions).not.toHaveBeenCalled();

      // The guard must not swallow real edits.
      fireEvent.change(screen.getByLabelText(label), {
        target: { value: "7" },
      });
      expect(mockSetChartOptions).toHaveBeenCalled();
    },
  );

  // ── cascading editor (regression: #861, reshaped by #1360) ─────────
  // Cascading is now a *configuration* of `select`: the parent input sits
  // in the select editor, so a user can turn any select into a cascade
  // without switching widget type.
  it("shows the parent-parameter input for the select type", () => {
    mockStoreState.paramUIType = "select";
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.getByLabelText(/Depends On/)).toBeInTheDocument();
    // …alongside the seed query it has always had.
    expect(screen.getByText("Seed Query")).toBeInTheDocument();
  });

  it("hides the parent-parameter input for non-select types", () => {
    for (const t of ["date", "freetext", "number-range"] as const) {
      mockStoreState.paramUIType = t;
      const { unmount } = render(
        <ParameterConfigSection
          seedQueryExecution={baseSeedExecution}
          seedPreviewOptions={null}
        />,
      );
      expect(screen.queryByTestId("param-cascading-config")).toBeNull();
      unmount();
    }
  });

  it("hides seed query input for number-range type", () => {
    mockStoreState.paramUIType = "number-range";
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
      />,
    );
    expect(screen.queryByText("Seed Query")).not.toBeInTheDocument();
  });
});

// #2513: the seed query is the widget query's editor, in the connection's language.
describe("ParameterConfigSection — Seed Query editor (#2513)", () => {
  function renderSeedEditor(editorLanguage: string) {
    const setChartOptions = vi.fn();
    mockStoreState = {
      paramUIType: "select",
      setParamUIType: vi.fn(),
      paramWidgetName: "c",
      setParamWidgetName: vi.fn(),
      multiSelect: false,
      setMultiSelect: vi.fn(),
      dateSub: "single",
      setDateSub: vi.fn(),
      chartOptions: { seedQuery: "MATCH (n) RETURN n" },
      setChartOptions,
      connectionId: "conn-1",
      database: "",
    };
    render(
      <ParameterConfigSection
        seedQueryExecution={baseSeedExecution}
        seedPreviewOptions={null}
        editorLanguage={editorLanguage}
      />,
    );
    return setChartOptions;
  }

  it.each(["cypher", "sql", ""])("uses the %j query language", (language) => {
    renderSeedEditor(language);
    expect(screen.getByTestId("query-editor")).toHaveAttribute(
      "data-language",
      language,
    );
  });

  it("the seed query shows no Run button: nothing here runs it", () => {
    renderSeedEditor("cypher");
    expect(screen.getByTestId("query-editor")).toHaveAttribute(
      "data-show-run",
      "false",
    );
  });

  it("writes the typed text to chartOptions once, after the debounce", () => {
    vi.useFakeTimers();
    try {
      const setChartOptions = renderSeedEditor("cypher");
      fireEvent.change(screen.getByTestId("query-editor"), {
        target: { value: "MATCH (c:Company) RETURN c" },
      });
      expect(setChartOptions).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(setChartOptions).toHaveBeenCalledTimes(1);
      const update = setChartOptions.mock.calls[0][0] as (
        p: Record<string, unknown>,
      ) => Record<string, unknown>;
      expect(update({}).seedQuery).toBe("MATCH (c:Company) RETURN c");
    } finally {
      vi.useRealTimers();
    }
  });
});
