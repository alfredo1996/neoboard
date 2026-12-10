import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useAutoPreview } from "../use-auto-preview";
import { useResolvedParameterValues } from "@/hooks/use-widget-query";
import { useParameterStore } from "@/stores/parameter-store";

// Real helpers, real store: the preview's gate reads what the editor hands it
// (#2628), so an optional unset parameter runs bound to null and a required
// one still waits.
const QUERY = "MATCH (h) WHERE $param_hotel IS NULL OR h.id = $param_hotel";

function preview() {
  const mutate = vi.fn();
  const { result } = renderHook(() => {
    const allParamValues = useResolvedParameterValues();
    return useAutoPreview({
      open: true,
      mode: "edit",
      connectionId: "conn-1",
      query: QUERY,
      chartType: "bar",
      allParamValues,
      initialPreviewData: undefined,
      previewQuery: { mutate },
      buildWidgetForSave: vi.fn(),
      onSave: vi.fn(),
      onOpenChange: vi.fn(),
    } as unknown as Parameters<typeof useAutoPreview>[0]);
  });
  act(() => result.current.handlePreview());
  return mutate;
}

describe("useAutoPreview with an optional parameter (#2628)", () => {
  afterEach(() => {
    useParameterStore.getState().setOptionalNames(new Map());
  });

  it("an optional unset parameter previews with param_hotel null", () => {
    useParameterStore.getState().setOptionalNames(new Map([["hotel", "All"]]));
    const mutate = preview();
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({ params: { param_hotel: null } }),
    );
  });

  it("a required unset parameter does not run the preview", () => {
    expect(preview()).not.toHaveBeenCalled();
  });
});
