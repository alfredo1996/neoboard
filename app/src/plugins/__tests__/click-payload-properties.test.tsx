import { describe, it, expect, vi } from "vitest";
import { render, renderHook } from "@testing-library/react";
import type { MapMarker } from "@neoboard/components";
import { useEChartsClick } from "../utils";
import { mapPlugin } from "../map/component";
import { transformToMapData } from "../map/transform";

// The plugin's only dynamic child is the map: stand in for it and click.
let clickMarker: ((m: MapMarker) => void) | undefined;
vi.mock("next/dynamic", () => ({
  default: () =>
    function MapStub(props: { onMarkerClick?: (m: MapMarker) => void }) {
      clickMarker = props.onMarkerClick;
      return null;
    },
}));

/** #2783 — a marker click sent id, label, lat and lng and dropped the row. */
describe("map marker click payload (#2783)", () => {
  function clickFirst(rows: Record<string, unknown>[]) {
    const onChartClick = vi.fn();
    const Map = mapPlugin.component;
    const markers = transformToMapData(rows) as MapMarker[];
    render(<Map data={markers} settings={{}} onChartClick={onChartClick} />);
    clickMarker?.(markers[0]);
    return onChartClick.mock.calls[0][0] as Record<string, unknown>;
  }

  it("carries the row's own columns beside the marker's fields", () => {
    const row = { name: "Rome", city: "Roma", latitude: "41.9", lng: 12.5 };
    expect(clickFirst([row])).toMatchObject({
      name: "Rome",
      city: "Roma",
      id: "0",
      label: "Rome",
      lat: 41.9,
    });
  });

  it("lets a column called id or label win, and keeps lat a number", () => {
    const row = { name: "Rome", id: "it-1", label: "Capital", lat: "41.9" };
    expect(clickFirst([{ ...row, lng: "12.5" }])).toMatchObject({
      id: "it-1",
      label: "Capital",
      lat: 41.9,
      lng: 12.5,
    });
  });
});

/**
 * #1589 — the click-action editor offers every raw query column as a Source
 * Field, but the payload was built from the transformed item alone, so a
 * column the transform dropped resolved to `undefined` and
 * `resolve-click-action.ts:78` discarded the action in silence.
 */
describe("useEChartsClick raw-row passthrough (#1589)", () => {
  const event = {
    name: "Design",
    value: 1,
    seriesName: "s",
    dataIndex: 0,
  } as Parameters<NonNullable<ReturnType<typeof useEChartsClick>>>[0];

  function payloadFor(item: Record<string, unknown>) {
    const onChartClick = vi.fn();
    const { result } = renderHook(() => useEChartsClick(onChartClick, [item]));
    result.current?.(event);
    return onChartClick.mock.calls[0][0] as Record<string, unknown>;
  }

  it("carries raw columns kept under properties into the payload", () => {
    const payload = payloadFor({
      task: "Design",
      start: 1,
      properties: { owner: "bob", region: "EU" },
    });
    expect(payload.owner).toBe("bob");
    expect(payload.region).toBe("EU");
  });

  it("lets a raw column win over the transformed field of the same name (#1597)", () => {
    // The editor offers raw columns by name, so `task` means the query column.
    const payload = payloadFor({
      task: "Design",
      properties: { task: "raw-untransformed" },
    });
    expect(payload.task).toBe("raw-untransformed");
  });

  it("never lets a raw column impersonate a click-resolution control key", () => {
    // resolve-click-action.ts:58,117,160 presence-test these to switch into the
    // table cell-click branch; a user column of that name would reroute the
    // click and then resolve to null.
    const payload = payloadFor({
      task: "Design",
      properties: { _clickedValue: "x", _clickedColumn: "y", owner: "bob" },
    });
    expect("_clickedValue" in payload).toBe(false);
    expect("_clickedColumn" in payload).toBe(false);
    expect(payload.owner).toBe("bob");
  });

  it("still works for an item with no properties", () => {
    const payload = payloadFor({ task: "Design", start: 1 });
    expect(payload.task).toBe("Design");
    expect(payload.dataIndex).toBe(0);
  });

  it("only strips the two real control keys, not every _clicked* column", () => {
    // _clickedValue and _clickedColumn are branch switches; a query column
    // named _clickedAt is ordinary data and must stay selectable.
    const payload = payloadFor({
      task: "Design",
      properties: { _clickedAt: "2026-01-01", _clickedValue: "x" },
    });
    expect(payload._clickedAt).toBe("2026-01-01");
    expect("_clickedValue" in payload).toBe(false);
  });

  it("lets a query column actually named `properties` through", () => {
    // The container must not shadow a user column of the same name.
    const payload = payloadFor({
      task: "Design",
      properties: { properties: "user-value", owner: "bob" },
    });
    expect(payload.properties).toBe("user-value");
    expect(payload.owner).toBe("bob");
  });
});
