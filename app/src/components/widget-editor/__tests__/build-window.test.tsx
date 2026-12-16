import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BuildWindow } from "../build/build-window";
import {
  BuildButton,
  BuildOverrideNote,
  showsBuild,
} from "../build/build-launcher";
import { emptyState } from "@/lib/query-builder/build-state";
import { useWidgetEditorStore } from "@/stores/widget-editor-store";

vi.mock("@/hooks/use-ontology", () => ({
  useOntology: () => ({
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
  }),
}));
// The map stands in for the canvas: its buttons are the clicks.
vi.mock("@/components/lazy-graph-chart", () => ({
  GraphChart: (p: {
    selectedNodeIds?: string[];
    selectedRelationshipIds?: string[];
    onNodeSelect?: (ids: string[]) => void;
    onRelationshipClick?: (e: { edge: { id: string } }) => void;
    edges: Array<{ id: string }>;
  }) => (
    <div>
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
vi.mock("@/hooks/use-query-execution", () => ({
  useQueryExecution: () => ({
    mutate,
    data: { data: [], resultId: "r" },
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
  const n = body.path?.steps?.length ?? -1;
  if (n === -1) return ok({ steps, entities, follow: [], path: [] });
  if (n === 0) return ok({ steps, entities, follow: [offer], path: [movie] });
  return ok({ steps, entities, follow: [], path: [movie, person] });
}

const selectors = [
  { name: "year", title: "Year", kind: "text" },
  { name: "win", title: "Release window", kind: "date-range" },
];

function setup(open = true) {
  const onOpenChange = vi.fn();
  render(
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
        chartType="bar"
        selectors={selectors}
      />
    </QueryClientProvider>,
  );
  return { onOpenChange };
}

const store = () => useWidgetEditorStore.getState();
const path2 = {
  start: "Movie",
  steps: [{ relationship: "ACTED_IN", direction: "in", entity: "Person" }],
};

beforeEach(() => {
  calls.length = 0;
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
        "Movie · released holds numbers, so only selectors that send one number are offered: Year. “Release window” (a date range) is not.",
      ),
    ).toBeInTheDocument();
  });

  it("says there is no selector, and offers no filter", async () => {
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
    expect(
      await screen.findByText(/no selector to filter with/),
    ).toBeInTheDocument();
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
        <BuildOverrideNote database="neoboard" />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("button", { name: "Build…" })).toBeDisabled();
    expect(
      screen.getByText(
        "Build works on the connection’s default database; this widget runs on “neoboard”. Clear Database to build.",
      ),
    ).toBeInTheDocument();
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
