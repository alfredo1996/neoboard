/**
 * #2798 — `isECharts` is the plugin's word that its card can be exported as an
 * image, and the export reads `[data-testid=base-chart]`. Single Value said so
 * while drawing plain HTML. Every plugin that says so is rendered here for real.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { render, screen } from "@testing-library/react";

// next/dynamic resolves to the real chart, so what renders is what ships.
vi.mock("next/dynamic", async () => {
  const React = await import("react");
  return {
    default: (load: () => Promise<{ default: React.ComponentType }>) => {
      const Lazy = React.lazy(load);
      return function Dynamic(props: object) {
        return (
          <React.Suspense fallback={null}>
            <Lazy {...props} />
          </React.Suspense>
        );
      };
    },
  };
});

// jsdom has no canvas.
vi.mock("echarts/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("echarts/core")>()),
  init: () => ({
    setOption: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    showLoading: vi.fn(),
    hideLoading: vi.fn(),
    dispatchAction: vi.fn(),
    getOption: () => ({}),
    getWidth: () => 400,
    getHeight: () => 300,
    getZr: () => ({ on: vi.fn(), off: vi.fn() }),
    isDisposed: () => false,
  }),
}));

import "@/plugins";
import { pluginRegistry } from "@/plugins/registry";

/** The least each chart draws from; an empty card has no chart to export. */
const SAMPLES: Record<string, unknown> = {
  bar: [{ label: "a", value: 1 }],
  line: [{ x: "a", y: 1 }],
  pie: [{ name: "a", value: 1 }],
  gauge: [{ name: "a", value: 1 }],
  sankey: {
    nodes: [{ name: "a" }, { name: "b" }],
    links: [{ source: "a", target: "b", value: 1 }],
  },
  sunburst: [{ name: "a", value: 1 }],
  radar: {
    indicators: [{ name: "a" }, { name: "b" }, { name: "c" }],
    series: [{ name: "s", values: [1, 2, 3] }],
  },
  gantt: [{ task: "a", start: 0, end: 1 }],
  choropleth: [{ name: "Italy", value: 1 }],
};

describe("a plugin that declares ECharts", () => {
  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });

  const declared = pluginRegistry
    .getAll()
    .filter((p) => p.capabilities.isECharts);

  it.each(declared.map((p) => [p.type, p] as const))(
    "%s renders a chart that can be exported",
    async (type, plugin) => {
      const Component = plugin.component;
      render(<Component data={SAMPLES[type] ?? 1} settings={{}} />);
      expect(await screen.findByTestId("base-chart")).toBeDefined();
    },
  );
});
