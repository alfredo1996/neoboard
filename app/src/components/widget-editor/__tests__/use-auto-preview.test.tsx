import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useAutoPreview } from "../use-auto-preview";
import { useWidgetEditorStore } from "@/stores/widget-editor-store";

// ── Mocks ──────────────────────────────────────────────────────────────────

vi.mock("@/hooks/use-widget-query", () => ({
  extractReferencedParams: vi.fn(
    (_q: string, allParams: Record<string, unknown>) => {
      // Simple mock: return params that match $param_<name> in query
      const result: Record<string, unknown> = {};
      const regex = /\$param_(\w+)/g;
      let match;
      while ((match = regex.exec(_q)) !== null) {
        const name = match[1];
        if (name in allParams) {
          result["param_" + name] = allParams[name];
        }
      }
      return result;
    },
  ),
  // Mirrors the real helper: a query is ready unless it references a
  // $param_<name> that is missing/empty in allParams (#1055).
  allReferencedParamsReady: vi.fn(
    (q: string, allParams: Record<string, unknown>) => {
      const regex = /\$param_(\w+)/g;
      let match;
      while ((match = regex.exec(q)) !== null) {
        const v = allParams[match[1]];
        if (
          v === undefined ||
          v === null ||
          v === "" ||
          (Array.isArray(v) && v.length === 0)
        ) {
          return false;
        }
      }
      return true;
    },
  ),
}));

// ── Helpers ────────────────────────────────────────────────────────────────

function createDefaults(
  overrides: Partial<Parameters<typeof useAutoPreview>[0]> = {},
) {
  return {
    open: true,
    mode: "edit" as const,
    connectionId: "conn-1",
    query: "MATCH (n) RETURN n",
    chartType: "bar",
    allParamValues: {},
    initialPreviewData: undefined,
    previewQuery: { mutate: vi.fn() },
    buildWidgetForSave: vi.fn(() => ({
      id: "w1",
      chartType: "bar",
      connectionId: "conn-1",
      query: "MATCH (n) RETURN n",
    })),
    onSave: vi.fn(),
    onOpenChange: vi.fn(),
    ...overrides,
  };
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe("useAutoPreview", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // ── handlePreview ────────────────────────────────────────────────

  describe("handlePreview", () => {
    it("sends the raw query text and rowLimit 25 (#1896)", () => {
      const opts = createDefaults();
      const { result } = renderHook(() => useAutoPreview(opts));

      act(() => {
        result.current.handlePreview();
      });

      expect(opts.previewQuery.mutate).toHaveBeenCalledWith({
        connectionId: "conn-1",
        query: "MATCH (n) RETURN n",
        params: undefined,
        rowLimit: 25,
      });
    });

    it.each([
      "SELECT * FROM orders;",
      "MATCH (n) RETURN n LIMIT 1000",
      "  SELECT 1 -- trailing comment\n",
    ])("never alters the query text: %j (#1896)", (query) => {
      const opts = createDefaults({ query });
      const { result } = renderHook(() => useAutoPreview(opts));

      act(() => {
        result.current.handlePreview();
      });

      expect(opts.previewQuery.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ query, rowLimit: 25 }),
      );
    });

    it("makes no request while no connection is selected (#1896)", () => {
      const opts = createDefaults({ connectionId: "", mode: "add" });
      const { result, rerender } = renderHook(
        (props) => useAutoPreview(props),
        { initialProps: opts },
      );

      act(() => {
        result.current.handlePreview();
        vi.advanceTimersByTime(1_000);
      });
      rerender({ ...opts, query: "SELECT 1" });
      act(() => {
        vi.advanceTimersByTime(1_000);
      });

      expect(opts.previewQuery.mutate).not.toHaveBeenCalled();
    });

    it("extracts referenced params when query contains $param_ tokens", () => {
      const opts = createDefaults({
        query: "MATCH (n) WHERE n.id = $param_myId RETURN n",
        allParamValues: { myId: 42 },
      });
      const { result } = renderHook(() => useAutoPreview(opts));

      act(() => {
        result.current.handlePreview();
      });

      expect(opts.previewQuery.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          params: { param_myId: 42 },
        }),
      );
    });

    it("does not mutate when connectionId is empty", () => {
      const opts = createDefaults({ connectionId: "" });
      const { result } = renderHook(() => useAutoPreview(opts));

      act(() => {
        result.current.handlePreview();
      });

      expect(opts.previewQuery.mutate).not.toHaveBeenCalled();
    });

    it("does not mutate when query is whitespace-only", () => {
      const opts = createDefaults({ query: "   " });
      const { result } = renderHook(() => useAutoPreview(opts));

      act(() => {
        result.current.handlePreview();
      });

      expect(opts.previewQuery.mutate).not.toHaveBeenCalled();
    });
  });

  // ── Auto-preview on open ─────────────────────────────────────────

  describe("auto-preview on open", () => {
    it("triggers preview after delay when dialog opens in edit mode", () => {
      const opts = createDefaults({ mode: "edit" });
      renderHook(() => useAutoPreview(opts));

      // delay for edit mode is 50ms
      act(() => {
        vi.advanceTimersByTime(50);
      });

      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(1);
    });

    it("uses longer delay for add mode", () => {
      const opts = createDefaults({ mode: "add" });
      renderHook(() => useAutoPreview(opts));

      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(opts.previewQuery.mutate).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(1);
    });

    it("skips auto-preview when initialPreviewData is provided", () => {
      const opts = createDefaults({
        initialPreviewData: { data: [], resultId: "r1" },
      });
      renderHook(() => useAutoPreview(opts));

      act(() => {
        vi.advanceTimersByTime(1000);
      });

      expect(opts.previewQuery.mutate).not.toHaveBeenCalled();
    });

    it("still runs the preview when the query is edited after opening with cached data (#1809)", () => {
      const opts = createDefaults({
        mode: "edit",
        initialPreviewData: { data: [], resultId: "r1" },
      });
      const { rerender } = renderHook((props) => useAutoPreview(props), {
        initialProps: opts,
      });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(opts.previewQuery.mutate).not.toHaveBeenCalled();

      rerender({ ...opts, query: "MATCH (m) RETURN m" });
      act(() => {
        vi.advanceTimersByTime(800);
      });

      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(1);
    });

    it("does not re-run when the editor loads the opened widget's query over the last one (#1809)", () => {
      // The store still holds the last edited widget's query for the first
      // open render, then loads the opened widget's: that is not an edit.
      const closed = createDefaults({
        open: false,
        query: "MATCH (a) RETURN a",
      });
      const { rerender } = renderHook((props) => useAutoPreview(props), {
        initialProps: closed,
      });
      const opened = {
        ...closed,
        open: true,
        initialPreviewData: { data: [], resultId: "r1" },
        initialPreviewQuery: "MATCH (b) RETURN b",
      };
      rerender(opened);
      rerender({ ...opened, query: "MATCH (b) RETURN b" });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(closed.previewQuery.mutate).not.toHaveBeenCalled();

      // A real edit runs, and so does going back to the loaded query after it.
      rerender({ ...opened, query: "MATCH (c) RETURN c" });
      act(() => {
        vi.advanceTimersByTime(800);
      });
      expect(closed.previewQuery.mutate).toHaveBeenCalledTimes(1);
      rerender({ ...opened, query: "MATCH (b) RETURN b" });
      act(() => {
        vi.advanceTimersByTime(800);
      });
      expect(closed.previewQuery.mutate).toHaveBeenCalledTimes(2);
    });

    it("skips auto-preview when dialog is closed", () => {
      const opts = createDefaults({ open: false });
      renderHook(() => useAutoPreview(opts));

      act(() => {
        vi.advanceTimersByTime(1000);
      });

      expect(opts.previewQuery.mutate).not.toHaveBeenCalled();
    });

    it("skips auto-preview when connectionId is empty", () => {
      const opts = createDefaults({ connectionId: "" });
      renderHook(() => useAutoPreview(opts));

      act(() => {
        vi.advanceTimersByTime(1000);
      });

      expect(opts.previewQuery.mutate).not.toHaveBeenCalled();
    });

    it("skips auto-preview when query is empty", () => {
      const opts = createDefaults({ query: "" });
      renderHook(() => useAutoPreview(opts));

      act(() => {
        vi.advanceTimersByTime(1000);
      });

      expect(opts.previewQuery.mutate).not.toHaveBeenCalled();
    });

    it("does not re-trigger on re-render once auto-preview has fired", () => {
      const opts = createDefaults({ mode: "edit" });
      const { rerender } = renderHook(() => useAutoPreview(opts));

      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(1);

      rerender();
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      // Still only 1 call from auto-preview (the debounced query-change effect
      // won't fire because prevQueryRef === query)
      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(1);
    });
  });

  // ── Query change debounce ────────────────────────────────────────

  describe("query-change debounce", () => {
    it("re-runs preview 800ms after query changes", () => {
      const opts = createDefaults({ mode: "edit" });
      const { rerender } = renderHook((props) => useAutoPreview(props), {
        initialProps: opts,
      });

      // auto-preview fires first
      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(1);

      // change query
      const updated = { ...opts, query: "MATCH (m) RETURN m" };
      rerender(updated);

      act(() => {
        vi.advanceTimersByTime(500);
      });
      // not yet — debounce is 800ms
      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(1);

      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(2);
    });
  });

  // ── Per-card database (#1813) ────────────────────────────────────

  describe("per-card database (#1813)", () => {
    const keydown = () =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          metaKey: true,
          shiftKey: true,
        }),
      );

    it("sends the database on the open auto-run", () => {
      const opts = createDefaults({ database: "other" });
      renderHook(() => useAutoPreview(opts));
      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(opts.previewQuery.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ database: "other" }),
      );
    });

    it("sends the database on the debounced query-change run", () => {
      const opts = createDefaults({ database: "other" });
      const { rerender } = renderHook((p) => useAutoPreview(p), {
        initialProps: opts,
      });
      act(() => {
        vi.advanceTimersByTime(50);
      });
      rerender({ ...opts, query: "MATCH (m) RETURN m" });
      act(() => {
        vi.advanceTimersByTime(800);
      });
      expect(opts.previewQuery.mutate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          query: "MATCH (m) RETURN m",
          database: "other",
        }),
      );
    });

    it("sends the database on handlePreview", () => {
      const opts = createDefaults({ database: "other" });
      const { result } = renderHook(() => useAutoPreview(opts));
      act(() => {
        result.current.handlePreview();
      });
      expect(opts.previewQuery.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ database: "other" }),
      );
    });

    it("sends the database on run-and-save", () => {
      const opts = createDefaults({ database: "other" });
      renderHook(() => useAutoPreview(opts));
      act(() => {
        vi.advanceTimersByTime(50);
      });
      vi.mocked(opts.previewQuery.mutate).mockClear();
      act(keydown);
      expect(opts.previewQuery.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ database: "other" }),
        expect.anything(),
      );
    });

    it("sends no database key for an empty database", () => {
      const opts = createDefaults({ database: "" });
      const { result } = renderHook(() => useAutoPreview(opts));
      act(() => {
        result.current.handlePreview();
      });
      const [input] = vi.mocked(opts.previewQuery.mutate).mock.calls[0];
      expect("database" in input && input.database !== undefined).toBe(false);
    });

    const shown = { data: [], resultId: "r1" };

    it("re-runs when the user picks another database over a shown result", () => {
      const opts = createDefaults({
        database: "a",
        initialPreviewData: shown,
        initialPreviewDatabase: "a",
      });
      const { rerender } = renderHook((p) => useAutoPreview(p), {
        initialProps: opts,
      });
      rerender({ ...opts, database: "b" });
      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(opts.previewQuery.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ database: "b" }),
      );
    });

    it("does not re-run when the editor loads the opened widget's database over a shown result", () => {
      const opts = createDefaults({
        database: "",
        initialPreviewData: shown,
        initialPreviewDatabase: "a",
      });
      const { rerender } = renderHook((p) => useAutoPreview(p), {
        initialProps: opts,
      });
      rerender({ ...opts, database: "a" });
      act(() => {
        vi.advanceTimersByTime(900);
      });
      expect(opts.previewQuery.mutate).not.toHaveBeenCalled();
    });

    it("re-runs when the database changes while open", () => {
      const opts = createDefaults({ database: "a" });
      const { rerender } = renderHook((p) => useAutoPreview(p), {
        initialProps: opts,
      });
      act(() => {
        vi.advanceTimersByTime(50);
      });
      rerender({ ...opts, database: "b" });
      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(2);
      expect(opts.previewQuery.mutate).toHaveBeenLastCalledWith(
        expect.objectContaining({ database: "b" }),
      );
    });
  });

  // ── Duplicate auto-runs (#1762) ──────────────────────────────────
  //
  // The preview is a mutation: a run empties its data until the result lands,
  // and the Data section unmounts its controls while it is empty. An auto-run
  // of the query that just ran re-opened that window for nothing.

  describe("duplicate auto-runs (#1762)", () => {
    function typeQuery() {
      const opts = createDefaults({ mode: "add", query: "" });
      const hook = renderHook((props) => useAutoPreview(props), {
        initialProps: opts,
      });
      // One change, as a paste or the E2E editor dispatch produces.
      hook.rerender({ ...opts, query: "MATCH (n) RETURN n" });
      return { opts, ...hook };
    }

    it("a manual Run leaves no auto-run of the same query pending", () => {
      const { opts, result } = typeQuery();

      act(() => {
        result.current.handlePreview();
      });
      act(() => {
        vi.advanceTimersByTime(1_000);
      });

      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(1);
    });

    it("one query change auto-runs once, not once per timer", () => {
      const { opts } = typeQuery();

      act(() => {
        vi.advanceTimersByTime(1_000);
      });

      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(1);
    });

    it("a manual Run of the query that just ran still runs", () => {
      const { opts, result } = typeQuery();
      act(() => {
        vi.advanceTimersByTime(1_000);
      });

      act(() => {
        result.current.handlePreview();
      });

      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(2);
    });
  });

  // ── handleRunAndSave (CMD+Shift+Enter) ───────────────────────────

  describe("handleRunAndSave", () => {
    it("skips for markdown chart type", () => {
      const opts = createDefaults({ chartType: "markdown" });
      renderHook(() => useAutoPreview(opts));

      act(() => {
        const event = new KeyboardEvent("keydown", {
          key: "Enter",
          metaKey: true,
          shiftKey: true,
        });
        document.dispatchEvent(event);
        vi.advanceTimersByTime(100);
      });

      // mutate is called for auto-preview but NOT for run-and-save path
      // Since markdown doesn't need a connection, auto-preview fires normally.
      // The run-and-save should short-circuit before calling mutate with save callbacks.
      // We verify by checking onSave was never called.
      expect(opts.onSave).not.toHaveBeenCalled();
    });

    it("skips for iframe chart type", () => {
      const opts = createDefaults({ chartType: "iframe" });
      renderHook(() => useAutoPreview(opts));

      act(() => {
        const event = new KeyboardEvent("keydown", {
          key: "Enter",
          metaKey: true,
          shiftKey: true,
        });
        document.dispatchEvent(event);
        vi.advanceTimersByTime(100);
      });

      expect(opts.onSave).not.toHaveBeenCalled();
    });

    it("skips when query is empty", () => {
      const opts = createDefaults({ query: "   " });
      renderHook(() => useAutoPreview(opts));

      act(() => {
        const event = new KeyboardEvent("keydown", {
          key: "Enter",
          metaKey: true,
          shiftKey: true,
        });
        document.dispatchEvent(event);
        vi.advanceTimersByTime(100);
      });

      expect(opts.onSave).not.toHaveBeenCalled();
    });

    it("calls onSave and onOpenChange(false) on success", () => {
      const mutate = vi.fn();
      const opts = createDefaults({ previewQuery: { mutate } });
      renderHook(() => useAutoPreview(opts));

      // drain auto-preview
      act(() => {
        vi.advanceTimersByTime(50);
      });
      mutate.mockClear();

      // trigger CMD+Shift+Enter
      act(() => {
        const event = new KeyboardEvent("keydown", {
          key: "Enter",
          metaKey: true,
          shiftKey: true,
        });
        document.dispatchEvent(event);
      });

      expect(mutate).toHaveBeenCalledTimes(1);
      const [input, callbacks] = mutate.mock.calls[0];
      // Run-and-save is a preview run too: raw text, capped rows (#1896).
      expect(input).toEqual({
        connectionId: "conn-1",
        query: "MATCH (n) RETURN n",
        rowLimit: 25,
      });

      // simulate success
      act(() => {
        callbacks.onSuccess();
        vi.advanceTimersByTime(1500);
      });

      expect(opts.buildWidgetForSave).toHaveBeenCalled();
      expect(opts.onSave).toHaveBeenCalled();
      expect(opts.onOpenChange).toHaveBeenCalledWith(false);
    });

    // #2847: the chart type follows the result, so it must be applied to the
    // result that just arrived before the widget to save is built.
    it("hands the result over before building the widget to save", () => {
      const mutate = vi.fn();
      const onResult = vi.fn();
      const opts = createDefaults({ previewQuery: { mutate }, onResult });
      renderHook(() => useAutoPreview(opts));

      act(() => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            metaKey: true,
            shiftKey: true,
          }),
        );
      });
      act(() => {
        mutate.mock.calls[0][1].onSuccess({ data: [{ n: 1 }] });
      });

      expect(onResult).toHaveBeenCalledWith([{ n: 1 }]);
      expect(onResult.mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(opts.buildWidgetForSave).mock.invocationCallOrder[0],
      );
    });

    // #1912: the shortcut built its own input and forgot the parameters, so
    // every query with a $param_ token failed and nothing saved.
    describe("with query parameters (#1912)", () => {
      const PARAM_QUERY = "MATCH (n) WHERE n.id = $param_myId RETURN n";
      const pressRunAndSave = () =>
        act(() => {
          document.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              metaKey: true,
              shiftKey: true,
            }),
          );
        });

      it("sends the parameters the query references", () => {
        const mutate = vi.fn();
        const opts = createDefaults({
          query: PARAM_QUERY,
          allParamValues: { myId: 42 },
          previewQuery: { mutate },
        });
        renderHook(() => useAutoPreview(opts));
        act(() => {
          vi.advanceTimersByTime(50);
        });
        mutate.mockClear();

        pressRunAndSave();

        expect(mutate).toHaveBeenCalledTimes(1);
        expect(mutate.mock.calls[0][0]).toEqual({
          connectionId: "conn-1",
          query: PARAM_QUERY,
          params: { param_myId: 42 },
          rowLimit: 25,
        });
      });

      // Owner's call: the shortcut means "save only if it runs". It cannot
      // run yet, and the preview already says "Waiting for parameters…".
      it("does nothing while a referenced parameter is unset", () => {
        const mutate = vi.fn();
        const opts = createDefaults({
          query: PARAM_QUERY,
          allParamValues: {},
          previewQuery: { mutate },
        });
        const { result } = renderHook(() => useAutoPreview(opts));
        act(() => {
          vi.advanceTimersByTime(50);
        });

        pressRunAndSave();

        expect(mutate).not.toHaveBeenCalled();
        expect(result.current.saveStatus).toBe("idle");
        expect(opts.onSave).not.toHaveBeenCalled();
      });

      // Found by the #1912 E2E test, flaking: type, then press the shortcut
      // before the 800ms auto-preview fires. The preview's `mutate` came
      // second, and TanStack fires `mutate`'s callbacks only for the latest
      // call — so run-and-save never saved and stayed "saving" for good.
      it("is not superseded by the auto-preview of the query just typed", () => {
        const mutate = vi.fn();
        const opts = createDefaults({
          query: "MATCH (n) RETURN n",
          previewQuery: { mutate },
        });
        const { rerender } = renderHook((p) => useAutoPreview(p), {
          initialProps: opts,
        });
        act(() => {
          vi.advanceTimersByTime(50);
        });
        mutate.mockClear();

        // Typing: the auto-preview is now due in 800ms.
        rerender({ ...opts, query: "MATCH (n) RETURN n LIMIT 5" });
        act(() => {
          vi.advanceTimersByTime(200);
        });
        pressRunAndSave();
        act(() => {
          vi.advanceTimersByTime(800);
        });

        expect(mutate).toHaveBeenCalledTimes(1);
        expect(mutate.mock.calls[0][1]).toHaveProperty("onSuccess");
      });

      // CodeRabbit on #1912: the same, with a *different* query — typed after
      // the shortcut was pressed. No preview may overtake a pending save.
      it("is not superseded by a preview of what is typed after it", () => {
        const mutate = vi.fn();
        const opts = createDefaults({
          query: "MATCH (n) RETURN n",
          previewQuery: { mutate },
        });
        const { result, rerender } = renderHook((p) => useAutoPreview(p), {
          initialProps: opts,
        });
        act(() => {
          vi.advanceTimersByTime(50);
        });
        mutate.mockClear();

        pressRunAndSave();
        rerender({ ...opts, query: "MATCH (n) RETURN n LIMIT 1" });
        act(() => {
          vi.advanceTimersByTime(800);
        });
        // …and a manual Run while it is pending is held too.
        act(() => {
          result.current.handlePreview();
        });

        expect(mutate).toHaveBeenCalledTimes(1);
      });

      it("lets previews run again once the save has settled", () => {
        const mutate = vi.fn();
        const opts = createDefaults({
          query: "MATCH (n) RETURN n",
          previewQuery: { mutate },
        });
        const { result } = renderHook(() => useAutoPreview(opts));
        act(() => {
          vi.advanceTimersByTime(50);
        });
        mutate.mockClear();

        pressRunAndSave();
        act(() => {
          mutate.mock.calls[0][1].onError();
        });
        act(() => {
          result.current.handlePreview();
        });

        expect(mutate).toHaveBeenCalledTimes(2);
      });

      // CodeRabbit, second pass: a preview held back during a save that then
      // fails must still run, or the preview shows the old query's result
      // next to the new query in the editor.
      it("runs the held-back preview of what was typed once a failed save settles", () => {
        const mutate = vi.fn();
        const opts = createDefaults({
          query: "MATCH (n) RETURN n",
          previewQuery: { mutate },
        });
        const { rerender } = renderHook((p) => useAutoPreview(p), {
          initialProps: opts,
        });
        act(() => {
          vi.advanceTimersByTime(50);
        });
        mutate.mockClear();

        pressRunAndSave();
        rerender({ ...opts, query: "MATCH (n) RETURN n LIMIT 1" });
        act(() => {
          vi.advanceTimersByTime(800);
        });
        act(() => {
          mutate.mock.calls[0][1].onError();
        });

        expect(mutate).toHaveBeenCalledTimes(2);
        expect(mutate.mock.calls[1][0].query).toBe(
          "MATCH (n) RETURN n LIMIT 1",
        );
      });

      it("does not re-run the query whose save just failed", () => {
        const mutate = vi.fn();
        const opts = createDefaults({
          query: "MATCH (n) RETURN n",
          previewQuery: { mutate },
        });
        const { rerender } = renderHook((p) => useAutoPreview(p), {
          initialProps: opts,
        });
        act(() => {
          vi.advanceTimersByTime(50);
        });
        mutate.mockClear();

        // Typed, then saved before its preview ran: the last *preview* is of
        // the old query, so only the save's own run says this one was sent.
        rerender({ ...opts, query: "MATCH (n) RETURN n LIMIT 1" });
        pressRunAndSave();
        act(() => {
          mutate.mock.calls[0][1].onError();
        });
        act(() => {
          vi.advanceTimersByTime(800);
        });

        // Its failure is already on screen; running it again adds nothing.
        expect(mutate).toHaveBeenCalledTimes(1);
      });

      // CodeRabbit, third pass: the owner's rule is "save only if it runs".
      // A query edited while the save ran is not the one that ran.
      it("does not save a query edited while its run was pending", () => {
        const mutate = vi.fn();
        const opts = createDefaults({
          query: "MATCH (n) RETURN n",
          previewQuery: { mutate },
        });
        const { result, rerender } = renderHook((p) => useAutoPreview(p), {
          initialProps: opts,
        });
        act(() => {
          vi.advanceTimersByTime(50);
        });
        mutate.mockClear();

        pressRunAndSave();
        rerender({ ...opts, query: "MATCH (n) RETURN n LIMIT 1" });
        act(() => {
          mutate.mock.calls[0][1].onSuccess();
        });

        expect(opts.onSave).not.toHaveBeenCalled();
        expect(opts.onOpenChange).not.toHaveBeenCalled();
        expect(result.current.saveStatus).toBe("idle");
        // …and the edited query gets its preview instead.
        expect(mutate).toHaveBeenCalledTimes(2);
        expect(mutate.mock.calls[1][0].query).toBe(
          "MATCH (n) RETURN n LIMIT 1",
        );
      });

      // The two paths share one input builder, so they cannot drift again.
      it("runs exactly what the preview runs", () => {
        const mutate = vi.fn();
        const opts = createDefaults({
          query: PARAM_QUERY,
          allParamValues: { myId: 7 },
          previewQuery: { mutate },
        });
        const { result } = renderHook(() => useAutoPreview(opts));
        act(() => {
          vi.advanceTimersByTime(50);
        });
        mutate.mockClear();

        act(() => {
          result.current.handlePreview();
        });
        pressRunAndSave();

        expect(mutate).toHaveBeenCalledTimes(2);
        expect(mutate.mock.calls[1][0]).toEqual(mutate.mock.calls[0][0]);
      });
    });

    it("resets saveStatus to idle on error", () => {
      const mutate = vi.fn();
      const opts = createDefaults({ previewQuery: { mutate } });
      const { result } = renderHook(() => useAutoPreview(opts));

      act(() => {
        vi.advanceTimersByTime(50);
      });
      mutate.mockClear();

      // trigger
      act(() => {
        const event = new KeyboardEvent("keydown", {
          key: "Enter",
          metaKey: true,
          shiftKey: true,
        });
        document.dispatchEvent(event);
      });

      expect(result.current.saveStatus).toBe("saving");

      const [, callbacks] = mutate.mock.calls[0];
      act(() => {
        callbacks.onError();
      });

      expect(result.current.saveStatus).toBe("idle");
    });

    it("responds to ctrlKey instead of metaKey", () => {
      const mutate = vi.fn();
      const opts = createDefaults({ previewQuery: { mutate } });
      renderHook(() => useAutoPreview(opts));

      act(() => {
        vi.advanceTimersByTime(50);
      });
      mutate.mockClear();

      act(() => {
        const event = new KeyboardEvent("keydown", {
          key: "Enter",
          ctrlKey: true,
          shiftKey: true,
        });
        document.dispatchEvent(event);
      });

      expect(mutate).toHaveBeenCalledTimes(1);
    });

    it("does not register keyboard shortcut when dialog is closed", () => {
      const mutate = vi.fn();
      const opts = createDefaults({ open: false, previewQuery: { mutate } });
      renderHook(() => useAutoPreview(opts));

      act(() => {
        const event = new KeyboardEvent("keydown", {
          key: "Enter",
          metaKey: true,
          shiftKey: true,
        });
        document.dispatchEvent(event);
      });

      // No calls at all (no auto-preview, no run-and-save)
      expect(mutate).not.toHaveBeenCalled();
    });
  });

  // ── saveStatus lifecycle ─────────────────────────────────────────

  describe("saveStatus", () => {
    it("returns idle initially", () => {
      const opts = createDefaults();
      const { result } = renderHook(() => useAutoPreview(opts));
      expect(result.current.saveStatus).toBe("idle");
    });

    it("transitions saving -> saved -> idle after success", () => {
      const mutate = vi.fn();
      const opts = createDefaults({ previewQuery: { mutate } });
      const { result } = renderHook(() => useAutoPreview(opts));

      act(() => {
        vi.advanceTimersByTime(50);
      });
      mutate.mockClear();

      act(() => {
        const event = new KeyboardEvent("keydown", {
          key: "Enter",
          metaKey: true,
          shiftKey: true,
        });
        document.dispatchEvent(event);
      });

      expect(result.current.saveStatus).toBe("saving");

      const [, callbacks] = mutate.mock.calls[0];
      act(() => {
        callbacks.onSuccess();
      });
      expect(result.current.saveStatus).toBe("saved");

      act(() => {
        vi.advanceTimersByTime(1500);
      });
      expect(result.current.saveStatus).toBe("idle");
    });
  });

  // ── Cleanup on close ─────────────────────────────────────────────

  describe("cleanup on close", () => {
    it("resets autoPreviewTriggered when dialog closes", () => {
      const opts = createDefaults({ mode: "edit" });
      const { rerender } = renderHook((props) => useAutoPreview(props), {
        initialProps: opts,
      });

      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(1);

      // close
      rerender({ ...opts, open: false });

      // re-open => should trigger auto-preview again
      (opts.previewQuery.mutate as ReturnType<typeof vi.fn>).mockClear();
      rerender({ ...opts, open: true });

      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(1);
    });
  });

  // ── Describe output never runs by itself (#2418, AC1) ────────────

  describe("unrun Describe output", () => {
    const WRITTEN = "MATCH (m:Movie) RETURN m.released";
    const described = (extra = {}) =>
      createDefaults({ mode: "add", query: WRITTEN, ...extra });
    beforeEach(() => {
      useWidgetEditorStore.getState().resetForAdd();
      useWidgetEditorStore.setState({ describeUnrun: WRITTEN });
    });

    it("skips the add-mode first run", () => {
      const opts = described();
      renderHook(() => useAutoPreview(opts));
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(opts.previewQuery.mutate).not.toHaveBeenCalled();
    });

    it("skips the debounced run on the written text", () => {
      const opts = described({ query: "" });
      const { rerender } = renderHook((p) => useAutoPreview(p), {
        initialProps: opts,
      });
      rerender({ ...opts, query: WRITTEN });
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(opts.previewQuery.mutate).not.toHaveBeenCalled();
    });

    it("skips the re-run on a database change", () => {
      const opts = described({ mode: "edit", database: "a" });
      const { rerender } = renderHook((p) => useAutoPreview(p), {
        initialProps: opts,
      });
      rerender({ ...opts, database: "b" });
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(opts.previewQuery.mutate).not.toHaveBeenCalled();
    });

    it("runs on the user's Run, and again automatically after it", () => {
      const opts = described({ mode: "edit", database: "a" });
      const { result, rerender } = renderHook((p) => useAutoPreview(p), {
        initialProps: opts,
      });
      act(() => result.current.handlePreview());
      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(1);
      expect(useWidgetEditorStore.getState().describeUnrun).toBeNull();
      rerender({ ...opts, database: "b" });
      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(2);
    });

    it("previews a hand edit of the written text as usual", () => {
      const opts = described({ mode: "edit" });
      const { rerender } = renderHook((p) => useAutoPreview(p), {
        initialProps: opts,
      });
      rerender({ ...opts, query: WRITTEN + " LIMIT 5" });
      act(() => {
        vi.advanceTimersByTime(800);
      });
      expect(opts.previewQuery.mutate).toHaveBeenCalledTimes(1);
    });
  });
});

describe("useAutoPreview and the chat's own run (#2845)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not run again what the chat has run, and runs it on the user's Run", () => {
    const mutate = vi.fn();
    const opts = createDefaults({
      mode: "add",
      query: "",
      previewQuery: { mutate },
    });
    const { result, rerender } = renderHook((o) => useAutoPreview(o), {
      initialProps: opts,
    });
    const input = result.current.buildRunInput("RETURN 1");
    expect(input).toMatchObject({ query: "RETURN 1", rowLimit: 25 });
    act(() => result.current.adoptRun(input!));
    rerender({ ...opts, query: "RETURN 1" });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(mutate).not.toHaveBeenCalled();
    act(() => result.current.handlePreview());
    expect(mutate).toHaveBeenCalledTimes(1);
  });
});
