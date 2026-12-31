import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useWidgetEditorStore } from "@/stores/widget-editor-store";

const askChart = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-generate-query", () => ({
  askChart,
  DescribeError: class extends Error {
    constructor(
      message: string,
      readonly reason?: string,
    ) {
      super(message);
    }
  },
}));
const mutate = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-query-execution", () => ({
  useQueryExecution: () => ({ mutate, stop: vi.fn(), isPending: false }),
}));

import { DescribeError } from "@/hooks/use-generate-query";
import { useAskAi } from "../use-ask-ai";

const ANSWER = { chart: "table", query: "RETURN 1", says: "One.", terms: [] };
const adoptRun = vi.fn();

function hook(connectionId = "c1") {
  return renderHook(
    (id: string) =>
      useAskAi({
        open: true,
        connectionId: id,
        database: "",
        filters: ["year"],
        paramValues: {},
        feedable: ["table"],
        buildRunInput: (query) => ({ connectionId: id, query }),
        adoptRun,
      }),
    { initialProps: connectionId },
  );
}

const lastReply = () => useWidgetEditorStore.getState().chat.at(-1)?.reply;

beforeEach(() => {
  vi.clearAllMocks();
  useWidgetEditorStore.getState().resetForAdd();
  useWidgetEditorStore.getState().setQuery("RETURN 0");
});

describe("useAskAi (#2845)", () => {
  it("runs the answer's query and takes it into the editor", async () => {
    askChart.mockResolvedValue(ANSWER);
    mutate.mockImplementation((_i, o) => o.onSuccess({ data: [{ n: 1 }] }));
    const { result } = hook();
    await act(async () => result.current.ask("one"));
    expect(mutate.mock.calls[0][0]).toMatchObject({
      query: "RETURN 1",
      rowLimit: 1000,
    });
    expect(lastReply()).toMatchObject({ kind: "drawn", rows: 1 });
    expect(useWidgetEditorStore.getState().query).toBe("RETURN 1");
    expect(result.current.result?.data).toEqual([{ n: 1 }]);
  });

  it("changes nothing when the database refuses the query", async () => {
    askChart.mockResolvedValue(ANSWER);
    mutate.mockImplementation((_i, o) => o.onError(new Error("bad syntax")));
    const { result } = hook();
    await act(async () => result.current.ask("one"));
    expect(lastReply()).toMatchObject({
      kind: "refused",
      error: "bad syntax",
    });
    expect(useWidgetEditorStore.getState().query).toBe("RETURN 0");
    expect(result.current.result).toBeUndefined();
    expect(adoptRun).not.toHaveBeenCalled();
  });

  it("runs nothing while a filter in the query has no value", async () => {
    askChart.mockResolvedValue({ ...ANSWER, query: "RETURN $param_year" });
    const { result } = hook();
    await act(async () => result.current.ask("one"));
    expect(lastReply()).toMatchObject({ kind: "waiting", names: ["year"] });
    expect(mutate).not.toHaveBeenCalled();
  });

  it("changes nothing on a Cannot", async () => {
    askChart.mockResolvedValue({ cannot: "No such data." });
    const { result } = hook();
    await act(async () => result.current.ask("one"));
    expect(lastReply()).toEqual({ kind: "cannot", why: "No such data." });
    expect(useWidgetEditorStore.getState().query).toBe("RETURN 0");
  });

  it("disables the box for a Model too large, until the connection changes", async () => {
    askChart.mockRejectedValue(
      new DescribeError("Too large.", "model_too_large"),
    );
    const { result, rerender } = hook();
    await act(async () => result.current.ask("one"));
    expect(result.current.tooLarge).toBe("Too large.");
    expect(lastReply()).toEqual({ kind: "failed", message: "Too large." });
    rerender("c2");
    expect(result.current.tooLarge).toBeUndefined();
  });

  it("drops an answer that arrives after Stop, and Ask again sends the words anew", async () => {
    let answer: (v: unknown) => void = () => {};
    askChart.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const { result } = hook();
    act(() => result.current.ask("one"));
    act(() => result.current.stop());
    await act(async () => answer(ANSWER));
    expect(mutate).not.toHaveBeenCalled();
    expect(lastReply()).toEqual({ kind: "failed", message: "Stopped." });

    askChart.mockResolvedValue({ cannot: "Still no." });
    await act(async () =>
      result.current.askAgain(useWidgetEditorStore.getState().chat[0]),
    );
    expect(useWidgetEditorStore.getState().chat).toHaveLength(1);
    expect(askChart.mock.calls.at(-1)?.[0].sentence).toBe("one");
  });
});
