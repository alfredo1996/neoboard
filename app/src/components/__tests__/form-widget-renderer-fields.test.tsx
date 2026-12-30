/**
 * FormWidgetRenderer — FieldInput branch coverage per parameterType.
 *
 * Covers: text, select (static + seed), multi-select, date, date-range,
 * date-relative, number-range, cascading-select, and the default (unknown
 * parameterType) fall-through. Also covers submit flow success/error,
 * empty-fields fast path, and submit-button states.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  fireEvent,
  within,
} from "@testing-library/react";
import React from "react";
import type { FormFieldDef } from "@/lib/widget/form-field-def";
import type { DashboardWidget } from "@/lib/db/schema";
import { useDashboardStore } from "@/stores/dashboard-store";

/* ---------- mocks (declared before imports) ---------- */

const mockUseSession = vi.fn();
vi.mock("next-auth/react", () => ({
  useSession: (...args: unknown[]) => mockUseSession(...args),
}));

// The dashboard route the form is on (#1824).
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "dash-1" }),
}));

// Capture props passed to each component-library widget so assertions
// can inspect what the renderer handed them.
const paramSelectorProps: Array<Record<string, unknown>> = [];
const paramMultiProps: Array<Record<string, unknown>> = [];
const datePickerProps: Array<Record<string, unknown>> = [];
const dateRangeProps: Array<Record<string, unknown>> = [];
const dateRelativeProps: Array<Record<string, unknown>> = [];
const numberRangeProps: Array<Record<string, unknown>> = [];

vi.mock("@neoboard/components", async () => ({
  ParamLabelScope: (p: { parentLabel?: string; children: React.ReactNode }) => (
    <div data-parent-label={p.parentLabel}>{p.children}</div>
  ),
  Field: (await import("@/__tests__/helpers/field-stub")).FieldStub,
  ParamSelector: (p: Record<string, unknown>) => {
    paramSelectorProps.push(p);
    return (
      <button
        type="button"
        id={p.id as string}
        data-testid={`param-selector-${p.parameterName}`}
        onClick={() => (p.onChange as (v: string) => void)("ok")}
      >
        ParamSelector
      </button>
    );
  },
  ParamMultiSelector: (p: Record<string, unknown>) => {
    paramMultiProps.push(p);
    return (
      <button
        type="button"
        id={p.id as string}
        data-testid={`param-multi-${p.parameterName}`}
        onClick={() => (p.onChange as (v: string[]) => void)(["a", "b"])}
      >
        ParamMultiSelector
      </button>
    );
  },
  DatePickerParameter: (p: Record<string, unknown>) => {
    datePickerProps.push(p);
    return (
      <button
        type="button"
        id={p.id as string}
        data-testid={`date-picker-${p.parameterName}`}
        onClick={() => (p.onChange as (v: string) => void)("2026-01-01")}
      >
        DatePicker
      </button>
    );
  },
  DateRangeParameter: (p: Record<string, unknown>) => {
    dateRangeProps.push(p);
    return (
      <button
        type="button"
        id={p.id as string}
        data-testid={`date-range-${p.parameterName}`}
        onClick={() =>
          (p.onChange as (f: string, t: string) => void)(
            "2026-01-01",
            "2026-01-31",
          )
        }
      >
        DateRange
      </button>
    );
  },
  DateRelativePicker: (p: Record<string, unknown>) => {
    dateRelativeProps.push(p);
    return (
      <button
        type="button"
        id={p.id as string}
        data-testid={`date-relative-${p.parameterName}`}
        onClick={() => (p.onChange as (v: string) => void)("last_7_days")}
      >
        DateRelative
      </button>
    );
  },
  NumberRangeSlider: (p: Record<string, unknown>) => {
    numberRangeProps.push(p);
    return (
      <div id={p.id as string} data-testid={`number-range-${p.parameterName}`}>
        <button
          type="button"
          data-testid={`nrs-change-${p.parameterName}`}
          onClick={() =>
            (p.onChange as (v: [number, number]) => void)([10, 20])
          }
        >
          set
        </button>
      </div>
    );
  },
  Button: ({
    children,
    ...rest
  }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...rest}>{children}</button>
  ),
  Label: ({
    children,
    htmlFor,
    id,
  }: {
    children: React.ReactNode;
    htmlFor?: string;
    id?: string;
  }) => (
    <label id={id} htmlFor={htmlFor}>
      {children}
    </label>
  ),
}));

vi.mock("@/components/debounced-text-input", () => ({
  DebouncedTextInput: ({
    parameterName,
    value,
    onChange,
    placeholder,
    id,
    labelledBy,
    required,
  }: {
    parameterName: string;
    value: string;
    onChange: (v: string) => void;
    placeholder?: string;
    id?: string;
    labelledBy?: string;
    required?: boolean;
  }) => (
    <input
      id={id}
      aria-labelledby={labelledBy}
      aria-required={required || undefined}
      aria-label={parameterName}
      data-testid={`input-${parameterName}`}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

// The dashboard parameters the form seeds from; a test may swap them (#2103).
let externalParams: Record<string, unknown> = {};
vi.mock("@/stores/parameter-store", () => ({
  useParameterValues: () => externalParams,
}));

const mockMutate = vi.fn();
let mutateIsPending = false;
// One object across renders, as the real mutation result is while idle, so a
// callback that forgets a dependency keeps its stale value here too.
const writeQueryResult = {
  mutate: mockMutate,
  get isPending() {
    return mutateIsPending;
  },
};
vi.mock("@/hooks/use-write-query-execution", () => ({
  useWriteQueryExecution: () => writeQueryResult,
}));

// The arguments each FieldInput hands the seed query, in call order.
const seedQueryCalls: unknown[][] = [];
vi.mock("@/hooks/use-seed-query", () => ({
  useSeedQuery: (...args: unknown[]) => {
    seedQueryCalls.push(args);
    return {
      options: [{ value: "ok", label: "OK", rawValue: 42 }],
      loading: false,
      fetching: false,
    };
  },
}));

vi.mock("@tanstack/react-query", async () => {
  const actual = await vi.importActual<typeof import("@tanstack/react-query")>(
    "@tanstack/react-query",
  );
  return {
    ...actual,
    useQueryClient: () => stableQueryClient,
  };
});

const stableQueryClient = { invalidateQueries: vi.fn() };

/* ---------- import under test ---------- */
import { FormWidgetRenderer } from "../form-widget-renderer";

function makeField(overrides: Partial<FormFieldDef>): FormFieldDef {
  return {
    id: overrides.id ?? "f1",
    label: overrides.label ?? "Field",
    parameterName: overrides.parameterName ?? "v",
    parameterType: overrides.parameterType ?? "text",
    ...overrides,
  } as FormFieldDef;
}

function renderForm(
  fields: FormFieldDef[],
  settings: Record<string, unknown> = {},
  saved: { database?: string; widgetId?: string } = {},
) {
  return render(
    <FormWidgetRenderer
      connectionId="conn-1"
      query="CREATE (n) RETURN n"
      settings={{ formFields: fields, ...settings }}
      {...saved}
    />,
  );
}

const ADMIN_SESSION = {
  data: { user: { role: "admin", canWrite: true, tenantId: "t1" } },
};

beforeEach(() => {
  vi.clearAllMocks();
  paramSelectorProps.length = 0;
  paramMultiProps.length = 0;
  datePickerProps.length = 0;
  dateRangeProps.length = 0;
  dateRelativeProps.length = 0;
  numberRangeProps.length = 0;
  seedQueryCalls.length = 0;
  externalParams = {};
  mutateIsPending = false;
  mockUseSession.mockReturnValue(ADMIN_SESSION);
});

describe("FormWidgetRenderer — FieldInput per type", () => {
  it("renders a text input for parameterType='text'", () => {
    renderForm([
      makeField({
        id: "f1",
        parameterName: "name",
        parameterType: "text",
        placeholder: "type name",
      }),
    ]);
    const input = screen.getByTestId("input-name");
    expect(input).toBeDefined();
    expect((input as HTMLInputElement).placeholder).toBe("type name");
  });

  it("marks only an optional field, in words, and never with an asterisk", () => {
    renderForm([
      makeField({
        id: "f1",
        label: "Name",
        parameterName: "name",
        parameterType: "text",
        required: true,
      }),
    ]);
    expect(screen.getByText("Name").textContent).toBe("Name");
    cleanup();
    renderForm([
      makeField({
        id: "f1",
        label: "Name",
        parameterName: "name",
        parameterType: "text",
        required: false,
      }),
    ]);
    expect(screen.getByText("Name").closest("label")).toHaveTextContent(
      "Name (optional)",
    );
  });

  it("falls back to parameterName when label is empty", () => {
    renderForm([
      makeField({
        id: "f1",
        label: "",
        parameterName: "fallback",
        parameterType: "text",
        required: true,
      }),
    ]);
    // Label text = parameterName
    expect(screen.getByText("fallback")).toBeDefined();
  });

  it("renders ParamSelector for parameterType='select' with static options", () => {
    renderForm([
      makeField({
        id: "f1",
        parameterName: "choice",
        parameterType: "select",
        staticOptions: "low, medium, high",
      }),
    ]);
    expect(screen.getByTestId("param-selector-choice")).toBeDefined();
    // Static options parsed + trimmed
    const lastProps = paramSelectorProps[paramSelectorProps.length - 1];
    const opts = lastProps.options as Array<{
      value: string;
      rawValue: string;
    }>;
    expect(opts.map((o) => o.value)).toEqual(["low", "medium", "high"]);
  });

  it("renders ParamSelector for parameterType='select' with seed-driven options", () => {
    renderForm([
      makeField({
        id: "f1",
        parameterName: "choice",
        parameterType: "select",
        seedQuery: "MATCH (n) RETURN n.name AS value",
      }),
    ]);
    const lastProps = paramSelectorProps[paramSelectorProps.length - 1];
    const opts = lastProps.options as Array<{ value: string }>;
    expect(opts[0].value).toBe("ok");
  });

  it("ignores empty/whitespace-only staticOptions for select", () => {
    renderForm([
      makeField({
        id: "f1",
        parameterName: "choice",
        parameterType: "select",
        staticOptions: "   ",
        seedQuery: "MATCH (n) RETURN n.name AS value",
      }),
    ]);
    // With whitespace-only staticOptions, renderer uses seed options instead
    const lastProps = paramSelectorProps[paramSelectorProps.length - 1];
    const opts = lastProps.options as Array<{ value: string }>;
    expect(opts[0].value).toBe("ok");
  });

  it("renders ParamMultiSelector for parameterType='multi-select'", () => {
    renderForm([
      makeField({
        id: "f1",
        parameterName: "tags",
        parameterType: "multi-select",
        seedQuery: "MATCH (n) RETURN n.tag AS value",
      }),
    ]);
    expect(screen.getByTestId("param-multi-tags")).toBeDefined();
  });

  // #2396: a click action stores a scalar; 0 and false are values, not unset.
  it.each([
    [0, ["0"]],
    [false, ["false"]],
  ])("a stored scalar %j seeds a multi-select as %j", (value, expected) => {
    externalParams = { pick: value };
    renderForm([
      makeField({
        id: "f1",
        parameterName: "pick",
        parameterType: "multi-select",
      }),
    ]);
    const last = paramMultiProps[paramMultiProps.length - 1];
    expect(last.values).toEqual(expected);
  });

  it("renders DatePickerParameter for parameterType='date'", () => {
    renderForm([
      makeField({
        id: "f1",
        parameterName: "d",
        parameterType: "date",
      }),
    ]);
    expect(screen.getByTestId("date-picker-d")).toBeDefined();
  });

  it("renders DateRangeParameter for parameterType='date-range'", () => {
    renderForm([
      makeField({
        id: "f1",
        parameterName: "range",
        parameterType: "date-range",
      }),
    ]);
    expect(screen.getByTestId("date-range-range")).toBeDefined();
    const lastProps = dateRangeProps[dateRangeProps.length - 1];
    expect(lastProps.from).toBe("");
    expect(lastProps.to).toBe("");
  });

  // #2103: a range is an object, so every one used to read "[object Object]".
  it("an untouched date-range field follows each external range; an edited one keeps the user's", () => {
    const settings = {
      formFields: [
        makeField({ parameterName: "period", parameterType: "date-range" }),
      ],
    };
    const form = () => (
      <FormWidgetRenderer connectionId="c" query="q" settings={settings} />
    );
    const shown = () => {
      const p = dateRangeProps[dateRangeProps.length - 1];
      return [p.from, p.to];
    };
    externalParams = { period: { from: "2026-01-01", to: "2026-01-31" } };
    const { rerender } = render(form());
    externalParams = { period: { from: "2026-02-01", to: "2026-02-28" } };
    rerender(form());
    expect(shown()).toEqual(["2026-02-01", "2026-02-28"]);

    fireEvent.click(screen.getByTestId("date-range-period")); // picks Jan 1-31
    externalParams = { period: { from: "2026-03-01", to: "2026-03-31" } };
    rerender(form());
    expect(shown()).toEqual(["2026-01-01", "2026-01-31"]);
  });

  // Unset, "" and null are different dashboard values: the last two are values.
  it.each([
    ["an empty string", ""],
    ["null", null],
  ])("an untouched field follows a cleared parameter set to %s", (_, set) => {
    const settings = {
      formFields: [makeField({ parameterName: "name", parameterType: "text" })],
    };
    const form = () => (
      <FormWidgetRenderer connectionId="c" query="q" settings={settings} />
    );
    const input = () => screen.getByTestId<HTMLInputElement>("input-name");
    externalParams = { name: "Ada" };
    const { rerender } = render(form());
    externalParams = {};
    rerender(form());
    expect(input().value).toBe("Ada");
    externalParams = { name: set };
    rerender(form());
    expect(input().value).toBe("");
  });

  it("renders DateRelativePicker for parameterType='date-relative'", () => {
    renderForm([
      makeField({
        id: "f1",
        parameterName: "rel",
        parameterType: "date-relative",
      }),
    ]);
    expect(screen.getByTestId("date-relative-rel")).toBeDefined();
  });

  it("renders NumberRangeSlider with rangeMin/rangeMax/rangeStep defaults", () => {
    renderForm([
      makeField({
        id: "f1",
        parameterName: "amount",
        parameterType: "number-range",
      }),
    ]);
    const lastProps = numberRangeProps[numberRangeProps.length - 1];
    expect(lastProps.min).toBe(0);
    expect(lastProps.max).toBe(100);
    expect(lastProps.step).toBe(1);
  });

  it("honours custom rangeMin/rangeMax/rangeStep for number-range", () => {
    renderForm([
      makeField({
        id: "f1",
        parameterName: "score",
        parameterType: "number-range",
        rangeMin: 5,
        rangeMax: 500,
        rangeStep: 10,
      }),
    ]);
    const lastProps = numberRangeProps[numberRangeProps.length - 1];
    expect(lastProps.min).toBe(5);
    expect(lastProps.max).toBe(500);
    expect(lastProps.step).toBe(10);
  });

  // #1360: cascading form fields render the same ParamSelector as plain
  // selects, so they inherit its search input instead of being the one
  // control you cannot type into.
  it("renders a cascading field through ParamSelector, gated on its parent", () => {
    renderForm([
      makeField({
        id: "p",
        parameterName: "country",
        parameterType: "select",
        staticOptions: "US,UK",
      }),
      makeField({
        id: "c",
        parameterName: "city",
        parameterType: "cascading-select",
        parentParameterName: "country",
        seedQuery: "MATCH (n) RETURN n.city AS value",
        searchable: true,
      }),
    ]);
    expect(screen.getByTestId("param-selector-city")).toBeDefined();

    const cityProps = paramSelectorProps.filter(
      (p) => p.parameterName === "city",
    );
    const last = cityProps[cityProps.length - 1];
    expect(last.parentParameterName).toBe("country");
    // No parent value chosen yet — the gate is closed.
    expect(last.parentValue).toBe("");
    expect(last.searchable).toBe(true);
    expect(typeof last.onSearch).toBe("function");
  });

  // #1411: a seed that consumes $param_search is already filtered by the
  // server, so the combobox must render its rows as given.
  it("marks a searchable seed select that uses $param_search as server-filtered", () => {
    renderForm([
      makeField({
        id: "s",
        parameterName: "person",
        parameterType: "select",
        seedQuery:
          "MATCH (p) WHERE p.email STARTS WITH $param_search RETURN p.id AS value",
        searchable: true,
      }),
    ]);
    const last = paramSelectorProps[paramSelectorProps.length - 1];
    expect(last.serverFiltered).toBe(true);
  });

  // #2675: "No options found." must not show in the 300 ms before the request.
  it("reports fetching to a searchable seed select from the keystroke", () => {
    vi.useFakeTimers();
    try {
      renderForm([
        makeField({
          id: "s",
          parameterName: "person",
          parameterType: "select",
          seedQuery:
            "MATCH (p) WHERE p.name CONTAINS $param_search RETURN p.name AS value",
          searchable: true,
        }),
      ]);
      const last = () => paramSelectorProps[paramSelectorProps.length - 1];
      expect(last().fetching).toBe(false);

      act(() => (last().onSearch as (t: string) => void)("Kea"));
      expect(last().fetching).toBe(true);

      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(last().fetching).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  // #1743: a missing $param_search fails the seed query outright, so an empty
  // search box has to send the empty term.
  it("sends an empty $param_search to a searchable seed that consumes it", () => {
    renderForm([
      makeField({
        id: "s",
        parameterName: "person",
        parameterType: "select",
        seedQuery:
          "MATCH (p) WHERE p.name CONTAINS $param_search RETURN p.name AS value",
        searchable: true,
      }),
    ]);
    expect(seedQueryCalls.at(-1)?.[3]).toEqual({ param_search: "" });
  });

  it("keeps client filtering for static options even with a $param_search seed", () => {
    renderForm([
      makeField({
        id: "s",
        parameterName: "country",
        parameterType: "select",
        staticOptions: "US,UK",
        seedQuery: "RETURN $param_search AS value",
        searchable: true,
      }),
    ]);
    const last = paramSelectorProps[paramSelectorProps.length - 1];
    expect(last.serverFiltered).toBe(false);
  });

  it.each([
    ["RETURN $param_search AS value", true],
    ["MATCH (n) RETURN n.tag AS value", false],
  ])(
    "forwards serverFiltered to a searchable multi-select (%s)",
    (seedQuery, expected) => {
      renderForm([
        makeField({
          id: "m",
          parameterName: "tags",
          parameterType: "multi-select",
          seedQuery,
          searchable: true,
        }),
      ]);
      const last = paramMultiProps[paramMultiProps.length - 1];
      expect(last.serverFiltered).toBe(expected);
    },
  );

  it("passes a plain select's parentParameterName through as undefined", () => {
    renderForm([
      makeField({
        id: "p",
        parameterName: "country",
        parameterType: "select",
        staticOptions: "US,UK",
      }),
    ]);
    const last = paramSelectorProps[paramSelectorProps.length - 1];
    expect(last.parentParameterName).toBeUndefined();
    expect(last.parentValue).toBeUndefined();
  });

  it("returns null for unknown parameterType (default branch)", () => {
    renderForm([
      // Force an unknown parameterType to exercise the default case.
      makeField({
        id: "f1",
        parameterName: "weird",
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        parameterType: "totally-unknown" as any,
      }),
    ]);
    // The label renders, but no known test-id widget is produced.
    expect(screen.getByText("Field").closest("label")).toHaveTextContent(
      "Field (optional)",
    );
    expect(screen.queryByTestId("input-weird")).toBeNull();
    expect(screen.queryByTestId("param-selector-weird")).toBeNull();
  });
});

describe("FormWidgetRenderer — runs where the form is saved (#1824)", () => {
  it("asks for a field's options on the form's saved database", () => {
    renderForm(
      [
        makeField({
          id: "f1",
          parameterName: "region",
          parameterType: "select",
          seedQuery: "SELECT current_database()",
        }),
      ],
      {},
      { database: "neoboard", widgetId: "w-form" },
    );
    expect(seedQueryCalls.length).toBeGreaterThan(0);
    for (const args of seedQueryCalls) {
      expect(args[1]).toBe("SELECT current_database()");
      expect(args[5]).toBe("neoboard");
    }
  });

  it("asks for a saved field's options by reference to its dashboard, widget and field (#2477)", () => {
    const field = makeField({
      id: "f1",
      parameterName: "region",
      parameterType: "select",
      seedQuery: "SELECT current_database()",
    });
    useDashboardStore.getState().setLayout({
      version: 2,
      pages: [
        {
          id: "p1",
          title: "P",
          widgets: [
            {
              id: "w-form",
              chartType: "form",
              connectionId: "conn-1",
              database: "neoboard",
              query: "CREATE (n) RETURN n",
              params: {},
              settings: { formFields: [field] },
            },
          ],
          gridLayout: [],
        },
      ],
    } as never);
    renderForm([field], {}, { database: "neoboard", widgetId: "w-form" });
    expect(
      (seedQueryCalls.at(-1)?.[6] as { savedRef?: unknown } | undefined)
        ?.savedRef,
    ).toEqual({
      dashboardId: "dash-1",
      widgetId: "w-form",
      seed: { fieldId: "f1" },
    });
    useDashboardStore.getState().reset();
  });

  it("submits the ids of the stored form and its dashboard, and never a database", () => {
    renderForm(
      [makeField({ id: "f1", parameterName: "v", parameterType: "text" })],
      {},
      { database: "neoboard", widgetId: "w-form" },
    );
    fireEvent.change(screen.getByTestId("input-v"), {
      target: { value: "hello" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    expect(mockMutate).toHaveBeenCalledTimes(1);
    const [payload] = mockMutate.mock.calls[0];
    expect(payload).toEqual({
      connectionId: "conn-1",
      query: "CREATE (n) RETURN n",
      params: { param_v: "hello" },
      widgetId: "w-form",
      dashboardId: "dash-1",
    });
    expect(payload).not.toHaveProperty("database");
  });

  it("submits the id it was given last", () => {
    const settings = {
      formFields: [
        makeField({ id: "f1", parameterName: "v", parameterType: "text" }),
      ],
    };
    const form = (widgetId: string) => (
      <FormWidgetRenderer
        connectionId="conn-1"
        query="CREATE (n) RETURN n"
        settings={settings}
        widgetId={widgetId}
      />
    );
    const { rerender } = render(form("w-form"));
    fireEvent.change(screen.getByTestId("input-v"), {
      target: { value: "hello" },
    });
    rerender(form("w-other"));
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    expect(mockMutate).toHaveBeenCalledTimes(1);
    expect(mockMutate.mock.calls[0][0].widgetId).toBe("w-other");
  });
});

// #1824: the write runs where the saved dashboard stores the form. In edit
// mode the card shows the working copy, so a form the dashboard has not saved,
// or saved on another connection or database, waits for Save. So does a form
// saved with another query: the route runs only the saved query, and refuses a
// submit that sends other text (#1831).
describe("FormWidgetRenderer — a submit waits for the form to be saved (#1824)", () => {
  const SAVE_NOTE = "Save the dashboard to submit this form.";
  const savedForm: DashboardWidget = {
    id: "w-form",
    chartType: "form",
    connectionId: "conn-1",
    database: "neoboard",
    query: "CREATE (n) RETURN n",
    settings: {},
  };

  function loadDashboard(widget: DashboardWidget = savedForm) {
    useDashboardStore.getState().setLayout({
      version: 2,
      pages: [{ id: "p1", title: "Page 1", widgets: [widget], gridLayout: [] }],
    });
  }

  /** Render the form with a typed value and send its submit event. */
  function submit(saved: { database?: string; widgetId?: string }) {
    renderForm(
      [makeField({ id: "f1", parameterName: "v", parameterType: "text" })],
      {},
      saved,
    );
    fireEvent.change(screen.getByTestId("input-v"), {
      target: { value: "hello" },
    });
    fireEvent.submit(
      screen.getByRole("button", { name: "Submit" }).closest("form")!,
    );
  }

  /** Submit is disabled, the note says why, and nothing was sent. */
  function waitingForSave() {
    return (
      screen.getByRole("button", { name: "Submit" }).hasAttribute("disabled") &&
      screen.queryByText(SAVE_NOTE) !== null &&
      mockMutate.mock.calls.length === 0
    );
  }

  afterEach(() => {
    useDashboardStore.getState().reset();
  });

  it("waits for a form the dashboard has not saved yet", () => {
    loadDashboard();
    useDashboardStore
      .getState()
      .addWidget(
        { ...savedForm, id: "w-new" },
        { i: "w-new", x: 0, y: 0, w: 4, h: 4 },
      );
    submit({ database: "neoboard", widgetId: "w-new" });
    expect(waitingForSave()).toBe(true);
  });

  it("waits while the form's database differs from its saved copy", () => {
    loadDashboard();
    useDashboardStore.getState().updateWidget("w-form", { database: "movies" });
    submit({ database: "movies", widgetId: "w-form" });
    expect(waitingForSave()).toBe(true);
  });

  it("waits while the form's connection differs from its saved copy", () => {
    loadDashboard({ ...savedForm, connectionId: "conn-2" });
    useDashboardStore
      .getState()
      .updateWidget("w-form", { connectionId: "conn-1" });
    submit({ database: "neoboard", widgetId: "w-form" });
    expect(waitingForSave()).toBe(true);
  });

  it("waits while the form's query differs from its saved copy (#1831)", () => {
    loadDashboard({ ...savedForm, query: "CREATE (old) RETURN old" });
    useDashboardStore
      .getState()
      .updateWidget("w-form", { query: "CREATE (n) RETURN n" });
    submit({ database: "neoboard", widgetId: "w-form" });
    expect(waitingForSave()).toBe(true);
  });

  it("submits a saved form while other edits to the dashboard are unsaved", () => {
    loadDashboard();
    useDashboardStore
      .getState()
      .addWidget(
        { ...savedForm, id: "w-other" },
        { i: "w-other", x: 0, y: 0, w: 4, h: 4 },
      );
    submit({ database: "neoboard", widgetId: "w-form" });
    expect(screen.queryByText(SAVE_NOTE)).not.toBeInTheDocument();
    expect(mockMutate).toHaveBeenCalledTimes(1);
  });
});

describe("FormWidgetRenderer — empty state + submit flow", () => {
  it("renders empty-state when no fields are configured", () => {
    renderForm([]);
    expect(screen.getByText(/No fields configured/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
  });

  it("submits via writeQuery.mutate with buildFormParams output", () => {
    renderForm([
      makeField({
        id: "f1",
        parameterName: "v",
        parameterType: "text",
      }),
    ]);
    fireEvent.change(screen.getByTestId("input-v"), {
      target: { value: "hello" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(mockMutate).toHaveBeenCalledTimes(1);
    const [payload] = mockMutate.mock.calls[0];
    expect(payload.connectionId).toBe("conn-1");
    expect(payload.params).toEqual({ param_v: "hello" });
  });

  it("blocks submit when a required field has an invalid value", () => {
    renderForm([
      makeField({
        id: "f1",
        parameterName: "v",
        parameterType: "text",
        required: true,
      }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    // Validation should trip; mutate not called
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it("shows a success message and resets on mutate success (default resetOnSuccess)", () => {
    mockMutate.mockImplementation(
      (
        _p: unknown,
        opts: { onSuccess?: () => void; onError?: (e: Error) => void },
      ) => {
        opts.onSuccess?.();
      },
    );
    renderForm([
      makeField({
        id: "f1",
        parameterName: "v",
        parameterType: "text",
      }),
    ]);
    fireEvent.change(screen.getByTestId("input-v"), {
      target: { value: "ok" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(
      screen.getByText(/Form submitted successfully/i),
    ).toBeInTheDocument();
  });

  it("uses chartOptions.successMessage when provided", () => {
    mockMutate.mockImplementation(
      (_p: unknown, opts: { onSuccess?: () => void }) => {
        opts.onSuccess?.();
      },
    );
    renderForm(
      [makeField({ id: "f1", parameterName: "v", parameterType: "text" })],
      { chartOptions: { successMessage: "Booked!" } },
    );
    fireEvent.change(screen.getByTestId("input-v"), {
      target: { value: "ok" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(screen.getByText("Booked!")).toBeInTheDocument();
  });

  it("shows the mutation error message on mutate failure", () => {
    mockMutate.mockImplementation(
      (_p: unknown, opts: { onError?: (e: Error) => void }) => {
        opts.onError?.(new Error("write failed"));
      },
    );
    renderForm([
      makeField({ id: "f1", parameterName: "v", parameterType: "text" }),
    ]);
    fireEvent.change(screen.getByTestId("input-v"), {
      target: { value: "x" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(screen.getByText("write failed")).toBeInTheDocument();
  });

  it("uses custom submitButtonText from chartOptions", () => {
    renderForm(
      [makeField({ id: "f1", parameterName: "v", parameterType: "text" })],
      { chartOptions: { submitButtonText: "Save record" } },
    );
    expect(screen.getByRole("button", { name: "Save record" })).toBeDefined();
  });

  it("shows 'Submitting…' while mutation is pending", () => {
    mutateIsPending = true;
    renderForm([
      makeField({ id: "f1", parameterName: "v", parameterType: "text" }),
    ]);
    const btn = screen.getByRole("button", {
      name: /Submitting/,
    }) as HTMLButtonElement;
    expect(btn).toBeDefined();
    expect(btn.disabled).toBe(true);
  });
});

/*
 * #1410 — the form owns each field's one label. jsdom cannot compute
 * accessible names, so these pin the wiring that produces them: one <label>
 * per field, its htmlFor on the widget's control id, and the widget told to
 * name that control from the label instead of rendering the parameter name.
 * Playwright checks the resulting names (form-widget.spec.ts).
 */
describe("FormWidgetRenderer — one label per field (#1410)", () => {
  const typed: Array<[FormFieldDef["parameterType"], () => unknown[]]> = [
    ["select", () => paramSelectorProps],
    ["multi-select", () => paramMultiProps],
    ["date", () => datePickerProps],
    ["date-range", () => dateRangeProps],
    ["date-relative", () => dateRelativeProps],
    ["number-range", () => numberRangeProps],
  ];

  it.each(typed)(
    "a %s field has one label, pointing at the control the widget names from it",
    (parameterType, captured) => {
      const { container } = renderForm([
        makeField({
          id: "f1",
          label: "Category",
          parameterName: "rf1_category",
          parameterType,
          required: true,
          staticOptions: "a,b",
        }),
      ]);
      const labels = container.querySelectorAll("label");
      expect(labels).toHaveLength(1);
      const label = labels[0];
      expect(label.textContent).toBe("Category");
      const props = captured().at(-1) as { id: string; labelledBy: string };
      expect(props.labelledBy).toBe(label.querySelector("span")!.id);
      expect(props.id).toBeTruthy();
      // The widget puts `id` on a labelable control (the component tests
      // check `label.control` on the real widgets). Date-relative's id sits on
      // a group of buttons, which no label can point at, so there the
      // aria-labelledby above is what names it.
      expect(label.getAttribute("for")).toBe(
        parameterType === "date-relative" ? null : props.id,
      );
    },
  );

  it("a text field's label is the label of its input", () => {
    const { container } = renderForm([
      makeField({ label: "Comment", parameterName: "rf1_comment" }),
    ]);
    const label = container.querySelector("label")!;
    const input = screen.getByTestId("input-rf1_comment");
    expect(label.control).toBe(input);
    // An optional field is named by its label and the "(optional)" marker.
    const [labelSpan, optionalSpan] = label.querySelectorAll("span");
    expect(input.getAttribute("aria-labelledby")).toBe(
      `${labelSpan.id} ${optionalSpan.id}`,
    );
  });

  it("gives every field its own ids, even two forms with the same field", () => {
    const field = makeField({ label: "Name", parameterName: "name" });
    const { container } = render(
      <>
        <FormWidgetRenderer
          connectionId="c"
          query="q"
          settings={{ formFields: [field] }}
        />
        <FormWidgetRenderer
          connectionId="c"
          query="q"
          settings={{ formFields: [field, { ...field, id: "f2" }] }}
        />
      </>,
    );
    const ids = [...container.querySelectorAll("label")].flatMap((l) => [
      l.querySelector("span")!.id,
      l.htmlFor,
    ]);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
    // No id is built from the field's own strings — they are author data.
    expect(ids.some((id) => id.includes("name"))).toBe(false);
  });

  it.each([
    ["text", () => screen.getByTestId("input-v").getAttribute("aria-required")],
    ["select", () => String(paramSelectorProps.at(-1)?.required)],
    ["cascading-select", () => String(paramSelectorProps.at(-1)?.required)],
    ["multi-select", () => String(paramMultiProps.at(-1)?.required)],
  ] as const)(
    "tells a required %s field's control it is required",
    (parameterType, read) => {
      renderForm([makeField({ parameterType, required: true })]);
      expect(read()).toBe("true");
    },
  );
});

/*
 * #1409 — the database, not the form, knows a column is NOT NULL. When the
 * write route names the blank column, the error belongs on that field.
 */
describe("FormWidgetRenderer — server field errors (#1409)", () => {
  const seeded = [
    makeField({
      id: "rf1-c",
      label: "Category",
      parameterName: "rf1_category",
    }),
    makeField({ id: "rf1-co", label: "Comment", parameterName: "rf1_comment" }),
  ];

  function failWith(details?: Record<string, unknown>) {
    mockMutate.mockImplementation(
      (_p: unknown, opts: { onError?: (e: Error) => void }) => {
        opts.onError?.(
          Object.assign(new Error('The field "category" is required.'), {
            details,
          }),
        );
      },
    );
  }

  const fieldOf = (container: HTMLElement, label: string) =>
    [...container.querySelectorAll("label")].find(
      (l) => l.textContent?.startsWith(label) ?? false,
    )!.parentElement!;

  it("links the error to its control and flags the control invalid (#2217)", () => {
    failWith({ column: "category" });
    renderForm([
      makeField({
        id: "rf1-c",
        label: "Category",
        parameterName: "rf1_category",
        parameterType: "select",
        staticOptions: "a,b",
      }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    const error = screen.getByText("Enter a value.");
    const props = paramSelectorProps.at(-1) as {
      describedBy: string;
      invalid: boolean;
    };
    expect(error.id).toBe(props.describedBy);
    expect(props.invalid).toBe(true);
  });

  it("puts a NOT NULL column error on the field that feeds the column", () => {
    failWith({ column: "category" });
    const { container } = renderForm(seeded);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    expect(
      within(fieldOf(container, "Category")).getByText("Enter a value."),
    ).toBeInTheDocument();
    expect(
      within(fieldOf(container, "Comment")).queryByText("Enter a value."),
    ).toBeNull();
    // On the field instead of at the bottom of the form, not as well as.
    expect(screen.queryByText('The field "category" is required.')).toBeNull();
  });

  it("keeps the field error when the still-blank field loses focus", () => {
    failWith({ column: "category" });
    const { container } = renderForm(seeded);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    fireEvent.blur(screen.getByTestId("input-rf1_category"));
    expect(
      within(fieldOf(container, "Category")).getByText("Enter a value."),
    ).toBeInTheDocument();
  });

  it("keeps the form-level message when the column matches a filled field", () => {
    // Label "Name" matches column "name", but that field has a value — the
    // blank one is fed by a parameter named unlike the column.
    failWith({ column: "name" });
    const { container } = renderForm([
      makeField({ id: "a", label: "Name", parameterName: "nickname" }),
      makeField({ id: "b", label: "Full name", parameterName: "full_name" }),
    ]);
    fireEvent.change(screen.getByTestId("input-nickname"), {
      target: { value: "Al" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(
      screen.getByText('The field "category" is required.'),
    ).toBeInTheDocument();
    expect(within(container).queryByText("Enter a value.")).toBeNull();
    expect(
      (screen.getByRole("button", { name: "Submit" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("clears the field error once the user fills the field", () => {
    failWith({ column: "category" });
    renderForm(seeded);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    fireEvent.change(screen.getByTestId("input-rf1_category"), {
      target: { value: "shipping" },
    });
    expect(screen.queryByText("Enter a value.")).toBeNull();
  });

  it.each([
    ["no field matches the column", { column: "submitted_at" }],
    ["the error names no column", undefined],
  ])("falls back to the form-level message when %s", (_case, details) => {
    failWith(details);
    renderForm(seeded);
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(
      screen.getByText('The field "category" is required.'),
    ).toBeInTheDocument();
    expect(screen.queryByText("Enter a value.")).toBeNull();
  });
});

describe("FormWidgetRenderer — after a successful submit (#2779)", () => {
  const succeed = () =>
    mockMutate.mockImplementation((_input, callbacks) => callbacks.onSuccess());
  const submit = () =>
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

  it("sends the slider's range again on a second submit nobody touched it for", () => {
    succeed();
    renderForm([
      makeField({
        parameterName: "rating",
        parameterType: "number-range",
        rangeMin: 1,
        rangeMax: 5,
        required: true,
      }),
    ]);

    fireEvent.click(screen.getByTestId("nrs-change-rating"));
    submit();
    submit();

    expect(mockMutate.mock.calls.map(([input]) => input.params)).toEqual([
      { param_rating_min: 10, param_rating_max: 20 },
      { param_rating_min: 1, param_rating_max: 5 },
    ]);
  });

  const sliderForm = (rangeMin: number, rangeMax: number) => (
    <FormWidgetRenderer
      connectionId="c1"
      query="CREATE (n)"
      settings={{
        formFields: [
          makeField({
            parameterName: "rating",
            parameterType: "number-range",
            rangeMin,
            rangeMax,
          }),
        ],
      }}
    />
  );

  it.each([
    ["nobody touched sends the new, narrower range", false, 0, 5, [0, 5]],
    ["nobody touched sends the new, wider range", false, 0, 200, [0, 200]],
    ["somebody moved keeps their value", true, 0, 50, [10, 20]],
    ["somebody moved keeps their value, clamped", true, 15, 100, [15, 20]],
  ])(
    "a slider %s after its bounds change (#2858)",
    (_what, move, min, max, range) => {
      const { rerender } = render(sliderForm(0, 100));
      if (move) fireEvent.click(screen.getByTestId("nrs-change-rating"));
      rerender(sliderForm(min, max));
      submit();

      expect(mockMutate.mock.calls[0][0].params).toEqual({
        param_rating_min: range[0],
        param_rating_max: range[1],
      });
    },
  );

  it("resets a slider to the bounds it has when the write finishes (#2858)", () => {
    const { rerender } = render(sliderForm(0, 100));
    submit();
    rerender(sliderForm(0, 5));
    act(() => mockMutate.mock.calls[0][1].onSuccess());
    submit();

    expect(mockMutate.mock.calls[1][0].params).toEqual({
      param_rating_min: 0,
      param_rating_max: 5,
    });
  });

  it("goes back to the dashboard parameter a field started from", () => {
    succeed();
    externalParams = { name: "seeded" };
    renderForm([makeField({ parameterName: "name" })]);

    fireEvent.change(screen.getByTestId("input-name"), {
      target: { value: "typed" },
    });
    submit();

    expect(screen.getByTestId("input-name")).toHaveValue("seeded");
  });

  it("resets to the dashboard parameter as it is when the write finishes", () => {
    externalParams = { name: "old" };
    const form = () => (
      <FormWidgetRenderer
        connectionId="c1"
        query="CREATE (n)"
        settings={{ formFields: [makeField({ parameterName: "name" })] }}
      />
    );
    const { rerender } = render(form());

    submit();
    externalParams = { name: "new" };
    rerender(form());
    act(() => mockMutate.mock.calls[0][1].onSuccess());

    expect(screen.getByTestId("input-name")).toHaveValue("new");
  });

  it("keeps the success message when the reset empties a cascading parent", () => {
    succeed();
    renderForm([
      makeField({
        id: "p",
        parameterName: "country",
        parameterType: "select",
        staticOptions: "IT",
      }),
      makeField({
        id: "c",
        parameterName: "town",
        parameterType: "cascading-select",
        parentParameterName: "country",
        seedQuery: "SELECT 1",
      }),
    ]);

    fireEvent.click(screen.getByTestId("param-selector-country"));
    fireEvent.click(screen.getByTestId("param-selector-town"));
    submit();

    expect(screen.getByText("Form submitted successfully")).toBeInTheDocument();
    expect(paramSelectorProps.at(-1)).toMatchObject({ value: "" });
  });

  it("gives a cascading field its parent's label, not the parameter name", () => {
    renderForm([
      makeField({
        id: "p",
        label: "Country",
        parameterName: "cs_country",
        parameterType: "select",
        staticOptions: "IT",
      }),
      makeField({
        id: "c",
        parameterName: "town",
        parameterType: "cascading-select",
        parentParameterName: "cs_country",
        seedQuery: "SELECT 1",
      }),
    ]);

    expect(
      screen.getByTestId("param-selector-town").closest("[data-parent-label]"),
    ).toHaveAttribute("data-parent-label", "Country");
  });
});

describe("FormWidgetRenderer — a cascading field and its parent (#2779)", () => {
  const child = (parameterName: string, parentParameterName: string) =>
    makeField({
      id: parameterName,
      parameterName,
      parameterType: "cascading-select",
      parentParameterName,
      seedQuery: "SELECT 1",
    });
  const fields = [
    makeField({
      id: "country",
      parameterName: "country",
      parameterType: "select",
      staticOptions: "IT,FR",
    }),
    child("town", "country"),
    child("street", "town"),
    makeField({ id: "note", parameterName: "note" }),
  ];
  const propsOf = (name: string) =>
    paramSelectorProps.filter((p) => p.parameterName === name).at(-1)!;
  const shown = () =>
    ["country", "town", "street"].map((name) => propsOf(name).value);
  const pick = (name: string, value: string) =>
    act(() => (propsOf(name).onChange as (v: string) => void)(value));
  const defaults = {
    country: "IT",
    town: "IT-town",
    street: "IT-street",
  };
  const form = (formFields: FormFieldDef[] = fields) => (
    <FormWidgetRenderer
      connectionId="c1"
      query="CREATE (n)"
      settings={{ formFields }}
    />
  );
  const submitted = () => {
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    return mockMutate.mock.calls.at(-1)![0].params;
  };

  it("keeps the children the dashboard defaults seed on load", () => {
    externalParams = defaults;
    render(form());

    expect(shown()).toEqual(["IT", "IT-town", "IT-street"]);
  });

  it("restores the children's defaults on the reset after a submit", () => {
    mockMutate.mockImplementation((_input, callbacks) => callbacks.onSuccess());
    externalParams = defaults;
    render(form());

    pick("country", "FR");
    pick("town", "FR-town");
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    expect(shown()).toEqual(["IT", "IT-town", "IT-street"]);
  });

  it("clears the children when the user changes the parent", () => {
    externalParams = defaults;
    render(form());

    pick("country", "FR");

    expect(shown()).toEqual(["FR", "", ""]);
  });

  it.each([
    [
      "clears",
      "only the parent",
      { ...defaults, country: "FR" },
      ["FR", "", ""],
    ],
    [
      "keeps",
      "the children with the parent",
      { country: "FR", town: "FR-town", street: "FR-street" },
      ["FR", "FR-town", "FR-street"],
    ],
  ])(
    "%s the children when the dashboard changes %s",
    (_verb, _what, next, expected) => {
      externalParams = defaults;
      const { rerender } = render(form());

      externalParams = next;
      rerender(form());

      expect(shown()).toEqual(expected);
    },
  );

  // Only a parameter whose own value changed is followed.
  type Move = (next: Record<string, unknown>) => void;
  it.each([
    [
      "the user changed the parent",
      () => pick("country", "FR"),
      ["FR", "", ""],
    ],
    [
      "the dashboard changed only the parent",
      (move: Move) => move({ ...defaults, country: "FR" }),
      ["FR", "", ""],
    ],
    [
      "the user emptied a seeded select",
      () => pick("country", ""),
      ["", "", ""],
    ],
  ])(
    "another parameter moving does not restore a value after %s",
    (_what, change: (move: Move) => void, expected) => {
      externalParams = defaults;
      const { rerender } = render(form());
      const move: Move = (next) => {
        externalParams = next;
        rerender(form());
      };

      change(move);
      move({ ...externalParams, note: "hello" });

      expect(shown()).toEqual(expected);
      expect(screen.getByTestId("input-note")).toHaveValue("hello");
    },
  );

  it("takes the dashboard's new pair over a child the user had picked", () => {
    externalParams = defaults;
    const { rerender } = render(form());
    pick("town", "IT-other");

    externalParams = { country: "FR", town: "FR-town", street: "FR-street" };
    rerender(form());

    expect(shown()).toEqual(["FR", "FR-town", "FR-street"]);
    expect(submitted()).toMatchObject({ param_town: "FR-town" });
  });

  it("takes the dashboard's new values over a child the user had emptied", () => {
    externalParams = defaults;
    const { rerender } = render(form());
    pick("town", "");

    externalParams = { country: "FR", town: "FR-town", street: "FR-street" };
    rerender(form());

    expect(shown()).toEqual(["FR", "FR-town", "FR-street"]);
  });

  it("submits the range a field shows after it becomes a number range in the editor", () => {
    const text = makeField({ id: "r", parameterName: "r" });
    const { rerender } = render(form([text]));

    rerender(
      form([
        { ...text, parameterType: "number-range", rangeMin: 1, rangeMax: 5 },
      ]),
    );

    expect(submitted()).toMatchObject({ param_r_min: 1, param_r_max: 5 });
  });

  it("follows a dashboard value that changes only from a number to text", () => {
    externalParams = { note: 1 };
    const { rerender } = render(form());

    externalParams = { note: "1" };
    rerender(form());

    expect(submitted()).toMatchObject({ param_note: "1" });
  });

  const region = makeField({
    id: "region",
    parameterName: "region",
    parameterType: "select",
    staticOptions: "north",
  });
  it.each([
    [
      "is re-pointed to another parent",
      [fields[0], region, child("town", "region"), fields[2]],
    ],
    [
      "follows its renamed parent",
      [
        { ...fields[0], parameterName: "nation" },
        child("town", "nation"),
        fields[2],
      ],
    ],
  ])("empties a child that %s in the editor", (_what, edited) => {
    const { rerender } = render(form([...fields, region]));
    // A filled new parent: only the re-pointing itself can empty the child.
    pick("region", "north");
    pick("country", "IT");
    pick("town", "IT-town");
    pick("street", "IT-street");

    rerender(form(edited));

    expect([propsOf("town").value, propsOf("street").value]).toEqual(["", ""]);
  });

  // Parent first: an empty parent leaves its child empty; a changed parent
  // leaves it only a value that came with the change.
  const fr = { country: "FR", town: "FR-town", street: "FR-street" };
  type Step = (move: (next: Record<string, unknown>) => void) => void;
  const picks =
    (name: string, value: string): Step =>
    () =>
      pick(name, value);
  const moves =
    (next: Record<string, unknown>): Step =>
    (move) =>
      move(next);
  it.each<[string, Step[], string[]]>([
    [
      "the dashboard's new town and street after the user emptied the town",
      [
        picks("town", ""),
        moves({ country: "IT", town: "IT-2", street: "IT-2s" }),
      ],
      ["IT", "IT-2", "IT-2s"],
    ],
    [
      "the whole new set after the user emptied street and town",
      [picks("street", ""), picks("town", ""), moves(fr)],
      ["FR", "FR-town", "FR-street"],
    ],
    [
      "no new street under a town left as it was",
      [
        picks("street", "IT-other"),
        moves({ ...defaults, country: "FR", street: "FR-street" }),
      ],
      ["FR", "", ""],
    ],
    [
      "the town that follows a country the user picked",
      [
        picks("town", "IT-other"),
        picks("country", "FR"),
        moves({ ...defaults, country: "FR", town: "FR-town" }),
      ],
      ["FR", "FR-town", ""],
    ],
    [
      "nothing below a child emptied by the dashboard",
      [moves({ ...defaults, country: "FR", street: "FR-street" })],
      ["FR", "", ""],
    ],
  ])("holds %s", (_what, steps, expected) => {
    externalParams = defaults;
    const { rerender } = render(form());
    const move = (next: Record<string, unknown>) => {
      externalParams = next;
      rerender(form());
    };

    for (const step of steps) step(move);

    expect(shown()).toEqual(expected);
  });

  it("seeds a parent and children added to the form in the editor", () => {
    externalParams = defaults;
    const { rerender } = render(form([fields[3]]));

    rerender(form());

    expect(shown()).toEqual(["IT", "IT-town", "IT-street"]);
  });

  it("holds no child under a parent the dashboard never set", () => {
    externalParams = { town: "IT-town" };
    render(form());

    expect(submitted()).toMatchObject({ param_town: null });
  });

  it("holds no child under an unset parent after the reset either", () => {
    mockMutate.mockImplementation((_input, callbacks) => callbacks.onSuccess());
    externalParams = { town: "IT-town" };
    render(form());

    pick("country", "FR");
    pick("town", "FR-town");
    submitted();

    expect(shown()).toEqual(["", "", ""]);
  });

  it("keeps a child whose parent is a dashboard parameter, not a field of the form", () => {
    externalParams = defaults;
    render(form([fields[1]]));

    expect(submitted()).toMatchObject({ param_town: "IT-town" });
  });

  it.each([
    ["its parent leaves the form", [fields[1]]],
    ["it is re-pointed to one", [region, child("town", "zone")]],
  ])(
    "keeps a child the dashboard is now the parent of: %s",
    (_what, edited) => {
      externalParams = { ...defaults, zone: "z" };
      const { rerender } = render(form([fields[0], fields[1], region]));

      rerender(form(edited));

      expect(submitted()).toMatchObject({ param_town: "IT-town" });
    },
  );

  it("never puts the dashboard's child under the user's parent when its type changes in the editor", () => {
    externalParams = { country: "IT", town: "IT-town" };
    const town = child("town", "country");
    const { rerender } = render(
      form([fields[0], { ...town, parameterType: "select" }]),
    );
    pick("country", "FR");
    pick("town", "FR-town");

    rerender(form([fields[0], town]));

    expect(submitted()).toMatchObject({
      param_country: "FR",
      param_town: null,
    });
  });

  it.each(["select", "multi-select"] as const)(
    "empties a %s with a parent when the parent changes",
    (parameterType) => {
      externalParams = { country: "IT", town: "IT-town" };
      render(form([fields[0], { ...child("town", "country"), parameterType }]));

      pick("country", "FR");

      expect(submitted()).toMatchObject({ param_town: null });
    },
  );

  it("a field the user emptied follows its own dashboard parameter again", () => {
    externalParams = { town: "a" };
    const { rerender } = render(form([fields[1]]));
    const set = (town: string) => {
      externalParams = { town };
      rerender(form([fields[1]]));
      return propsOf("town").value;
    };

    pick("town", "");
    expect([set("b"), set("c")]).toEqual(["b", "c"]);
    pick("town", "mine");
    expect(set("d")).toBe("mine");
  });

  // The editor keeps the parent's name when a field stops being cascading.
  it("a slider with a leftover parent name keeps its range when that parent changes", () => {
    const rating = makeField({
      id: "rating",
      parameterName: "rating",
      parameterType: "number-range",
      parentParameterName: "country",
      rangeMin: 1,
      rangeMax: 5,
    });
    render(form([fields[0], rating]));

    pick("country", "FR");

    expect(submitted()).toMatchObject({
      param_rating_min: 1,
      param_rating_max: 5,
    });
  });

  it("a select with fixed options and a leftover parent name keeps its default", () => {
    externalParams = { region: "north" };
    render(form([fields[0], { ...region, parentParameterName: "country" }]));

    expect(submitted()).toMatchObject({ param_region: "north" });
  });

  // The reset writes the dashboard's values at once, not as a change of parent.
  it("restores a default child the user had picked again under another parent", () => {
    mockMutate.mockImplementation((_input, callbacks) => callbacks.onSuccess());
    externalParams = { country: "IT", town: "same" };
    render(form());

    pick("country", "FR");
    pick("town", "same");
    submitted();

    expect(shown()).toEqual(["IT", "same", ""]);
  });
});
