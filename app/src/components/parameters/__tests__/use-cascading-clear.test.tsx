import { describe, it, expect, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import {
  useParameterStore,
  type ParameterSource,
} from "@/stores/parameter-store";
import type { DashboardLayoutV2 } from "@/lib/db/schema";
import { useCascadingClear } from "../use-cascading-clear";

const selector = (parameterName: string, parentParameterName?: string) => ({
  id: parameterName,
  chartType: "parameter-select",
  connectionId: "c1",
  query: "",
  settings: { chartOptions: { parameterName, parentParameterName } },
});

/** continent -> country -> city, one selector per page: none is ever mounted. */
const layout = {
  version: 2,
  pages: [
    selector("continent"),
    selector("country", "continent"),
    selector("city", "country"),
  ].map((w) => ({ id: w.id, title: w.id, widgets: [w], gridLayout: [] })),
} as unknown as DashboardLayoutV2;

const store = () => useParameterStore.getState();
const set = (
  name: string,
  value: unknown,
  sourceType: ParameterSource = "selector-widget",
) => store().setParameter(name, value, "S", name, "select", sourceType);
const names = () => Object.keys(store().parameters).sort();

function chain(sourceType?: ParameterSource) {
  set("continent", "Europe", sourceType);
  set("country", "IT", sourceType);
  set("city", "Rome", sourceType);
}

const mount = (ready = true) =>
  renderHook((r: boolean) => useCascadingClear(layout, r), {
    initialProps: ready,
  });

describe("useCascadingClear", () => {
  beforeEach(() => {
    store().setDefaultSeeds([]);
    store().clearAll();
  });

  it.each([
    ["changing", () => set("continent", "Asia"), ["continent"]],
    ["clearing", () => store().clearParameter("continent"), []],
    ["resetting", () => store().resetFilter("continent"), []],
    // A default rewritten as the typed value of its option is no change (#2097).
    ["retyping", () => set("country", 1), ["city", "continent", "country"]],
  ])("%s a parent clears only what hangs off a change", (_, act, left) => {
    chain();
    set("country", "1");
    set("city", "Rome");
    mount();
    act();
    expect(names()).toEqual(left);
  });

  it("keeps a child default when the parent moves to its own default (#1851)", () => {
    chain("default");
    mount();
    set("continent", "Asia", "default");
    expect(names()).toEqual(["city", "continent", "country"]);
  });

  it("clears nothing that was loaded before the dashboard was ready", () => {
    const { rerender } = mount(false);
    chain("url");
    rerender(true);
    expect(names()).toEqual(["city", "continent", "country"]);
  });
});
