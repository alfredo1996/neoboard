import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BuildWindow } from "../build/build-window";
import { DESCRIBE_HELP } from "../build/sentence-row";
import { BuildButton, showsBuild } from "../build/build-launcher";
import { emptyState } from "@/lib/query-builder/build-state";
import { useWidgetEditorStore } from "@/stores/widget-editor-store";

/** What `useOntology` says: loaded unless a test sets it otherwise. */
let ontology: { data?: unknown; isError?: boolean } | undefined;
vi.mock("@/hooks/use-ontology", () => ({
  useOntology: () =>
    ontology ?? {
      data: {
        terms: [
          { kind: "entity", key: "Movie" },
          { kind: "entity", key: "Person" },
          {
            kind: "relationship",
            key: "ACTED_IN",
            joins: [{ from: "Person", to: "Movie" }],
          },
        ],
      },
    },
}));
// The map stands in for the canvas: its buttons are the clicks.
vi.mock("@/components/lazy-graph-chart", () => ({
  GraphChart: (p: {
    selectedNodeIds?: string[];
    selectedRelationshipIds?: string[];
    onNodeSelect?: (ids: string[]) => void;
    onRelationshipClick?: (e: { edge: { id: string } }) => void;
    edges: Array<{ id: string }>;
    showLegend?: boolean;
    relationshipCaptionSize?: number;
  }) => (
    <div
      data-testid="map-props"
      data-legend={String(p.showLegend)}
      data-caption-size={p.relationshipCaptionSize}
    >
      <p data-testid="ringed">{(p.selectedNodeIds ?? []).join(",")}</p>
      <p data-testid="bold">{(p.selectedRelationshipIds ?? []).length}</p>
      <button onClick={() => p.onNodeSelect?.(["Movie"])}>map: Movie</button>
      <button
        onClick={() => p.onRelationshipClick?.({ edge: { id: p.edges[0].id } })}
      >
        map: ACTED_IN
      </button>
    </div>
  ),
}));
vi.mock("@/components/card-container", () => ({
  CardContainer: () => <div data-testid="chart" />,
}));
const mutate = vi.fn();
/** The rows the preview's query answered. */
let rows: unknown[] = [];
vi.mock("@/hooks/use-query-execution", () => ({
  useQueryExecution: () => ({
    mutate,
    data: { data: rows, resultId: "r", serverDurationMs: 8 },
    isError: false,
  }),
}));

const steps = {
  follow: true,
  filter: true,
  measures: ["count"],
  path: true,
  sort: true,
  rows: true,
};
const field = (f: string, valueType: string, extra = {}) => ({
  field: f,
  displayName: f,
  group: true,
  filter: true,
  valueType,
  measures: [],
  ...extra,
});
const movie = {
  entity: "Movie",
  displayName: "Movie",
  count: true,
  fields: [field("released", "number")],
};
/** Whether the connector says it can write typed values (#2837). */
let typed = false;
const typedMovie = {
  ...movie,
  fields: [
    field("released", "number"),
    field("title", "text"),
    field("day", "date"),
    field("ok", "boolean"),
  ],
};
const person = {
  entity: "Person",
  displayName: "Person",
  count: true,
  fields: [field("name", "text")],
};
const entities = [
  { entity: "Movie", displayName: "Movie" },
  { entity: "Person", displayName: "Person" },
];
const offer = {
  relationship: "ACTED_IN",
  direction: "in",
  entity: "Person",
  displayName: "",
  entityDisplayName: "Person",
};

type Call = {
  action: string;
  path?: { steps: unknown[] };
  picks?: { path: { steps: unknown[] } };
};
const calls: Call[] = [];
const ok = (data: unknown) =>
  new Response(JSON.stringify({ data, error: null, meta: null }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
function route(init?: RequestInit) {
  const body = JSON.parse(String(init?.body)) as Call;
  calls.push(body);
  if (body.action === "build") return ok({ query: "BUILT QUERY" });
  if (typed && body.path) {
    const own = { ...steps, typedValues: true };
    return ok({ steps: own, entities, follow: [], path: [typedMovie] });
  }
  const n = body.path?.steps?.length ?? -1;
  if (n === -1) return ok({ steps, entities, follow: [], path: [] });
  if (n === 0) return ok({ steps, entities, follow: [offer], path: [movie] });
  return ok({ steps, entities, follow: [], path: [movie, person] });
}

const selectors = [
  { name: "year", title: "Year", kind: "text" },
  { name: "win", title: "Release window", kind: "date-range" },
];

function setup(
  open = true,
  chartType = "bar",
  own: typeof selectors | null = selectors,
) {
  const onOpenChange = vi.fn();
  const { unmount } = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <BuildWindow
        open={open}
        onOpenChange={onOpenChange}
        connectionId="c1"
        connectionName="Movies Graph"
        chartType={chartType}
        selectors={own ?? undefined}
      />
    </QueryClientProvider>,
  );
  return { onOpenChange, unmount };
}

const store = () => useWidgetEditorStore.getState();

/** Radix Select needs these two, which jsdom lacks. */
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.scrollIntoView ??= () => {};

async function pick(
  user: ReturnType<typeof userEvent.setup>,
  list: string,
  option: string,
) {
  await user.click(await screen.findByRole("combobox", { name: list }));
  await user.click(await screen.findByRole("option", { name: option }));
}
const lastPicks = () =>
  [...calls].reverse().find((c) => c.action === "build")?.picks as
    Record<string, unknown> | undefined;
const path2 = {
  start: "Movie",
  steps: [{ relationship: "ACTED_IN", direction: "in", entity: "Person" }],
};

beforeEach(() => {
  calls.length = 0;
  typed = false;
  rows = [];
  ontology = undefined;
  mutate.mockReset();
  store().resetForAdd();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_u: string, init?: RequestInit) => route(init)),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("the Build window", () => {
  it("clicks on the map make a path, the lines write picks, and Use writes the query", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = setup();
    await user.click(await screen.findByText("map: Movie"));
    await user.click(await screen.findByText("map: ACTED_IN"));
    expect(await screen.findByTestId("ringed")).toHaveTextContent(
      "Movie,Person",
    );
    expect(screen.getByTestId("bold")).toHaveTextContent("1");
    const chips = screen.getByRole("list", { name: "Path" });
    expect(
      within(chips)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Path", "Movie", "ACTED_IN", "Person"]);

    const use = await screen.findByRole("button", { name: "Use this query" });
    await waitFor(() =>
      expect(
        calls.some(
          (c) => c.action === "build" && c.picks?.path.steps.length === 1,
        ),
      ).toBe(true),
    );
    const build = [...calls].reverse().find((c) => c.action === "build");
    expect(build?.picks).toMatchObject({
      shape: "measureByGroup",
      path: path2,
      measure: { fn: "count", step: 0 },
      group: { step: 1, field: "name" },
      sort: { by: "measure", direction: "desc" },
      rows: 10,
    });
    await user.click(use);
    expect(store().query).toBe("BUILT QUERY");
    expect(store().builder?.state.path).toEqual(path2);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("Cancel changes nothing", async () => {
    store().setQuery("typed");
    const user = userEvent.setup();
    const { onOpenChange } = setup();
    await user.click(await screen.findByText("map: Movie"));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(store().query).toBe("typed");
    expect(store().builder).toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("warns before replacing a typed query, and the button says so", async () => {
    store().setQuery("MATCH (n) RETURN n");
    setup();
    expect(
      await screen.findByRole("button", { name: "Replace my query" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("build-replace-warning")).toHaveTextContent(
      "“Restore the query from before” in the editor brings it back",
    );
  });

  it("does not warn over the query the last build wrote, and reopens with its picks", async () => {
    store().writeBuilt("BUILT QUERY", {
      ...emptyState(),
      path: path2 as never,
      measure: { fn: "count", step: 0, field: "" },
      group: { step: 1, field: "name" },
      filters: [{ step: 0, field: "released", op: ">=", parameter: "year" }],
    });
    setup();
    expect(
      await screen.findByRole("button", { name: "Use this query" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("build-replace-warning")).toBeNull();
    // The saved picks come back: the path as chips, the filter as its line.
    expect(await screen.findByRole("list", { name: "Path" })).toHaveTextContent(
      "Person",
    );
    expect(
      await screen.findByRole("combobox", { name: "Filter 1 selector" }),
    ).toHaveTextContent("Selector: Year");
  });

  it("offers a filter only the selectors that fit its field, and says why", async () => {
    store().writeBuilt("BUILT QUERY", {
      ...emptyState(),
      path: { start: "Movie", steps: [] },
      measure: { fn: "count", step: 0, field: "" },
      group: { step: 0, field: "released" },
      filters: [{ step: 0, field: "released", op: ">=", parameter: "" }],
    });
    setup();
    expect(
      await screen.findByText(
        "Movie · released holds numbers, so only selectors that send one number are offered: Year. “Release window” (a date range) is not. Until you choose one, the chart ignores this filter.",
      ),
    ).toBeInTheDocument();
  });

  it.each([
    [
      "a dashboard with none",
      [],
      "This dashboard has no selector to filter with. Add a selector widget first.",
    ],
    // The Widget Library (#2837).
    [
      "no dashboard",
      undefined,
      "Filters on this connection follow a dashboard's selector, and there is no dashboard here.",
    ],
  ])("says there is no selector: %s", async (_name, selectors, text) => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BuildWindow
          open
          onOpenChange={vi.fn()}
          connectionId="c1"
          connectionName="x"
          chartType="bar"
          selectors={selectors}
        />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByText("map: Movie"));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "+ Add a filter" })).toBeNull();
  });

  it("names every list, so the path can be picked without the canvas", async () => {
    store().writeBuilt("BUILT QUERY", {
      ...emptyState(),
      path: { start: "Movie", steps: [] },
      measure: { fn: "count", step: 0, field: "" },
      group: { step: 0, field: "released" },
    });
    setup();
    for (const name of [
      "Start entity",
      "Then follow",
      "Measure",
      "Group by",
      "Sort",
      "Rows",
    ]) {
      expect(await screen.findByLabelText(name)).toBeInTheDocument();
    }
  });

  it("shows the preview's waiting state while a selector the query uses is unset", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        return body.action === "build"
          ? ok({ query: "MATCH (m) WHERE m.y >= $param_year RETURN m" })
          : route(init);
      }),
    );
    store().writeBuilt("x", {
      ...emptyState(),
      path: { start: "Movie", steps: [] },
      measure: { fn: "count", step: 0, field: "" },
      group: { step: 0, field: "released" },
    });
    setup();
    const waiting = await screen.findByTestId("build-waiting-params");
    expect(waiting).toHaveTextContent("Waiting for parameters…");
    expect(mutate).not.toHaveBeenCalled();
    expect(
      within(screen.getByTestId("build-preview")).queryByTestId("chart"),
    ).toBeNull();
  });
});

describe("the Build button", () => {
  it.each([
    [true, "bar", true],
    [false, "bar", false],
    [true, "markdown", false],
    [true, "graph", true],
  ])("connector builder %s, chart %s: shown %s", (supported, chart, shown) => {
    expect(showsBuild(supported, chart)).toBe(shown);
  });

  const props = {
    connectionId: "c1",
    connectionName: "x",
    chartType: "bar",
    selectors: [],
  };
  it("is greyed, with the reason, when the widget sets its own Database", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BuildButton {...props} database="neoboard" />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("button", { name: "Build…" })).toBeDisabled();
    // The note itself is Describe's row's (one note for both, #2665).
    expect(screen.getByRole("button", { name: "Build…" })).toHaveAttribute(
      "aria-describedby",
      "describe-override-note",
    );
  });

  it("is enabled when the store holds no database at all (undefined, as a new connection leaves it)", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BuildButton {...props} database={undefined as unknown as string} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("button", { name: "Build…" })).toBeEnabled();
  });

  it("opens the window on the connection's default database", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BuildButton {...props} database="" />
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Build…" }));
    expect(
      await screen.findByRole("heading", { name: "Build a query" }),
    ).toBeInTheDocument();
  });
});

describe("the Build window, review round (#2664)", () => {
  const saved = (over = {}) =>
    store().writeBuilt("BUILT QUERY", {
      ...emptyState(),
      path: path2 as never,
      measure: { fn: "count", step: 0, field: "" },
      group: { step: 1, field: "name" },
      ...over,
    });

  it("drops a late answer to older picks: Use writes the newer query", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Call;
        if (body.action !== "build") return route(init);
        calls.push(body);
        if (body.picks?.path.steps.length === 0) {
          await gate;
          return ok({ query: "OLD QUERY" });
        }
        return ok({ query: "NEW QUERY" });
      }),
    );
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByText("map: Movie"));
    await user.click(await screen.findByText("map: ACTED_IN"));
    const use = await screen.findByRole("button", { name: "Use this query" });
    await waitFor(() => expect(use).toBeEnabled());
    await act(async () => {
      release();
      await gate;
    });
    await user.click(use);
    expect(store().query).toBe("NEW QUERY");
  });

  it("says the Model no longer matches when the options are refused, and Start over clears the path", async () => {
    saved();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Call;
        return body.action === "options" && body.path
          ? new Response(
              JSON.stringify({
                data: null,
                error: "no such entity",
                meta: null,
              }),
              { status: 400, headers: { "Content-Type": "application/json" } },
            )
          : route(init);
      }),
    );
    const user = userEvent.setup();
    setup();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The Model no longer matches these picks",
    );
    await user.click(screen.getByRole("button", { name: "Start over" }));
    expect(
      await screen.findByText("Pick an entity on the map to begin."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Path" })).toBeNull();
  });

  it("builds nothing for a graph the connector cannot draw from a path, and says so", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Call;
        return body.action === "options"
          ? ok({
              steps: { ...steps, path: false },
              entities,
              follow: [],
              path: body.path ? [movie] : [],
            })
          : route(init);
      }),
    );
    const user = userEvent.setup();
    setup(true, "graph");
    await user.click(await screen.findByText("map: Movie"));
    expect(
      await screen.findByText(/cannot draw a graph from a path/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Use this query" }),
    ).toBeDisabled();
    expect(calls.some((c) => c.action === "build")).toBe(false);
  });

  it("offers no relationship while the options of a new path load (no stale offers)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Call;
        if (body.action === "options" && body.path?.steps.length === 1) {
          await gate;
        }
        return route(init);
      }),
    );
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByText("map: Movie"));
    expect(await screen.findByLabelText("Then follow")).toBeInTheDocument();
    await user.click(screen.getByText("map: ACTED_IN"));
    expect(screen.queryByLabelText("Then follow")).toBeNull();
    await act(async () => {
      release();
      await gate;
    });
  });

  it("forgets a half-made 'Then follow' pick when the path changes", async () => {
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByText("map: Movie"));
    await pick(user, "Then follow", "← ACTED_IN ← Person");
    expect(screen.getByRole("button", { name: "+ Follow" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await user.click(screen.getByText("map: Movie"));
    expect(await screen.findByLabelText("Then follow")).toHaveTextContent(
      "A relationship",
    );
    expect(screen.getByRole("button", { name: "+ Follow" })).toBeDisabled();
  });

  it("keeps filters while the path is extended, clears them when it is restarted", async () => {
    saved({
      path: { start: "Movie", steps: [] },
      group: { step: 0, field: "released" },
      filters: [{ step: 0, field: "released", op: ">=", parameter: "year" }],
    });
    const user = userEvent.setup();
    setup();
    expect(await screen.findByLabelText("Filter 1 field")).toBeInTheDocument();
    await user.click(screen.getByText("map: ACTED_IN"));
    expect(await screen.findByLabelText("Filter 1 field")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await user.click(screen.getByText("map: Movie"));
    expect(
      await screen.findByRole("button", { name: "+ Add a filter" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Filter 1 field")).toBeNull();
  });

  it("draws the map with no legend and readable relationship captions", async () => {
    setup();
    const props = await screen.findByTestId("map-props");
    expect(props).toHaveAttribute("data-legend", "false");
    expect(Number(props.getAttribute("data-caption-size"))).toBeGreaterThan(1);
  });

  const savedWithFilter = () =>
    saved({
      filters: [{ step: 0, field: "released", op: ">=", parameter: "year" }],
    });

  it("edits the measure and the sort, and builds from each", async () => {
    savedWithFilter();
    const user = userEvent.setup();
    setup();
    await pick(user, "Measure", "Count of Person");
    await waitFor(() =>
      expect(lastPicks()?.measure).toMatchObject({ fn: "count", step: 1 }),
    );
    await pick(user, "Sort", "Smallest first");
    await waitFor(() =>
      expect(lastPicks()?.sort).toMatchObject({ direction: "asc" }),
    );
  });

  it("edits a filter's comparison and field, and builds from each", async () => {
    savedWithFilter();
    const user = userEvent.setup();
    setup();
    await pick(user, "Filter 1 comparison", "=");
    await waitFor(() =>
      expect((lastPicks()?.filters as { op: string }[])[0].op).toBe("="),
    );
    // The new field is text; the Year selector sends text, so it is kept.
    await pick(user, "Filter 1 field", "Person · name");
    await waitFor(() =>
      expect(lastPicks()?.filters).toMatchObject([
        { step: 1, field: "name", parameter: "year" },
      ]),
    );
  });

  it("adds a filter and removes both", async () => {
    savedWithFilter();
    const user = userEvent.setup();
    setup();
    await user.click(
      await screen.findByRole("button", { name: "+ Add a filter" }),
    );
    expect(await screen.findByLabelText("Filter 2 field")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove filter 2" }));
    await user.click(screen.getByRole("button", { name: "Remove filter 1" }));
    expect(screen.queryByLabelText("Filter 1 field")).toBeNull();
  });

  it("lists fields for a table: add one, remove one, switch to a measure by a group", async () => {
    saved({ shape: "fields", fields: [{ step: 0, field: "released" }] });
    const user = userEvent.setup();
    setup(true, "table");
    await pick(user, "Field 1", "Person · name");
    await waitFor(() =>
      expect(lastPicks()?.fields).toEqual([{ step: 1, field: "name" }]),
    );
    await user.click(
      await screen.findByRole("button", { name: "+ Add a field" }),
    );
    await waitFor(() =>
      expect(lastPicks()?.fields).toEqual([
        { step: 1, field: "name" },
        { step: 0, field: "released" },
      ]),
    );
    await user.click(screen.getByRole("button", { name: "Remove field 2" }));
    // The picks for one field are cached from before: read the line itself.
    await waitFor(() => expect(screen.queryByLabelText("Field 2")).toBeNull());
    await pick(user, "What to show", "A measure by a group");
    await waitFor(() => expect(lastPicks()?.shape).toBe("measureByGroup"));
  });

  it("shows the run time only under the chart it belongs to", async () => {
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByText("map: Movie"));
    await screen.findByTestId("chart");
    const preview = screen.getByTestId("build-preview");
    expect(preview).toHaveTextContent("Preview shows up to 25 rows · 8 ms");
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByTestId("chart")).toBeNull();
    expect(preview).toHaveTextContent(/Preview shows up to 25 rows$/);
  });

  it("takes a row count only when the whole input is a number from 1 to 10000", async () => {
    saved();
    const user = userEvent.setup();
    setup();
    const rows = await screen.findByLabelText("Rows");
    // Pasted whole, so no valid prefix is ever accepted on the way.
    fireEvent.change(rows, { target: { value: "1e3" } });
    expect(lastPicks()?.rows).toBe(10);
    fireEvent.change(rows, { target: { value: "10001" } });
    expect(lastPicks()?.rows).toBe(10);
    fireEvent.blur(rows);
    expect(rows).toHaveValue("10");
    await user.clear(rows);
    await user.type(rows, "25");
    await waitFor(() => expect(lastPicks()?.rows).toBe(25));
  });
});

describe("the Build window: typed values (#2837)", () => {
  type Filter = { field: string; value?: string; parameter?: string };
  const sent = () =>
    calls
      .filter((c) => c.action === "build")
      .map((c) => (c.picks as { filters?: Filter[] }).filters ?? []);
  const withFilter = (over: Record<string, unknown> = {}) => {
    typed = true;
    store().writeBuilt("BUILT QUERY", {
      ...emptyState(),
      path: { start: "Movie", steps: [] },
      measure: { fn: "count", step: 0, field: "" },
      group: { step: 0, field: "released" },
      filters: [
        { step: 0, field: "released", op: "<", parameter: "", ...over },
      ],
    });
  };
  const use = () => screen.findByRole("button", { name: "Use this query" });
  const box = () => screen.findByRole("textbox", { name: "Filter 1 value" });
  const toggle = () =>
    screen.getByRole("button", { name: "Filter 1: follow a selector" });

  it("an unfinished filter disables Use and says what is missing; a value enables it", async () => {
    withFilter();
    const user = userEvent.setup();
    setup();
    const input = await box();
    expect(
      screen.getByText(
        "Type a number, with a point for decimals: 7.5. Until then the chart ignores this filter.",
      ),
    ).toBeInTheDocument();
    // The preview keeps showing the unfiltered rows.
    await waitFor(() => expect(sent()).toEqual([[]]));
    expect(await use()).toBeDisabled();

    await user.type(input, "7,5");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(await use()).toBeDisabled();

    await user.clear(input);
    await user.type(input, "1990");
    await waitFor(async () => expect(await use()).toBeEnabled());
    expect(sent().at(-1)).toEqual([
      { step: 0, field: "released", op: "<", value: "1990" },
    ]);
    await user.click(await use());
    expect(store().builder?.state.filters[0].value).toBe("1990");
  });

  // The Widget Library: no dashboard, so its selectors are unknown (#2837).
  it("keeps a template's selector filter where there is no dashboard", async () => {
    withFilter({ parameter: "year" });
    setup(true, "bar", null);
    const list = await screen.findByRole("combobox", {
      name: "Filter 1 selector",
    });
    expect(list).toHaveTextContent("year");
    await waitFor(async () => expect(await use()).toBeEnabled());
    expect(sent().at(-1)).toEqual([
      { step: 0, field: "released", op: "<", parameter: "year" },
    ]);
    expect(screen.queryByText(/no longer on this dashboard/)).toBeNull();
  });

  it("keeps a saved filter whose field is gone, unfinished, and says so", async () => {
    withFilter({ field: "budget", value: "5" });
    const user = userEvent.setup();
    setup();
    expect(
      await screen.findByText(
        "The field “budget” is no longer available to filter on. Until you choose another or remove this filter, the chart ignores it.",
      ),
    ).toBeInTheDocument();
    expect(await use()).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Remove filter 1" }));
    await waitFor(async () => expect(await use()).toBeEnabled());
  });

  it("removing the unfinished filter enables Use", async () => {
    withFilter();
    const user = userEvent.setup();
    setup();
    await box();
    expect(await use()).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Remove filter 1" }));
    await waitFor(async () => expect(await use()).toBeEnabled());
  });

  it("typing fast builds once", async () => {
    withFilter();
    const user = userEvent.setup();
    setup();
    const input = await box();
    await waitFor(() => expect(sent()).toHaveLength(1));
    await user.type(input, "1990");
    await waitFor(async () => expect(await use()).toBeEnabled());
    expect(sent().slice(1)).toEqual([
      [{ step: 0, field: "released", op: "<", value: "1990" }],
    ]);
  });

  it("changing the field clears the value", async () => {
    withFilter({ value: "1990" });
    const user = userEvent.setup();
    setup();
    expect(await box()).toHaveValue("1990");
    await pick(user, "Filter 1 field", "Movie · title");
    expect(await box()).toHaveValue("");
    expect(await use()).toBeDisabled();
  });

  // F3: the 0.4 s the preview waits must not let the older value be used.
  it("disables Use at once on a keystroke, until the new value is built", async () => {
    withFilter({ value: "19" });
    const user = userEvent.setup();
    setup();
    // One keystroke first: from here the last settled picks are complete.
    await user.type(await box(), "9");
    await waitFor(async () => expect(await use()).toBeEnabled());
    await user.type(await box(), "0");
    expect(await use()).toBeDisabled();
    await waitFor(async () => expect(await use()).toBeEnabled());
  });

  // F4: with the selector gone the filter would be saved and never set.
  it.each([
    ["a connector that writes values", true, selectors],
    ["a dashboard with no selector at all", false, []],
  ])(
    "a filter on a missing selector blocks Use and can be removed: %s",
    async (_n, writes, own) => {
      withFilter({ parameter: "gone" });
      typed = writes;
      const user = userEvent.setup();
      setup(true, "bar", own);
      expect(
        await screen.findByText(
          "The selector “gone” is no longer on this dashboard. Until you choose another or remove this filter, the chart ignores it.",
        ),
      ).toBeInTheDocument();
      expect(await use()).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "Remove filter 1" }));
      await waitFor(async () => expect(await use()).toBeEnabled());
    },
  );

  it("switching to a selector and back never sends both", async () => {
    withFilter({ value: "1990" });
    const user = userEvent.setup();
    setup();
    await box();
    await user.click(toggle());
    expect(toggle()).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.queryByRole("textbox", { name: "Filter 1 value" }),
    ).toBeNull();
    expect(await use()).toBeDisabled();
    await pick(user, "Filter 1 selector", "Selector: Year");
    await waitFor(() =>
      expect(sent().at(-1)).toMatchObject([{ parameter: "year" }]),
    );
    await user.click(toggle());
    expect(await box()).toHaveValue("");
    await user.type(await box(), "2000");
    await waitFor(() =>
      expect(sent().at(-1)).toMatchObject([{ value: "2000" }]),
    );
    for (const f of sent().flat()) {
      expect(Object.keys(f)).not.toEqual(
        expect.arrayContaining(["value", "parameter"]),
      );
    }
  });

  it.each([
    ["text", "title", "O'Brien", "Compared exactly, capitals included."],
    [
      "date",
      "day",
      "2021-03-01",
      "Compared by day: the time of day does not count.",
    ],
  ])("says how a %s value is compared", async (_t, name, value, line) => {
    withFilter({ field: name, value });
    setup();
    expect(await screen.findByText(line)).toBeInTheDocument();
    await waitFor(async () => expect(await use()).toBeEnabled());
  });

  it("picks true or false from a list", async () => {
    withFilter({ field: "ok" });
    const user = userEvent.setup();
    setup();
    await pick(user, "Filter 1 value", "True");
    await waitFor(() =>
      expect(sent().at(-1)).toMatchObject([{ field: "ok", value: "true" }]),
    );
  });

  it("offers a date picker for a date field", async () => {
    withFilter({ field: "day" });
    setup();
    expect(
      await screen.findByRole("button", { name: "Filter 1 value" }),
    ).toHaveTextContent("Pick a date");
  });

  it("filters a dashboard with no selector", async () => {
    typed = true;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BuildWindow
          open
          onOpenChange={vi.fn()}
          connectionId="c1"
          connectionName="x"
          chartType="bar"
          selectors={[]}
        />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByText("map: Movie"));
    await user.click(
      await screen.findByRole("button", { name: "+ Add a filter" }),
    );
    expect(await box()).toBeInTheDocument();
    expect(toggle()).toBeDisabled();
    expect(await use()).toBeDisabled();
  });

  it("shows only selectors for a connector that cannot write values", async () => {
    store().writeBuilt("BUILT QUERY", {
      ...emptyState(),
      path: { start: "Movie", steps: [] },
      measure: { fn: "count", step: 0, field: "" },
      group: { step: 0, field: "released" },
      filters: [{ step: 0, field: "released", op: "<", parameter: "" }],
    });
    setup();
    expect(
      await screen.findByRole("combobox", { name: "Filter 1 selector" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Filter 1 value" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Filter 1: follow a selector" }),
    ).toBeNull();
    expect(await use()).toBeDisabled();
  });
});

describe("the Build window: a sentence fills the picks (#2663)", () => {
  const moviePicks = (over: Record<string, unknown> = {}) => ({
    path: { start: "Movie", steps: [] },
    shape: "measureByGroup",
    group: { step: 0, field: "released" },
    measure: { fn: "count", step: 0 },
    sort: { by: "measure", direction: "desc" },
    rows: 5,
    ...over,
  });
  const filled = (over = {}, unsaidRows = false) =>
    ok({ picks: moviePicks(over), unsaidRows });
  const refusal = (status: number, details: unknown) =>
    new Response(JSON.stringify({ error: { details } }), { status });

  let available = true;
  /** The fill requests in order: each is answered by the test. */
  let asked: Array<{
    body: Record<string, unknown>;
    signal: AbortSignal;
    answer: (r: Response) => void;
  }> = [];
  let described: () => Response | Promise<Response>;
  /** A real fetch rejects when it is aborted; off, a late answer arrives. */
  let rejectsOnAbort = false;
  const describeBodies: unknown[] = [];

  beforeEach(() => {
    typed = true;
    available = true;
    rejectsOnAbort = false;
    asked = [];
    describeBodies.length = 0;
    described = () => ok({ query: "DESCRIBED", terms: [] });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/ai/generate-query") {
          if (init?.method !== "POST") return ok({ available });
          describeBodies.push(JSON.parse(String(init.body)));
          return described();
        }
        if (url === "/api/ai/fill-picks") {
          return new Promise<Response>((answer, reject) => {
            const signal = init?.signal as AbortSignal;
            signal.addEventListener("abort", () => {
              if (rejectsOnAbort) reject(new DOMException("", "AbortError"));
            });
            asked.push({
              body: JSON.parse(String(init?.body)),
              signal,
              answer,
            });
          });
        }
        return route(init);
      }),
    );
  });

  const FIELD = "Describe the chart you want";
  const FILLED =
    "Filled from your sentence. Check the picks before you use the query.";
  const MARK = "Chosen by the AI, check it.";
  const rowsBox = () => screen.findByRole("textbox", { name: "Rows" });
  const press = (name: string) =>
    userEvent.click(screen.getByRole("button", { name }));
  async function ask(sentence: string) {
    const field = await screen.findByRole("textbox", { name: FIELD });
    await userEvent.clear(field);
    await userEvent.type(field, `${sentence}{Enter}`);
  }
  const answer = async (r: Response) => {
    await act(async () => asked.at(-1)!.answer(r));
  };

  it("shows no row without a provider", async () => {
    available = false;
    setup();
    await userEvent.click(screen.getByRole("button", { name: "map: Movie" }));
    expect(await rowsBox()).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: FIELD })).toBeNull();
  });

  it("fills the picks, says so, and only Use this query reaches the editor", async () => {
    setup();
    await ask("movies by year");
    expect(asked[0].body).toEqual({
      connectionId: "c1",
      database: "",
      chartType: "bar",
      sentence: "movies by year",
    });
    await answer(filled({}, true));
    expect(await rowsBox()).toHaveValue("5");
    expect(
      screen.getByText(
        `${FILLED} It names no number of rows, so up to 1,000 are taken.`,
      ),
    ).toBeInTheDocument();
    // Nothing was picked before: nothing to bring back.
    expect(
      screen.queryByRole("button", { name: "Bring back my picks" }),
    ).toBeNull();
    await waitFor(() => expect(lastPicks()).toEqual(moviePicks()));
    expect(store().query).toBe("");
  });

  it("brings back the picks as they were when the answer arrived", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "map: Movie" }));
    await rowsBox();
    await ask("movies by year");
    // Changed by hand while waiting.
    await userEvent.clear(await rowsBox());
    await userEvent.type(await rowsBox(), "7");
    await answer(filled());
    expect(await rowsBox()).toHaveValue("5");
    expect(screen.getByText(FILLED)).toBeInTheDocument();
    await press("Bring back my picks");
    expect(await rowsBox()).toHaveValue("7");
    expect(screen.queryByText(FILLED)).toBeNull();
  });

  it("drops the line as soon as a pick is changed by hand", async () => {
    setup();
    await ask("movies by year");
    await answer(filled());
    await userEvent.type(await rowsBox(), "0");
    expect(screen.queryByText(FILLED)).toBeNull();
  });

  it("shows the new number of rows when a second sentence changes it", async () => {
    setup();
    await ask("movies by year");
    await answer(filled());
    expect(await rowsBox()).toHaveValue("5");
    await ask("the 9 years");
    await answer(filled({ rows: 9 }));
    await waitFor(async () => expect(await rowsBox()).toHaveValue("9"));
  });

  it("Cancel aborts, and the late answer changes nothing", async () => {
    setup();
    await ask("movies by year");
    await press("Cancel filling");
    expect(asked[0].signal.aborted).toBe(true);
    await answer(filled());
    expect(screen.queryByText(FILLED)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Rows" })).toBeNull();
  });

  it("closing the window abandons the request", async () => {
    const view = setup();
    await ask("movies by year");
    view.unmount();
    expect(asked[0].signal.aborted).toBe(true);
  });

  it.each([
    [
      { part: "not yet watched", reason: "absent" },
      "Build can’t do this part: “not yet watched”. Build can’t look for what is missing. Nothing was changed.",
    ],
    [
      { part: null, reason: "too_long" },
      "This sentence doesn’t fit what Build can do. Build follows up to 3 relationships and takes up to 3 filters. Nothing was changed.",
    ],
    [
      { part: null, reason: "other" },
      "This sentence doesn’t fit what Build can do. Nothing was changed.",
    ],
  ])("a sentence that does not fit says so (%j)", async (misfit, text) => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "map: Movie" }));
    await userEvent.type(await rowsBox(), "7");
    await ask("movies not yet watched");
    await answer(ok({ misfit }));
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(await rowsBox()).toHaveValue("107");
  });

  it("Write it as a query puts Describe's query in the editor and closes", async () => {
    const { onOpenChange } = setup();
    await ask("movies not yet watched");
    await answer(ok({ misfit: { part: null, reason: "absent" } }));
    // The sentence that was judged, whatever the field says by now.
    await userEvent.type(screen.getByRole("textbox", { name: FIELD }), "!");
    await press("Write it as a query");
    await waitFor(() => expect(store().query).toBe("DESCRIBED"));
    expect(describeBodies).toEqual([
      {
        connectionId: "c1",
        database: "",
        chartType: "bar",
        sentence: "movies not yet watched",
      },
    ]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("a query that cannot be written is said in the row, and the window stays", async () => {
    described = () => refusal(422, { reason: "not_a_query" });
    const { onOpenChange } = setup();
    await ask("movies not yet watched");
    await answer(ok({ misfit: { part: null, reason: "absent" } }));
    await press("Write it as a query");
    expect(
      await screen.findByText(/The model did not return a query/),
    ).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(store().query).toBe("");
    expect(
      screen.getByRole("button", { name: "Write it as a query" }),
    ).toBeEnabled();
  });

  it.each([
    [
      422,
      { reason: "not_picks" },
      "The model’s answer could not be used. Try other words.",
    ],
    [
      503,
      { reason: "rate_limited" },
      "You have described several charts in a row. Try again in a minute.",
    ],
    [500, undefined, "The picks could not be filled. Try again."],
  ])(
    "says a %s in words and keeps the picks",
    async (status, details, words) => {
      setup();
      await userEvent.click(screen.getByRole("button", { name: "map: Movie" }));
      await userEvent.type(await rowsBox(), "7");
      await ask("movies by year");
      await answer(refusal(status, details));
      expect(await screen.findByRole("alert")).toHaveTextContent(words);
      expect(await rowsBox()).toHaveValue("107");
      expect(store().query).toBe("");
    },
  );

  const titled = (value: string) => ({
    filters: [{ step: 0, field: "title", op: "=", value }],
  });

  it("marks a value the sentence does not say, until that filter is edited", async () => {
    setup();
    await ask("that shark movie");
    await answer(filled(titled("Jaws")));
    const value = await screen.findByRole("textbox", {
      name: "Filter 1 value",
    });
    expect(value).toHaveAccessibleDescription(MARK);
    // Another pick's change leaves it.
    await userEvent.type(await rowsBox(), "0");
    expect(screen.getByText(MARK)).toBeInTheDocument();
    await press("Use this query");
    expect(JSON.stringify(store().builder)).not.toMatch(/guess|Chosen/i);
    await userEvent.type(value, "!");
    expect(screen.queryByText(MARK)).toBeNull();
  });

  const LINK = "Bring back my picks";
  const handMade = async (rows = "7") => {
    await userEvent.click(screen.getByRole("button", { name: "map: Movie" }));
    await userEvent.clear(await rowsBox());
    await userEvent.type(await rowsBox(), rows);
  };
  const fillWith = async (over = {}, unsaidRows = false) => {
    await ask("movies by year");
    await answer(filled(over, unsaidRows));
  };

  it.each<[string, () => Response]>([
    ["a misfit", () => ok({ misfit: { part: null, reason: "absent" } })],
    ["a failure", () => refusal(503, { reason: "rate_limited" })],
    ["a second fill", () => filled({ rows: 9 })],
  ])("keeps the picks made by hand after %s", async (_n, second) => {
    setup();
    await handMade();
    await fillWith();
    await ask("movies again");
    await answer(second());
    await userEvent.click(await screen.findByRole("button", { name: LINK }));
    expect(await rowsBox()).toHaveValue("7");
  });

  it("brings back a fill edited by hand, not what it replaced", async () => {
    setup();
    await handMade();
    await fillWith();
    await waitFor(async () => expect(await rowsBox()).toHaveValue("5"));
    await userEvent.type(await rowsBox(), "0");
    await fillWith({ rows: 9 });
    await press(LINK);
    expect(await rowsBox()).toHaveValue("50");
  });

  it("says nothing was changed only while that is so", async () => {
    setup();
    await handMade();
    await ask("movies not yet watched");
    await answer(ok({ misfit: { part: "not yet", reason: "absent" } }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Nothing was changed.");
    expect(screen.getByText("“not yet”").tagName).toBe("STRONG");
    await userEvent.type(await rowsBox(), "0");
    expect(alert).not.toHaveTextContent("Nothing was changed.");
    expect(
      screen.getByRole("button", { name: "Write it as a query" }),
    ).toBeEnabled();
  });

  it("says the idle line while a second fill is on its way", async () => {
    setup();
    await fillWith();
    await ask("movies by year");
    expect(screen.queryByText(FILLED)).toBeNull();
    expect(screen.getByText(DESCRIBE_HELP)).toBeVisible();
    await answer(filled());
    expect(screen.getByText(FILLED)).toBeInTheDocument();
  });

  it("is not cancelled by the second click of a double click", async () => {
    setup();
    await ask("movies by year");
    const cancel = screen.getByRole("button", { name: "Cancel filling" });
    fireEvent.click(cancel, { detail: 2 });
    expect(asked[0].signal.aborted).toBe(false);
    fireEvent.click(cancel, { detail: 1 });
    expect(asked[0].signal.aborted).toBe(true);
  });

  it("sends one request at a time, and Cancel is not an error", async () => {
    rejectsOnAbort = true;
    setup();
    await ask("movies by year");
    await userEvent.type(
      screen.getByRole("textbox", { name: FIELD }),
      "{Enter}{Enter}",
    );
    expect(asked).toHaveLength(1);
    await press("Cancel filling");
    await act(async () => {});
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Fill the picks" }),
    ).toBeEnabled();
  });

  it("Write it as a query waits while one is being written", async () => {
    described = () => new Promise<Response>(() => {});
    setup();
    await ask("movies not yet watched");
    await answer(ok({ misfit: { part: null, reason: "absent" } }));
    await press("Write it as a query");
    expect(
      screen.getByRole("button", { name: "Write it as a query" }),
    ).toBeDisabled();
  });

  it.each<[string, () => unknown]>([
    ["picks", () => answer(filled())],
    [
      "a misfit",
      () => answer(ok({ misfit: { part: null, reason: "absent" } })),
    ],
    ["a failure", () => answer(refusal(500, undefined))],
    ["Cancel", () => press("Cancel filling")],
  ])(
    "holds Use this query while a fill is pending, until %s",
    async (_n, end) => {
      rejectsOnAbort = true;
      setup();
      await handMade();
      const use = screen.getByRole("button", { name: "Use this query" });
      await waitFor(() => expect(use).toBeEnabled());
      await ask("movies by year");
      expect(use).toBeDisabled();
      await end();
      await waitFor(() => expect(use).toBeEnabled());
    },
  );

  it("holds Use this query while a query is written", async () => {
    let written!: (r: Response) => void;
    described = () => new Promise<Response>((done) => (written = done));
    setup();
    await handMade();
    const use = screen.getByRole("button", { name: "Use this query" });
    await ask("movies not yet watched");
    await answer(ok({ misfit: { part: null, reason: "absent" } }));
    await waitFor(() => expect(use).toBeEnabled());
    await press("Write it as a query");
    expect(use).toBeDisabled();
    // The button disabled itself: the focus it held goes to the sentence.
    expect(screen.getByRole("textbox", { name: FIELD })).toHaveFocus();
    await act(async () => written(refusal(422, { reason: "not_a_query" })));
    await waitFor(() => expect(use).toBeEnabled());
  });

  it("puts focus in the sentence field when the undo link goes", async () => {
    setup();
    await handMade();
    await fillWith();
    await press(LINK);
    expect(screen.getByRole("textbox", { name: FIELD })).toHaveFocus();
  });

  it("leaves focus that a fill does not take away", async () => {
    setup();
    await ask("movies by year");
    const cancel = screen.getByRole("button", { name: "Cancel" });
    act(() => cancel.focus());
    await answer(filled());
    expect(cancel).toHaveFocus();
  });

  it.each([
    ["connection", { connectionId: "c2", chartType: "bar" }],
    ["chart", { connectionId: "c1", chartType: "pie" }],
  ])("drops the call and its note when the %s changes", async (_n, next) => {
    const client = new QueryClient();
    const at = (p: { connectionId: string; chartType: string }) => (
      <QueryClientProvider client={client}>
        <BuildWindow
          open
          onOpenChange={vi.fn()}
          connectionName="x"
          selectors={undefined}
          {...p}
        />
      </QueryClientProvider>
    );
    const view = render(at({ connectionId: "c1", chartType: "bar" }));
    await ask("movies not yet watched");
    await answer(ok({ misfit: { part: null, reason: "absent" } }));
    await screen.findByRole("alert");
    view.rerender(at(next));
    expect(screen.queryByRole("alert")).toBeNull();
    await ask("movies by year");
    view.rerender(at({ connectionId: "c1", chartType: "bar" }));
    expect(asked[1].signal.aborted).toBe(true);
  });

  it("reads the options again, so a Model edit swaps no filled pick", async () => {
    typed = false;
    setup();
    await userEvent.click(screen.getByRole("button", { name: "map: Movie" }));
    await rowsBox();
    // Since that answer, the Model gained the field the sentence names.
    typed = true;
    calls.length = 0;
    await fillWith({ group: { step: 0, field: "title" } });
    await waitFor(() =>
      expect(lastPicks()).toMatchObject({ group: { field: "title" } }),
    );
    for (const c of calls.filter((c) => c.action === "build")) {
      expect(c.picks).toMatchObject({ group: { field: "title" } });
    }
  });

  it.each<[string, () => Promise<void>]>([
    [
      "Clear",
      async () => {
        await press("Clear");
        await press("map: Movie");
      },
    ],
    [
      "a new start entity",
      () => pick(userEvent.setup(), "Start entity", "Person"),
    ],
  ])("leaves the sentence's 1,000 rows behind on %s", async (_n, start) => {
    setup();
    await fillWith({ rows: 1000 }, true);
    expect(await rowsBox()).toHaveValue("1000");
    await start();
    await waitFor(async () => expect(await rowsBox()).toHaveValue("10"));
  });

  it.each<[string, boolean, string]>([
    ["the sentence named", false, ""],
    ["typed by hand", true, "3"],
  ])("keeps a number of rows %s", async (_n, unsaid, more) => {
    setup();
    await fillWith({ rows: 1000 }, unsaid);
    if (more) {
      await userEvent.clear(await rowsBox());
      await userEvent.type(await rowsBox(), more);
    }
    await pick(userEvent.setup(), "Start entity", "Person");
    expect(await rowsBox()).toHaveValue(more || "1000");
  });

  it("keeps the mark when only the comparison changes", async () => {
    setup();
    await fillWith(titled("Jaws"));
    await pick(userEvent.setup(), "Filter 1 comparison", "≠");
    expect(screen.getByText(MARK)).toBeInTheDocument();
    await pick(userEvent.setup(), "Filter 1 comparison", "=");
    expect(screen.getByText(MARK)).toBeInTheDocument();
    await userEvent.type(
      screen.getByRole("textbox", { name: "Filter 1 value" }),
      "!{Backspace}",
    );
    expect(screen.queryByText(MARK)).toBeNull();
  });

  it("keeps the marks of the picks an undo brings back", async () => {
    setup();
    await fillWith(titled("Jaws"));
    await userEvent.type(await rowsBox(), "0");
    await fillWith();
    expect(screen.queryByText(MARK)).toBeNull();
    await press(LINK);
    expect(await screen.findByText(MARK)).toBeInTheDocument();
  });

  it.each([
    ["date", "day", "2021-03-01", "button"],
    ["true or false", "ok", "true", "combobox"],
  ])("reads the mark out with a %s control", async (_t, field, value, role) => {
    setup();
    await fillWith({ filters: [{ step: 0, field, op: "=", value }] });
    expect(
      await screen.findByRole(role, { name: "Filter 1 value" }),
    ).toHaveAccessibleDescription(MARK);
  });

  it("builds a fill at once, though the last change was a keystroke", async () => {
    setup();
    await fillWith(titled("Jaws"));
    await userEvent.type(
      await screen.findByRole("textbox", { name: "Filter 1 value" }),
      "!",
    );
    await ask("movies by year");
    calls.length = 0;
    await answer(filled({ rows: 9 }));
    await waitFor(() => expect(lastPicks()).toMatchObject({ rows: 9 }), {
      timeout: 250,
    });
  });

  it("marks no value the sentence says", async () => {
    setup();
    await ask("the movie Jaws");
    await answer(filled(titled("Jaws")));
    await screen.findByRole("textbox", { name: "Filter 1 value" });
    expect(screen.queryByText(MARK)).toBeNull();
  });
});

describe("the Build window: what it says about nothing (#2663)", () => {
  const HINT = "Text filters match the whole value, capitals included.";
  const saved = (field: string, value: string) =>
    store().writeBuilt("BUILT QUERY", {
      ...emptyState(),
      path: { start: "Movie", steps: [] },
      filters: [{ step: 0, field, op: "=", parameter: "", value }],
    });

  it.each<[string, string, string, unknown[], boolean]>([
    ["no row under a text filter", "title", "jaws", [], true],
    ["rows under a text filter", "title", "Jaws", [{ a: 1 }], false],
    ["no row under a number filter", "released", "1990", [], false],
  ])("%s", async (_n, field, value, answered, hinted) => {
    typed = true;
    rows = answered;
    saved(field, value);
    setup();
    await waitFor(() =>
      expect(screen.getByTestId("chart")).toBeInTheDocument(),
    );
    expect(screen.queryByText(HINT) !== null).toBe(hinted);
  });

  it.each([
    [{}, "Loading the Model…"],
    [{ isError: true }, "The Model could not be loaded."],
    [
      { data: { terms: [] } },
      "This connection's Model has no entities to build from.",
    ],
  ])("the map says what it knows of the Model (%j)", (state, words) => {
    ontology = state;
    setup();
    expect(screen.getByText(words)).toBeInTheDocument();
  });
});
