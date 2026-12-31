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
      readonly final = false,
    ) {
      super(message);
    }
  },
}));
const mutate = vi.hoisted(() => vi.fn());
const stopRun = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-query-execution", () => ({
  useQueryExecution: () => ({ mutate, stop: stopRun, isPending: false }),
}));

import { DescribeError } from "@/hooks/use-generate-query";
import { useAskAi } from "../use-ask-ai";
import type { ChartType } from "@/lib/plugin/chart-helpers";

const ANSWER = { chart: "table", query: "RETURN 1", says: "One.", terms: [] };
const adoptRun = vi.fn();
const PER_NAME = [
  { name: "a", count: 3 },
  { name: "b", count: 1 },
];

function hook(
  database = "",
  feedable: readonly ChartType[] = ["table", "bar"],
) {
  return renderHook(
    ({ id, open }) =>
      useAskAi({
        open,
        connectionId: id,
        database,
        filters: ["year", "not a name"],
        paramValues: {},
        feedable,
        buildRunInput: (query) => ({ connectionId: id, query }),
        adoptRun,
      }),
    { initialProps: { id: "c1", open: true } },
  );
}
const editor = () => useWidgetEditorStore.getState();
/** A promise and its resolver: a request the test answers when it wants. */
function held<T>() {
  let resolve: (v: T) => void = () => {};
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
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

  it("runs nothing and changes nothing while a filter has no value", async () => {
    askChart.mockResolvedValue({
      ...ANSWER,
      chart: "bar",
      query: "RETURN $param_year",
    });
    const { result } = hook();
    await act(async () => result.current.ask("one"));
    expect(lastReply()).toMatchObject({ kind: "waiting", names: ["year"] });
    expect(mutate).not.toHaveBeenCalled();
    expect(editor()).toMatchObject({ query: "RETURN 0", chartType: "table" });
  });

  it("changes nothing when the query returns no rows", async () => {
    askChart.mockResolvedValue({ ...ANSWER, chart: "bar" });
    mutate.mockImplementation((_i, o) => o.onSuccess({ data: [] }));
    const { result } = hook();
    await act(async () => result.current.ask("one"));
    expect(lastReply()).toMatchObject({ kind: "drawn", rows: 0 });
    expect(editor()).toMatchObject({ query: "RETURN 0", chartType: "table" });
    expect(result.current.result).toBeUndefined();
    expect(adoptRun).not.toHaveBeenCalled();
  });

  it("changes nothing on a Cannot", async () => {
    askChart.mockResolvedValue({ cannot: "No such data." });
    const { result } = hook();
    await act(async () => result.current.ask("one"));
    expect(lastReply()).toEqual({ kind: "cannot", why: "No such data." });
    expect(useWidgetEditorStore.getState().query).toBe("RETURN 0");
  });

  it("marks a refusal that cannot succeed", async () => {
    askChart.mockRejectedValue(new DescribeError("Too long.", undefined, true));
    const { result } = hook();
    await act(async () => result.current.ask("one"));
    expect(lastReply()).toEqual({
      kind: "failed",
      message: "Too long.",
      final: true,
    });
  });

  it("sends the widget's database and the names in the query", async () => {
    askChart.mockResolvedValue({ cannot: "no" });
    editor().setQuery("RETURN $param_clicked, $param_year");
    const { result } = hook("sales");
    await act(async () => result.current.ask("one"));
    expect(askChart.mock.calls[0][0]).toMatchObject({
      database: "sales",
      query: "RETURN $param_clicked, $param_year",
      filters: ["year", "clicked"],
    });
  });

  it.each([
    [false, true],
    [true, false],
  ])("says the type was picked: %s", async (notPicked, picked) => {
    askChart.mockResolvedValue({ cannot: "no" });
    useWidgetEditorStore.setState({ typeNotPicked: notPicked });
    const { result } = hook();
    await act(async () => result.current.ask("one"));
    expect(askChart.mock.calls[0][0].picked).toBe(picked);
  });

  it("adopts the run it made and says when the rows were cut", async () => {
    askChart.mockResolvedValue(ANSWER);
    mutate.mockImplementation((_i, o) =>
      o.onSuccess({ data: [{ n: 1 }], truncated: true }),
    );
    const { result, rerender } = hook();
    await act(async () => result.current.ask("one"));
    expect(adoptRun).toHaveBeenCalledWith({
      connectionId: "c1",
      query: "RETURN 1",
    });
    expect(lastReply()).toMatchObject({ truncated: true });
    // The result is one connection's.
    rerender({ id: "c2", open: true });
    expect(result.current.result).toBeUndefined();
    rerender({ id: "c1", open: true });
    expect(result.current.result).toBeUndefined();
  });

  it.each([
    ["closing", { id: "c1", open: false }],
    ["another connection", { id: "c2", open: true }],
  ])("stops the question on %s", (_what, next) => {
    askChart.mockReturnValue(held().promise);
    const { result, rerender } = hook();
    act(() => result.current.ask("one"));
    const signal = askChart.mock.calls[0][1] as AbortSignal;
    stopRun.mockClear();
    rerender(next);
    expect(signal.aborted).toBe(true);
    expect(stopRun).toHaveBeenCalled();
  });

  const pick = (type: string) => {
    editor().setChartType(type);
    editor().markTypePicked();
  };
  // R8 and R1: which type wins between the person's and the answer's.
  it.each([
    ["keeps a type picked while the question ran", "pie", "bar", "pie", "bar"],
    ["takes the asked type, nothing newer picked", "pie", null, "bar", "bar"],
    [
      "takes the answer's type over a newer one the rows cannot feed",
      "pie",
      "single-value",
      "bar",
      "bar",
    ],
  ])("%s", async (_name, before, during, answered, drawn) => {
    pick(before);
    const answer = held<unknown>();
    askChart.mockReturnValue(answer.promise);
    mutate.mockImplementation((_i, o) => o.onSuccess({ data: PER_NAME }));
    const { result } = hook("", ["table", "bar", "pie", "single-value"]);
    act(() => result.current.ask("top five"));
    if (during) act(() => pick(during));
    await act(async () => answer.resolve({ ...ANSWER, chart: answered }));
    expect(editor()).toMatchObject({ query: "RETURN 1", chartType: drawn });
  });

  it("keeps the picked type on a first question the AI answers as another", async () => {
    editor().setQuery("");
    pick("bar");
    askChart.mockResolvedValue(ANSWER);
    mutate.mockImplementation((_i, o) => o.onSuccess({ data: PER_NAME }));
    const { result } = hook();
    await act(async () => result.current.ask("movies"));
    expect(askChart.mock.calls[0][0]).toMatchObject({ picked: true });
    expect(editor()).toMatchObject({ query: "RETURN 1", chartType: "bar" });
  });

  it("stops the running query on Stop", () => {
    askChart.mockReturnValue(held().promise);
    const { result } = hook();
    act(() => result.current.ask("one"));
    stopRun.mockClear();
    act(() => result.current.stop());
    expect(stopRun).toHaveBeenCalled();
  });

  it.each([
    ["typed while the AI wrote", () => editor().setQuery("MY HAND EDIT")],
    [
      "typed while the query ran",
      () => editor().setQuery("MY HAND EDIT"),
      true,
    ],
  ])(
    "does not apply an answer over a query %s",
    async (_when, edit, duringRun = false) => {
      const answer = held<unknown>();
      askChart.mockReturnValue(answer.promise);
      let ran: () => void = () => {};
      mutate.mockImplementation((_i, o) => {
        ran = () => o.onSuccess({ data: [{ n: 1 }] });
      });
      const { result } = hook();
      act(() => result.current.ask("one"));
      if (!duringRun) act(() => edit());
      await act(async () => answer.resolve(ANSWER));
      if (duringRun) act(() => edit());
      act(() => ran());
      expect(editor().query).toBe("MY HAND EDIT");
      expect(lastReply()).toMatchObject({
        kind: "unapplied",
        query: "RETURN 1",
      });
      expect(result.current.result).toBeUndefined();
      expect(adoptRun).not.toHaveBeenCalled();
    },
  );

  it("applies nothing for a question that is gone", async () => {
    const answer = held<unknown>();
    askChart.mockReturnValue(answer.promise);
    const { result } = hook();
    act(() => result.current.ask("one"));
    // A template applied meanwhile, holding the same query.
    act(() => useWidgetEditorStore.setState({ chat: [] }));
    await act(async () => answer.resolve(ANSWER));
    expect(mutate).not.toHaveBeenCalled();
    expect(editor().query).toBe("RETURN 0");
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
