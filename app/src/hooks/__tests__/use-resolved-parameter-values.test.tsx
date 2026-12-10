import { describe, it, expect, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { useParameterStore } from "@/stores/parameter-store";
import {
  extractReferencedParams,
  useResolvedParameterValues,
} from "../use-widget-query";

describe("useResolvedParameterValues (#2628)", () => {
  afterEach(() => useParameterStore.getState().setOptionalNames(new Map()));

  it("hands the editor an optional empty parameter as null, so its preview binds it", () => {
    useParameterStore.getState().clearAll();
    useParameterStore.getState().setOptionalNames(new Map([["hotel", "All"]]));
    const { result } = renderHook(() => useResolvedParameterValues());
    expect(extractReferencedParams("x = $param_hotel", result.current)).toEqual(
      { param_hotel: null },
    );
  });
});
