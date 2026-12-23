import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import React from "react";

/* ---------- mocks (must be declared before imports) ---------- */

// Stub out heavy component-library and dynamic imports
vi.mock("@neoboard/components", () => ({
  ParamLabelScope: ({
    label,
    parentLabel,
    children,
  }: {
    label?: string;
    parentLabel?: string;
    children: React.ReactNode;
  }) => (
    <div
      data-testid="param-label-scope"
      data-label={label}
      data-parent-label={parentLabel}
    >
      {children}
    </div>
  ),
  Skeleton: ({ className }: { className?: string }) => (
    <div data-testid="skeleton" className={className} />
  ),
  EmptyState: ({
    title,
    description,
    icon,
    role,
  }: {
    title: string;
    description?: string;
    icon?: React.ReactNode;
    role?: React.AriaRole;
  }) => (
    <div data-testid="empty-state" role={role}>
      <span>{title}</span>
      {description && <span>{description}</span>}
      {icon}
    </div>
  ),
  Alert: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertTitle: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
  AlertDescription: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
  Button: ({
    children,
    ...rest
  }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...rest}>{children}</button>
  ),
  Popover: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverTrigger: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  PopoverContent: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  ColumnMappingOverlay: () => <div data-testid="column-mapping-overlay" />,
  substituteParams: (s: string) => s,
  getChartOptions: () => [],
}));

vi.mock("next/dynamic", () => ({
  default: () =>
    function DynamicStub() {
      return <div data-testid="dynamic-stub" />;
    },
}));

// Mock chart-renderer to avoid pulling chart deps
vi.mock("@/components/chart-renderer", () => ({
  ChartRenderer: ({ data }: { data?: unknown }) => (
    <div
      data-testid="chart-renderer"
      data-rows={Array.isArray(data) ? data.length : undefined}
    />
  ),
}));

// Mock hooks
const mockUseWidgetQuery = vi.fn();
vi.mock("@/hooks/use-widget-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-widget-query")>()),
  useWidgetQuery: (...args: unknown[]) => mockUseWidgetQuery(...args),
}));

vi.mock("@/hooks/use-click-action", () => ({
  useClickAction: () => ({
    handleChartClick: vi.fn(),
    hasClickAction: false,
    clickableColumns: [],
  }),
}));

vi.mock("@/stores/parameter-store", () => ({
  useParameterStore: Object.assign(
    (sel: (s: Record<string, unknown>) => unknown) =>
      sel({ parameters: {}, optionalNames: new Map() }),
    { getState: () => ({ optionalNames: new Map() }) },
  ),
  useParameterValues: () => ({}),
}));

vi.mock("@/lib/query/resolve-cache-options", () => ({
  resolveWidgetCacheOptions: () => ({ staleTime: 0, gcTime: undefined }),
}));

vi.mock("@/lib/widget/card-utils", () => ({
  extractColumnNames: () => [],
  resolveStylingConfig: () => undefined,
}));

vi.mock("@/lib/widget/scroll-to-widget", () => ({
  scrollAndHighlight: () => false,
}));

// `chart-helpers` registers *lightweight stub* plugins when the full plugin
// modules haven't loaded, and a stub carries no `validate` — so without this
// the validation path is unreachable from jsdom and #1400 could not be tested
// at this layer at all. Attach the real bar validator; importing the plugin
// module itself would drag ECharts into jsdom for no benefit.
/** Records every argument the host hands to a plugin transform (#1584). */
const transformCalls = vi.hoisted(() => [] as unknown[]);

vi.mock("@/lib/plugin/chart-helpers", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/plugin/chart-helpers")
  >("@/lib/plugin/chart-helpers");
  const { validateBarData } = await vi.importActual<
    typeof import("@/plugins/bar/transform")
  >("@/plugins/bar/transform");
  return {
    ...actual,
    getChartConfig: (type: string) => {
      const config = actual.getChartConfig(type);
      if (!config) return config;
      const transform = (data: unknown, ...rest: unknown[]) => {
        transformCalls.push(data);
        return (config.transform as (...a: unknown[]) => unknown)(
          data,
          ...rest,
        );
      };
      return {
        ...config,
        transform,
        ...(config.transformWithMapping
          ? {
              transformWithMapping: (data: unknown, ...rest: unknown[]) => {
                transformCalls.push(data);
                return (
                  config.transformWithMapping as (...a: unknown[]) => unknown
                )(data, ...rest);
              },
            }
          : {}),
        ...(type === "bar" ? { validate: validateBarData } : {}),
      };
    },
  };
});

/* ---------- import under test ---------- */
import { CardContainer } from "../card-container";
import type { DashboardWidget } from "@/lib/db/schema";
import {
  ClientQueueTimeoutError,
  ConnectorUnavailableError,
} from "@/lib/api/api-client";
import { hintForConnectionErrorCode } from "@/lib/connector/connection-error-classifier";
import { useConnectionStatusStore } from "@/stores/connection-status-store";
import type { ParameterSourceMap } from "@/lib/parameter/collect-parameter-names";

// Every describe below renders widgets on "conn-1". The store is a module
// singleton, so a #1678 test that flags conn-1 would otherwise turn a later
// test's expected state into "Connector unavailable" — only in the orders
// shuffle happens to pick (seed 1789047212035 reproduces it).
beforeEach(() => useConnectionStatusStore.getState().reset());

/**
 * #1678 — a dead connector used to be indistinguishable from an unset
 * parameter: the seed query failed silently, the parameter never arrived,
 * and every dependent widget said "Waiting for parameters…" forever. These
 * pin the two new arms and the one that must NOT change.
 */
describe("CardContainer — connector unavailable (#1678)", () => {
  const idleWaitingForParam = () =>
    mockUseWidgetQuery.mockReturnValue({
      isPending: true,
      fetchStatus: "idle",
      isError: false,
      data: undefined,
      missingParams: ["region"],
    });
  const paramWidget = (over: Partial<DashboardWidget> = {}) =>
    makeWidget({
      connectionId: "conn-1",
      query: "MATCH (n) WHERE n.region = $param_region RETURN n",
      ...over,
    });
  /** `region` is set by a selector whose seed query runs on conn-a. */
  const regionFromConnA: ParameterSourceMap = {
    region: [
      {
        widgetId: "sel",
        widgetTitle: "Region",
        pageId: "p1",
        pageTitle: "Main",
        connectionId: "conn-a",
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("names the connector, not the parameter, when a sibling has flagged the connection", () => {
    useConnectionStatusStore
      .getState()
      .setStatus("conn-1", "error", hintForConnectionErrorCode("network"));
    idleWaitingForParam();

    render(<CardContainer widget={paramWidget()} />);

    expect(screen.getByText("Connector unavailable")).toBeDefined();
    expect(
      screen.getByText(hintForConnectionErrorCode("network")),
    ).toBeDefined();
    expect(screen.queryByText(/Waiting for |to see this\./)).toBeNull();
  });

  it("still renders the waiting state for a genuinely unset parameter", () => {
    idleWaitingForParam();

    render(<CardContainer widget={paramWidget()} />);

    expect(screen.getByText("Waiting for Region")).toBeDefined();
    expect(screen.getByText("Region")).toBeDefined();
    expect(screen.queryByText("Connector unavailable")).toBeNull();
  });

  it.each([
    ["date-range", "from", "to", "Pick a range above to see this.", ""],
    // A click action setting the bounds too does not take the selector away.
    ["date-range", "from", "to", "Pick a range above to see this.", "click"],
    ["date-relative", "from", "to", "Pick a range above to see this.", ""],
    ["number-range", "min", "max", "Pick a range above to see this.", ""],
    // A `period_from` beside a plain `period` selector is its own parameter.
    ["select", "from", "to", "Waiting for Grange from and Grange to", ""],
  ])(
    "names a %s selector once for its companions (#2799)",
    (parameterType, lo, hi, text, alsoSetBy) => {
      const clicked =
        alsoSetBy === "click" ? [regionFromConnA.region[0]] : undefined;
      mockUseWidgetQuery.mockReturnValue({
        isPending: true,
        fetchStatus: "idle",
        isError: false,
        data: undefined,
        missingParams: [`grange_${lo}`, `grange_${hi}`],
      });
      render(
        <CardContainer
          widget={paramWidget()}
          parameterSourceMap={{
            ...(clicked && { [`grange_${lo}`]: clicked }),
            ...(clicked && { [`grange_${hi}`]: clicked }),
            grange: [
              {
                ...regionFromConnA.region[0],
                label: "Range",
                selector: {
                  chartOptions: { parameterType },
                  position: [0, 0, 0],
                },
              },
            ],
          }}
        />,
      );

      expect(screen.getByText(text)).toBeDefined();
      expect(screen.queryAllByText("Range")).toHaveLength(
        parameterType === "select" ? 0 : 1,
      );
    },
  );

  it("names a range's selector for a companion in the loading line's title (#2799)", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: true,
      fetchStatus: "fetching",
      isError: false,
      data: undefined,
      missingParams: [],
      stop: vi.fn(),
    });
    const widget = paramWidget();
    render(
      <CardContainer
        widget={{ ...widget, settings: { title: "Since $param_grange_from" } }}
        parameterSourceMap={{
          grange: [
            {
              ...regionFromConnA.region[0],
              label: "Range",
              selector: {
                chartOptions: { parameterType: "date-range" },
                position: [0, 0, 0],
              },
            },
          ],
        }}
      />,
    );

    expect(document.body.innerHTML).toContain("Since [Range]");
  });

  it("ignores a flag on a different connection", () => {
    useConnectionStatusStore.getState().setStatus("other", "error", "nope");
    idleWaitingForParam();

    render(<CardContainer widget={paramWidget()} />);

    expect(screen.getByText("Waiting for Region")).toBeDefined();
  });

  // The parameter's source can live on a connection other than the
  // widget's own. A healthy widget fed by a selector on a dead connector is
  // exactly the "parameter not chosen" vs "parameter source is broken"
  // ambiguity the issue asked to remove.
  it("names the connector behind the parameter when the widget's own connection is fine", () => {
    useConnectionStatusStore
      .getState()
      .setStatus("conn-a", "error", hintForConnectionErrorCode("auth_failed"));
    idleWaitingForParam();

    render(
      <CardContainer
        widget={paramWidget({ connectionId: "conn-b" })}
        parameterSourceMap={regionFromConnA}
      />,
    );

    expect(screen.getByText("Connector unavailable")).toBeDefined();
    expect(
      screen.getByText(hintForConnectionErrorCode("auth_failed")),
    ).toBeDefined();
    expect(screen.queryByText(/Waiting for |to see this\./)).toBeNull();
  });

  it("still waits when the flagged connection is neither its own nor the parameter's source", () => {
    useConnectionStatusStore.getState().setStatus("conn-x", "error", "nope");
    idleWaitingForParam();

    render(
      <CardContainer
        widget={paramWidget({ connectionId: "conn-b" })}
        parameterSourceMap={regionFromConnA}
      />,
    );

    expect(screen.getByText("Pick a region above to see this.")).toBeDefined();
    expect(screen.queryByText("Connector unavailable")).toBeNull();
  });

  // Above maxPerUser the overflow widgets get a 503 from the scheduler, and
  // shouldRetryWidgetQuery refuses the retry once the connection is flagged.
  // The card must then say what its siblings say, not "Server timed out".
  it("names the connector, not the queue, when a queue timeout lands on a connection a sibling has flagged", () => {
    useConnectionStatusStore
      .getState()
      .setStatus("conn-1", "error", hintForConnectionErrorCode("network"));
    const refetch = vi.fn();
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: true,
      error: new ClientQueueTimeoutError("queued", 5000),
      data: undefined,
      missingParams: [],
      refetch,
    });

    render(<CardContainer widget={makeWidget()} />);

    expect(screen.getByText("Connector unavailable")).toBeDefined();
    expect(
      screen.getByText(hintForConnectionErrorCode("network")),
    ).toBeDefined();
    expect(screen.queryByText("Server timed out")).toBeNull();
    screen.getByRole("button", { name: "Retry" }).click();
    expect(refetch).toHaveBeenCalled();
  });

  // #1888 — a widget still in flight on a connection a sibling has already
  // found dead kept its skeleton, so one dashboard said "unavailable" and
  // "loading" about the same connector at once.
  it("names the connector instead of a skeleton while its own query is still in flight on a flagged connection (#1888)", () => {
    useConnectionStatusStore
      .getState()
      .setStatus("conn-1", "error", hintForConnectionErrorCode("network"));
    mockUseWidgetQuery.mockReturnValue({
      isPending: true,
      fetchStatus: "fetching",
      isError: false,
      data: undefined,
      missingParams: [],
    });

    const { container } = render(
      <CardContainer widget={makeWidget({ connectionId: "conn-1" })} />,
    );

    expect(screen.getByText("Connector unavailable")).toBeDefined();
    expect(container.querySelector('[data-loading="true"]')).toBeNull();
  });

  // #1888 — the boxed alert overflowed a KPI-sized card and the hint was cut
  // mid-sentence. It is clamped now, so the whole text has to stay reachable.
  it("keeps the whole hint reachable when the card is too small to show it (#1888)", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: true,
      error: new ConnectorUnavailableError("nope", "network"),
      data: undefined,
      missingParams: [],
      refetch: vi.fn(),
    });

    render(<CardContainer widget={makeWidget()} />);

    const hint = hintForConnectionErrorCode("network");
    const alert = screen.getByRole("alert");
    expect(alert.getAttribute("title")).toBe(hint);
    expect(alert.textContent).toContain("Connector unavailable");
  });

  it("shows the hint and a working Retry on ConnectorUnavailableError; hides the driver text from viewers", () => {
    const refetch = vi.fn();
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: true,
      error: new ConnectorUnavailableError(
        "timeout exceeded when trying to connect",
        "network",
      ),
      data: undefined,
      missingParams: [],
      refetch,
    });

    render(<CardContainer widget={makeWidget()} />);

    expect(screen.getByText("Connector unavailable")).toBeDefined();
    expect(
      screen.getByText(hintForConnectionErrorCode("network")),
    ).toBeDefined();
    expect(screen.queryByText("Query Failed")).toBeNull();
    expect(screen.queryByText(/timeout exceeded/)).toBeNull();
    screen.getByRole("button", { name: "Retry" }).click();
    expect(refetch).toHaveBeenCalled();
  });

  it("adds the driver message for editors, who can fix the connection", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: true,
      error: new ConnectorUnavailableError(
        "The client is unauthorized due to authentication failure.",
        "auth_failed",
      ),
      data: undefined,
      missingParams: [],
      refetch: vi.fn(),
    });

    render(<CardContainer widget={makeWidget()} isEditMode />);

    expect(
      screen.getByText(hintForConnectionErrorCode("auth_failed")),
    ).toBeDefined();
    expect(screen.getByText(/authentication failure/)).toBeDefined();
  });
});

/** Helper to create a minimal widget. */
function makeWidget(overrides: Partial<DashboardWidget> = {}): DashboardWidget {
  return {
    id: "w1",
    chartType: "bar",
    connectionId: "conn-1",
    query: "MATCH (n) RETURN n.name AS name, count(*) AS value",
    ...overrides,
  };
}

describe("CardContainer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The #1678 block flags conn-1 in this module-level store; without a
    // reset, shuffled order leaks "Connector unavailable" into these cases.
    useConnectionStatusStore.getState().reset();
    // A settled, empty query by default: tests that render without setting
    // one (the parameter-select cases) otherwise read whatever an earlier
    // test left, or undefined when shuffled first.
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: false,
      data: null,
      missingParams: [],
    });
  });

  // ----- Missing connection -----

  it('shows "No connection configured" when connectionId is empty', () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: true,
      fetchStatus: "idle",
      isError: false,
      data: undefined,
      missingParams: [],
    });

    render(<CardContainer widget={makeWidget({ connectionId: "" })} />);

    expect(screen.getByText("No connection configured")).toBeDefined();
    expect(
      screen.getByText(
        "Select a connection in the widget settings to start querying data.",
      ),
    ).toBeDefined();
    // Should NOT show "Waiting for parameters"
    expect(screen.queryByText(/Waiting for |to see this\./)).toBeNull();
  });

  // ----- Missing query -----

  it('shows "No query configured" when query is empty', () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: true,
      fetchStatus: "idle",
      isError: false,
      data: undefined,
      missingParams: [],
    });

    render(
      <CardContainer
        widget={makeWidget({ connectionId: "conn-1", query: "" })}
      />,
    );

    expect(screen.getByText("No query configured")).toBeDefined();
    expect(
      screen.getByText("Add a query in the widget settings."),
    ).toBeDefined();
    expect(screen.queryByText(/Waiting for |to see this\./)).toBeNull();
  });

  // ----- Missing parameters -----

  it("names the unresolved parameter, not a raw token, when connectionId and query are set (#2214)", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: true,
      fetchStatus: "idle",
      isError: false,
      data: undefined,
      missingParams: ["region"],
    });

    render(
      <CardContainer
        widget={makeWidget({
          connectionId: "conn-1",
          query: "MATCH (n) WHERE n.region = $param_region RETURN n",
        })}
      />,
    );

    expect(screen.getByText("Waiting for Region")).toBeDefined();
    // Parameter badge shows the name in words, never the raw token (#2214)
    expect(screen.getByText("Region")).toBeDefined();
    expect(document.body.textContent).not.toContain("$param_");
  });

  it("tells the reader to pick the one missing parameter a dashboard widget sets (#2214)", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: true,
      fetchStatus: "idle",
      isError: false,
      data: undefined,
      missingParams: ["gallery_region"],
    });

    const { container } = render(
      <CardContainer
        widget={makeWidget({
          connectionId: "conn-1",
          query: "MATCH (n) WHERE n.r = $param_gallery_region RETURN n",
        })}
        parameterSourceMap={{
          gallery_region: [
            {
              widgetId: "sel",
              widgetTitle: "Region",
              pageId: "p1",
              pageTitle: "Main",
              connectionId: "conn-a",
            },
          ],
        }}
      />,
    );

    expect(
      screen.getByText("Pick a gallery region above to see this."),
    ).toBeDefined();
    expect(container.textContent).not.toContain("$param_");
  });

  it("names several missing parameters neutrally (#2214)", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: true,
      fetchStatus: "idle",
      isError: false,
      data: undefined,
      missingParams: ["gallery_region", "year"],
    });

    const { container } = render(
      <CardContainer
        widget={makeWidget({
          connectionId: "conn-1",
          query: "RETURN $param_gallery_region, $param_year",
        })}
      />,
    );

    expect(
      screen.getByText("Waiting for Gallery region and Year"),
    ).toBeDefined();
    expect(container.textContent).not.toContain("$param_");
  });

  // ----- Loading state (query actively fetching) -----

  it("shows loading skeleton when query is actively fetching", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: true,
      fetchStatus: "fetching",
      isError: false,
      data: undefined,
      missingParams: [],
    });

    render(<CardContainer widget={makeWidget()} />);

    // Should render skeleton loaders (data-loading=true container)
    const skeletons = screen.getAllByTestId("skeleton");
    expect(skeletons.length).toBeGreaterThan(0);
  });

  // ----- Error state -----

  it("hides the raw driver error from viewers; shows a generic message + working Retry (#1050)", () => {
    const refetch = vi.fn();
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: true,
      error: new Error(
        "Invalid input 'INVALID': expected 'CREATE', 'LOAD CSV'…",
      ),
      data: undefined,
      missingParams: [],
      refetch,
    });

    // Default render = view mode (isEditMode falsy) — e.g. a reader on someone
    // else's dashboard.
    render(<CardContainer widget={makeWidget()} />);

    expect(screen.getByText("Query Failed")).toBeDefined();
    expect(screen.getByText(/couldn.t load its data/i)).toBeDefined();
    // The raw driver string and the query text must NOT be in the DOM.
    expect(screen.queryByText(/Invalid input 'INVALID'/)).toBeNull();
    expect(screen.queryByText(/MATCH \(n\) RETURN/)).toBeNull();
    // Retry re-runs the query.
    screen.getByRole("button", { name: "Retry" }).click();
    expect(refetch).toHaveBeenCalled();
  });

  it("shows the raw driver error + query to editors who can fix it (#1050)", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: true,
      error: new Error("Connection refused"),
      data: undefined,
      missingParams: [],
    });

    render(<CardContainer widget={makeWidget()} isEditMode />);

    expect(screen.getByText("Query Failed")).toBeDefined();
    expect(screen.getByText("Connection refused")).toBeDefined();
    // The query text is shown to help debugging.
    expect(screen.getByText(/MATCH \(n\) RETURN n.name AS name/)).toBeDefined();
  });

  it("shows soft 'Server busy' state with Retry button on QueueFullError", async () => {
    const { QueueFullError } = await import("@/lib/api/api-client");
    const refetch = vi.fn();
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: true,
      error: new QueueFullError("busy", 2000),
      data: undefined,
      missingParams: [],
      refetch,
    });

    render(<CardContainer widget={makeWidget()} />);

    expect(screen.getByText("Server busy")).toBeDefined();
    expect(
      screen.getByText(/server is handling too many queries/i),
    ).toBeDefined();
    expect(screen.queryByText("Query Failed")).toBeNull();
    screen.getByRole("button", { name: /retry/i }).click();
    expect(refetch).toHaveBeenCalled();
  });

  it("shows 'Server timed out' state with Retry button on ClientQueueTimeoutError", async () => {
    const { ClientQueueTimeoutError } = await import("@/lib/api/api-client");
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: true,
      error: new ClientQueueTimeoutError("timeout", 5000, true),
      data: undefined,
      missingParams: [],
      refetch: vi.fn(),
    });

    render(<CardContainer widget={makeWidget()} />);

    expect(screen.getByText("Server timed out")).toBeDefined();
    expect(screen.getByText(/waited too long in the queue/i)).toBeDefined();
    expect(screen.queryByText("Query Failed")).toBeNull();
  });

  it.each([
    [30, "The query timed out after 30 s."],
    [undefined, "The query timed out."],
  ])(
    "says the query timed out and offers Retry (%s s, #2781)",
    async (seconds, sentence) => {
      const { QueryTimeoutError } = await import("@/lib/api/api-client");
      const refetch = vi.fn();
      mockUseWidgetQuery.mockReturnValue({
        isPending: false,
        fetchStatus: "idle",
        isError: true,
        error: new QueryTimeoutError("canceling statement", seconds),
        data: undefined,
        missingParams: [],
        refetch,
      });

      render(<CardContainer widget={makeWidget()} />);

      expect(screen.getByText(sentence)).toBeDefined();
      expect(screen.queryByText(/queue/i)).toBeNull();
      expect(screen.queryByText("Query Failed")).toBeNull();
      screen.getByRole("button", { name: /retry/i }).click();
      expect(refetch).toHaveBeenCalled();
    },
  );

  it("does not blame the queue for a connector's transient 503 (#2781)", async () => {
    const { ClientQueueTimeoutError } = await import("@/lib/api/api-client");
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: true,
      error: new ClientQueueTimeoutError("connection was reset", 3000),
      data: undefined,
      missingParams: [],
      refetch: vi.fn(),
    });

    render(<CardContainer widget={makeWidget()} />);

    expect(screen.getByText("Query did not complete")).toBeDefined();
    expect(screen.queryByText(/queue/i)).toBeNull();
  });

  // ----- Successful render -----

  it("renders chart when query returns data", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: false,
      data: {
        data: [{ name: "Alice", value: 10 }],
        resultId: "r1",
      },
      missingParams: [],
    });

    render(<CardContainer widget={makeWidget()} />);

    expect(screen.getByTestId("chart-renderer")).toBeDefined();
  });

  // #2137: a chart its connection can't feed says so, and never runs its query.
  it.each([
    ["form", { supportsWrite: false }],
    ["graph", { supportsGraphData: false }],
  ])(
    "shows a %s on a connection that can't feed it as incompatible",
    (chartType, connector) => {
      mockUseWidgetQuery.mockReturnValue({
        isPending: false,
        fetchStatus: "idle",
        isError: false,
        data: { data: [{ name: "Alice", value: 10 }], resultId: "r1" },
        missingParams: [],
      });

      render(
        <CardContainer
          widget={makeWidget({ chartType })}
          connector={connector}
        />,
      );

      expect(screen.getByText("Incompatible connection")).toBeDefined();
      expect(screen.queryByTestId("chart-renderer")).toBeNull();
      expect(mockUseWidgetQuery).toHaveBeenLastCalledWith(
        null,
        expect.anything(),
      );
    },
  );

  // ----- Priority: connectionId check comes before parameter check -----

  it("prioritises missing connection message over missing parameters", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: true,
      fetchStatus: "idle",
      isError: false,
      data: undefined,
      missingParams: ["region"],
    });

    render(
      <CardContainer
        widget={makeWidget({
          connectionId: "",
          query: "MATCH (n) WHERE n.region = $param_region RETURN n",
        })}
      />,
    );

    // Connection message should win over parameter message
    expect(screen.getByText("No connection configured")).toBeDefined();
    expect(screen.queryByText(/Waiting for |to see this\./)).toBeNull();
  });

  // ----- Manual run overlay -----

  it("shows manual run overlay when manualRun is enabled and query has not been run", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: true,
      fetchStatus: "idle",
      isError: false,
      data: undefined,
      missingParams: [],
    });

    render(
      <CardContainer
        widget={makeWidget({
          settings: { chartOptions: { manualRun: true } },
        })}
      />,
    );

    expect(screen.getByTestId("manual-run-overlay")).toBeDefined();
    expect(screen.getByText("Query execution is paused.")).toBeDefined();
    expect(screen.getByRole("button", { name: /run query/i })).toBeDefined();
  });

  it("a manual-run widget stays run after its page is unmounted and back (#1475)", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: true,
      fetchStatus: "idle",
      isError: false,
      data: undefined,
      missingParams: [],
    });
    const widget = makeWidget({
      id: "manual-remount",
      settings: { chartOptions: { manualRun: true } },
    });

    const first = render(<CardContainer widget={widget} />);
    fireEvent.click(screen.getByRole("button", { name: /run query/i }));
    first.unmount();
    render(<CardContainer widget={widget} />);

    expect(screen.queryByTestId("manual-run-overlay")).toBeNull();
  });

  // ----- No data state -----

  it('shows "No data" when query returns null data', () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: false,
      data: null,
      missingParams: [],
    });

    render(<CardContainer widget={makeWidget()} />);

    expect(screen.getByText("No data")).toBeDefined();
  });

  // ----- Empty rows (#1584) -----

  describe("zero rows", () => {
    it('shows "No data" when the query returns an empty row array', () => {
      mockUseWidgetQuery.mockReturnValue({
        isPending: false,
        fetchStatus: "idle",
        isError: false,
        data: { data: [], columns: [] },
        missingParams: [],
      });

      render(<CardContainer widget={makeWidget()} />);

      expect(screen.getByText("No data")).toBeDefined();
      expect(screen.queryByTestId("chart-renderer")).toBeNull();
    });

    it.each([
      [
        "the widget's own message",
        "Nothing to show here yet.",
        "Nothing to show here yet.",
      ],
      ["trimmed", "  Nothing yet  ", "Nothing yet"],
      ["blank falls back", "   ", "No data"],
      ["empty falls back", "", "No data"],
      ["non-string falls back", 42, "No data"],
    ])("empty result, emptyMessage: %s (#2335)", (_n, emptyMessage, title) => {
      mockUseWidgetQuery.mockReturnValue({
        isPending: false,
        fetchStatus: "idle",
        isError: false,
        data: { data: [], columns: [] },
        missingParams: [],
      });

      render(
        <CardContainer
          widget={makeWidget({ settings: { chartOptions: { emptyMessage } } })}
        />,
      );

      expect(screen.getByRole("status").textContent).toContain(title);
      // A custom message replaces the generic sentence; the generic title
      // and sentence stay together when it falls back.
      expect(
        screen.queryByText("No data returned from the query.") === null,
      ).toBe(title !== "No data");
    });

    it('shows "No data" when the editor preview has no rows', () => {
      mockUseWidgetQuery.mockReturnValue({
        isPending: false,
        fetchStatus: "idle",
        isError: false,
        data: null,
        missingParams: [],
      });

      render(<CardContainer widget={makeWidget()} previewData={[]} />);

      expect(screen.getByText("No data")).toBeDefined();
      expect(screen.queryByTestId("chart-renderer")).toBeNull();
    });

    it("never hands the plugin transform an empty array", () => {
      transformCalls.length = 0;
      mockUseWidgetQuery.mockReturnValue({
        isPending: false,
        fetchStatus: "idle",
        isError: false,
        data: { data: [], columns: [] },
        missingParams: [],
      });

      render(<CardContainer widget={makeWidget()} />);
      render(<CardContainer widget={makeWidget()} previewData={[]} />);

      expect(transformCalls).toEqual([]);
    });

    it("renders every row of a widget saved with legacy settings.transforms (#2423)", () => {
      mockUseWidgetQuery.mockReturnValue({
        isPending: false,
        fetchStatus: "idle",
        isError: false,
        data: {
          data: [
            { name: "a", value: 1 },
            { name: "b", value: 2 },
          ],
          columns: ["name", "value"],
        },
        missingParams: [],
      });

      render(
        <CardContainer
          widget={makeWidget({
            settings: { transforms: [{ type: "limit", count: 1 }] },
          })}
        />,
      );

      expect(
        screen.getByTestId("chart-renderer").getAttribute("data-rows"),
      ).toBe("2");
    });

    it("announces the empty state to assistive technology", () => {
      mockUseWidgetQuery.mockReturnValue({
        isPending: false,
        fetchStatus: "idle",
        isError: false,
        data: { data: [], columns: [] },
        missingParams: [],
      });

      render(<CardContainer widget={makeWidget()} />);

      // The canvas "No data" title the ECharts charts paint is invisible to a
      // screen reader; this state has to be real DOM in a live region.
      expect(screen.getByRole("status")).toBeDefined();
    });

    it("still renders a content widget that never had rows", () => {
      mockUseWidgetQuery.mockReturnValue({
        isPending: false,
        fetchStatus: "idle",
        isError: false,
        data: null,
        missingParams: [],
      });

      render(
        <CardContainer
          widget={makeWidget({ chartType: "markdown" })}
          previewData={[]}
        />,
      );

      expect(screen.queryByText("No data")).toBeNull();
    });
  });

  // ----- Parameter-select widget (no query) -----

  it("renders chart directly for parameter-select widgets without querying", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: false,
      data: null,
      missingParams: [],
    });

    render(
      <CardContainer
        widget={makeWidget({ chartType: "bar", connectionId: "conn-1" })}
        previewData={[{ name: "A", value: 1 }]}
      />,
    );

    expect(screen.getByTestId("chart-renderer")).toBeDefined();
  });

  it.each([
    ["a titled selector is named after its title", " Region ", "Region"],
    ["an untitled selector keeps its own label", undefined, null],
  ])("%s (#2232)", (_n, title, label) => {
    render(
      <CardContainer
        widget={makeWidget({
          chartType: "parameter-select",
          settings: title === undefined ? {} : { title },
        })}
      />,
    );
    const scope = screen.queryByTestId("param-label-scope");
    expect(scope?.getAttribute("data-label") ?? null).toBe(label);
    expect(screen.getByTestId("chart-renderer")).toBeDefined();
  });

  it("names the scope after the interpolated title, never a $param_ token (#2232)", () => {
    render(
      <CardContainer
        widget={makeWidget({
          chartType: "parameter-select",
          settings: { title: "Revenue in $param_gallery_region" },
        })}
        parameterSourceMap={{
          gallery_region: [
            {
              widgetId: "sel",
              widgetTitle: "Region",
              pageId: "p1",
              pageTitle: "Main",
              connectionId: "c",
              label: "Region",
            },
          ],
        }}
      />,
    );
    expect(
      screen.getByTestId("param-label-scope").getAttribute("data-label"),
    ).toBe("Revenue in [Region]");
  });

  it("hands a cascading child its parent's name on the page (#2232)", () => {
    render(
      <CardContainer
        widget={makeWidget({
          chartType: "parameter-select",
          settings: {
            title: "Movie",
            chartOptions: { parentParameterName: "test_director" },
          },
        })}
        parameterSourceMap={{
          test_director: [
            {
              widgetId: "d",
              widgetTitle: "Director",
              pageId: "p1",
              pageTitle: "Main",
              connectionId: "c",
              label: "Director",
            },
          ],
        }}
      />,
    );
    expect(
      screen.getByTestId("param-label-scope").getAttribute("data-parent-label"),
    ).toBe("Director");
  });

  it("says where a source on another page is, not 'above' (#2232)", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: true,
      fetchStatus: "idle",
      isError: false,
      data: undefined,
      missingParams: ["gallery_region"],
    });
    render(
      <CardContainer
        widget={makeWidget({
          connectionId: "conn-1",
          query: "RETURN $param_gallery_region",
        })}
        currentPageId="p2"
        parameterSourceMap={{
          gallery_region: [
            {
              widgetId: "sel",
              widgetTitle: "Region",
              pageId: "p1",
              pageTitle: "Overview",
              connectionId: "conn-a",
            },
          ],
        }}
      />,
    );
    expect(
      screen.getByText("Pick a gallery region on Overview to see this."),
    ).toBeDefined();
  });

  // ----- Truncation warning -----

  it("shows truncation warning with the dynamic rowLimit when data is truncated", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: false,
      data: {
        data: [{ name: "Alice", value: 10 }],
        resultId: "r1",
        truncated: true,
        rowLimit: 5000,
      },
      missingParams: [],
    });

    render(<CardContainer widget={makeWidget()} />);

    expect(screen.getByText(/Showing first 5,000 rows/)).toBeDefined();
  });

  it("reflects a custom per-connection rowLimit in the truncation warning", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: false,
      data: {
        data: [{ name: "Alice", value: 10 }],
        resultId: "r1",
        truncated: true,
        rowLimit: 25000,
      },
      missingParams: [],
    });

    render(<CardContainer widget={makeWidget()} />);

    expect(screen.getByText(/Showing first 25,000 rows/)).toBeDefined();
  });

  it("does not show truncation warning when data is not truncated", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: false,
      data: {
        data: [{ name: "Alice", value: 10 }],
        resultId: "r1",
        truncated: false,
        rowLimit: 5000,
      },
      missingParams: [],
    });

    render(<CardContainer widget={makeWidget()} />);

    expect(screen.queryByText(/Showing first .* rows/)).toBeNull();
  });

  it("shows no truncation warning over the editor preview, whose 25-row cap always truncates (#1896)", () => {
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: false,
      data: { data: [], resultId: "r1", truncated: true, rowLimit: 25 },
      missingParams: [],
    });

    render(
      <CardContainer
        widget={makeWidget({ chartType: "bar", connectionId: "conn-1" })}
        previewData={[{ name: "A", value: 1 }]}
      />,
    );

    expect(screen.getByTestId("chart-renderer")).toBeDefined();
    expect(screen.queryByText(/Showing first .* rows/)).toBeNull();
  });

  // ----- Long-format rejection (#1400) -----

  describe("long-format results (#1400)", () => {
    const longFormat = [
      { category: "Apparel", series: "delivered", revenue: 100 },
      { category: "Apparel", series: "shipped", revenue: 50 },
      { category: "Home", series: "delivered", revenue: 80 },
    ];

    it("renders an explicit error state instead of a silently wrong chart", () => {
      mockUseWidgetQuery.mockReturnValue({
        isPending: false,
        fetchStatus: "idle",
        isError: false,
        data: { data: longFormat, resultId: "r1" },
        missingParams: [],
      });

      render(<CardContainer widget={makeWidget({ chartType: "bar" })} />);

      expect(screen.queryByTestId("chart-renderer")).toBeNull();
      expect(screen.getByText("Incompatible data format")).toBeDefined();
    });

    it("names the offending column in the error", () => {
      mockUseWidgetQuery.mockReturnValue({
        isPending: false,
        fetchStatus: "idle",
        isError: false,
        data: { data: longFormat, resultId: "r1" },
        missingParams: [],
      });

      render(<CardContainer widget={makeWidget({ chartType: "bar" })} />);

      expect(screen.getByText(/"series"/)).toBeDefined();
    });

    it("still renders the chart for the wide-format equivalent", () => {
      mockUseWidgetQuery.mockReturnValue({
        isPending: false,
        fetchStatus: "idle",
        isError: false,
        data: {
          data: [
            { category: "Apparel", delivered: 100, shipped: 50 },
            { category: "Home", delivered: 80, shipped: 20 },
          ],
          resultId: "r1",
        },
        missingParams: [],
      });

      render(<CardContainer widget={makeWidget({ chartType: "bar" })} />);

      expect(screen.getByTestId("chart-renderer")).toBeDefined();
    });
  });
});

// #2224 - the skeleton says what it loads, in a polite live region.
describe("CardContainer - loading line (#2224)", () => {
  const loading = () =>
    mockUseWidgetQuery.mockReturnValue({
      isPending: true,
      fetchStatus: "fetching",
      isError: false,
      data: undefined,
      missingParams: [],
    });

  it.each([
    [
      "a titled widget",
      { title: "Top 10 Movies by Cast Size" },
      "Loading Top 10 Movies by Cast Size…",
    ],
    ["an untitled widget", {}, "Loading this widget…"],
    ["a whitespace title", { title: "   " }, "Loading this widget…"],
    [
      "a $param_ title",
      { title: "Films in $param_region" },
      "Loading Films in [Region]…",
    ],
  ])("%s", (_name, settings, expected) => {
    loading();
    render(<CardContainer widget={makeWidget({ settings })} />);
    expect(screen.getByRole("status")).toHaveTextContent(expected);
  });

  it("marks its content busy while the query loads, and not once it has settled", () => {
    loading();
    const { container, rerender } = render(
      <CardContainer widget={makeWidget({})} />,
    );
    expect(
      container.querySelector("[data-loading='true'] > [aria-busy]"),
    ).toHaveAttribute("aria-busy", "true");
    mockUseWidgetQuery.mockReturnValue({
      isPending: false,
      fetchStatus: "idle",
      isError: false,
      data: { data: [], fields: [] },
      missingParams: [],
    });
    rerender(<CardContainer widget={makeWidget({})} />);
    expect(container.querySelector("[aria-busy]")).toBeNull();
  });
});

describe("CardContainer - Stop on a slow card (#2446)", () => {
  const loading = (over: Record<string, unknown> = {}) => ({
    isPending: true,
    fetchStatus: "fetching",
    isError: false,
    data: undefined,
    missingParams: [],
    stopped: false,
    stop: vi.fn(),
    refetch: vi.fn(),
    ...over,
  });

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("offers no Stop before 5 s and a Stop after, which calls the hook's stop", () => {
    const state = loading();
    mockUseWidgetQuery.mockReturnValue(state);
    render(<CardContainer widget={makeWidget()} />);

    act(() => vi.advanceTimersByTime(4999));
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();

    act(() => vi.advanceTimersByTime(1));
    const stop = screen.getByRole("button", { name: "Stop" });
    // one row: text left, Stop right (the approved mock)
    expect(stop.parentElement).toBe(screen.getByText(/^Loading/).parentElement);
    expect(stop.parentElement?.className).toContain("justify-between");
    fireEvent.click(stop);
    expect(state.stop).toHaveBeenCalledTimes(1);
  });

  it("shows the stopped state with Run again, which refetches", () => {
    const state = loading({ fetchStatus: "idle", stopped: true });
    mockUseWidgetQuery.mockReturnValue(state);
    render(<CardContainer widget={makeWidget()} />);

    expect(screen.getByText("Stopped")).toBeDefined();
    expect(screen.getByTestId("stopped-icon").getAttribute("class")).toContain(
      "lucide-circle-stop",
    );
    expect(
      screen.getByText("The query was stopped before it finished."),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    expect(state.refetch).toHaveBeenCalledTimes(1);
  });
});
