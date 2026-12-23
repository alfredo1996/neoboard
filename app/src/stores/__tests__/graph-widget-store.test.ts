import { describe, it, expect, beforeEach } from "vitest";
import { useGraphWidgetStore } from "../graph-widget-store";

describe("useGraphWidgetStore", () => {
  beforeEach(() => {
    useGraphWidgetStore.setState({ states: {} });
  });

  it("initializes with empty states", () => {
    expect(useGraphWidgetStore.getState().states).toEqual({});
  });

  it("setState creates new widget state", () => {
    const positions = { n1: { x: 1, y: 2 } };
    useGraphWidgetStore.getState().setState("w1", { positions });
    expect(useGraphWidgetStore.getState().states["w1"].positions).toEqual(
      positions,
    );
  });

  it("setState partially merges into existing state", () => {
    useGraphWidgetStore.getState().setState("w1", {
      positions: { n1: { x: 1, y: 2 } },
      layout: "force",
    });
    // Update only layout, preserve the positions
    useGraphWidgetStore.getState().setState("w1", { layout: "hierarchical" });
    const state = useGraphWidgetStore.getState().states["w1"];
    expect(state.layout).toBe("hierarchical");
    expect(state.positions).toEqual({ n1: { x: 1, y: 2 } });
  });

  it("setState on new widget does not affect other widgets", () => {
    useGraphWidgetStore.getState().setState("w1", { resultId: "r1" });
    useGraphWidgetStore.getState().setState("w2", { resultId: "r2" });
    expect(useGraphWidgetStore.getState().states["w1"].resultId).toBe("r1");
    expect(useGraphWidgetStore.getState().states["w2"].resultId).toBe("r2");
  });

  it("setState updates resultId for stale detection", () => {
    useGraphWidgetStore
      .getState()
      .setState("w1", { layout: "circular", resultId: "abc123" });
    expect(useGraphWidgetStore.getState().states["w1"].resultId).toBe("abc123");

    useGraphWidgetStore.getState().setState("w1", { resultId: "def456" });
    expect(useGraphWidgetStore.getState().states["w1"].resultId).toBe("def456");
    expect(useGraphWidgetStore.getState().states["w1"].layout).toBe("circular");
  });

  it("setState handles captionMap", () => {
    useGraphWidgetStore.getState().setState("w1", {
      captionMap: { Person: "name", Movie: "title" },
    });
    expect(useGraphWidgetStore.getState().states["w1"].captionMap).toEqual({
      Person: "name",
      Movie: "title",
    });
  });
});
