import { StrictMode } from "react";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ParamSelector } from "@neoboard/components";
import { useParameterStore } from "@/stores/parameter-store";

const chartRenderer = vi.fn();
vi.mock("@/components/chart-renderer", () => ({
  ChartRenderer: (p: { settings: Record<string, unknown> }) => {
    chartRenderer(p);
    return (
      <div>
        the selector
        <ParamSelector
          parameterName="region"
          options={[{ label: "Europe", value: "EU" }]}
          value=""
          parentParameterName={p.settings.parentParameterName as string}
          parentValue="x"
          onChange={() => {}}
        />
      </div>
    );
  },
}));

import { filterSelectorEditor } from "../filter-selector-editor";

const selector = {
  widgetId: "w1",
  pageId: "pg1",
  connectionId: "conn",
  database: "db1",
  chartOptions: { parameterName: "region", parameterType: "select" } as Record<
    string,
    unknown
  >,
  label: undefined as string | undefined,
  parentLabel: undefined as string | undefined,
};

function renderEditor(over: Partial<typeof selector> = {}) {
  const onJump = vi.fn();
  const close = vi.fn();
  const closeAll = vi.fn();
  const editor = filterSelectorEditor({ ...selector, ...over }, onJump);
  render(<>{editor?.({ close, closeAll, label: "Region" })}</>);
  return { onJump, close, closeAll };
}

beforeEach(() => {
  // cmdk scrolls its active option into view; jsdom has no such method.
  Element.prototype.scrollIntoView = vi.fn();
  chartRenderer.mockClear();
  useParameterStore.getState().clearAll();
});

describe("filterSelectorEditor", () => {
  it("renders the source selector with its own settings, connection, database and id", () => {
    renderEditor();
    expect(screen.getByText("the selector")).toBeInTheDocument();
    expect(chartRenderer).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "parameter-select",
        settings: selector.chartOptions,
        meta: expect.objectContaining({
          connectionId: "conn",
          database: "db1",
          widgetId: "w1",
          savedWidgetId: "w1",
        }),
      }),
    );
  });

  it("shows the filter's name once, with Go to selector on the same row", () => {
    renderEditor();
    const row = screen.getByText("Region", { selector: "p" }).parentElement;
    expect(row).toContainElement(
      screen.getByRole("button", { name: "Go to selector" }),
    );
  });

  it("'Go to selector' closes everything and jumps with page and widget", () => {
    const { onJump, closeAll } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Go to selector" }));
    expect(closeAll).toHaveBeenCalledOnce();
    expect(onJump).toHaveBeenCalledWith("pg1", "w1");
  });

  it("stays open on mount, also under StrictMode, which runs effects twice", () => {
    const editor = filterSelectorEditor(selector, vi.fn());
    const close = vi.fn();
    render(
      <StrictMode>
        {editor?.({ close, closeAll: vi.fn(), label: "Region" })}
      </StrictMode>,
    );
    expect(screen.getByRole("option", { name: "Europe" })).toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
  });

  it("closes on a pick of a single select", () => {
    const { close } = renderEditor();
    fireEvent.click(screen.getByRole("option", { name: "Europe" }));
    expect(close).toHaveBeenCalledOnce();
  });

  it("does not close when the value changes without a pick", () => {
    const { close } = renderEditor();
    act(() => {
      useParameterStore
        .getState()
        .setParameter("region", "EU", "Region", "region", "select");
    });
    expect(close).not.toHaveBeenCalled();
  });

  it("names the parent as the card does", () => {
    renderEditor({
      label: "Country",
      parentLabel: "Parent area",
      chartOptions: {
        parameterName: "region",
        parameterType: "select",
        parentParameterName: "continent",
      },
    });
    expect(screen.getByText("Filtered by Parent area")).toBeInTheDocument();
  });
});
