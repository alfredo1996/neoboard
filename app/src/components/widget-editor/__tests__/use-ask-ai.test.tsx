import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useWidgetEditorStore } from "@/stores/widget-editor-store";

const askChart = vi.hoisted(() => vi.fn());
const askSummary = vi.hoisted(() => vi.fn());
const offered = vi.hoisted(() => ({
  models: [] as { id: string; name: string }[],
  refetch: vi.fn(),
  enabled: vi.fn(),
}));
vi.mock("@/hooks/use-generate-query", () => ({
  useOfferedModels: (enabled?: boolean) => {
    offered.enabled(enabled);
    return { data: offered.models, refetch: offered.refetch };
  },
  askChart,
  askSummary,
  useSummariesAllowed: () => ({ data: true }),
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

type Build = Parameters<typeof useAskAi>[0]["buildRunInput"];

function hook(
  database = "",
  feedable: readonly ChartType[] = ["table", "bar"],
  build?: Build,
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
        buildRunInput: build ?? ((query) => ({ connectionId: id, query })),
        adoptRun,
      }),
    { initialProps: { id: "c1", open: true } },
  );
}
const editor = () => useWidgetEditorStore.getState();
/** A promise the test settles when it wants. */
function held<T>() {
  let resolve: (v: T) => void = () => {};
  let reject: (e: unknown) => void = () => {};
  const promise = new Promise<T>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
}

const lastReply = () => useWidgetEditorStore.getState().chat.at(-1)?.reply;

beforeEach(() => {
  vi.clearAllMocks();
  offered.models = [];
  localStorage.clear();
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

describe("useAskAi: the model that is asked (#2854)", () => {
  const TWO = [
    { id: "a", name: "A" },
    { id: "b", name: "B" },
  ];
  const sent = () => askChart.mock.calls.at(-1)?.[0].model;
  // Braces: a returned mock would be run as the test's teardown.
  beforeEach(() => {
    askChart.mockResolvedValue({ cannot: "no" });
  });

  it("sends the first ticked until another is picked, and remembers it", async () => {
    offered.models = TWO;
    const first = hook();
    await act(async () => first.result.current.ask("one"));
    expect(sent()).toBe("a");
    act(() => first.result.current.pickModel("b"));
    await act(async () => first.result.current.ask("two"));
    expect(sent()).toBe("b");
    first.unmount();

    // A new editor, as after a reload.
    const again = hook();
    expect(again.result.current.model).toBe("b");
  });

  it.each([
    ["a remembered one no longer ticked", TWO, "a"],
    ["one ticked: the server's default", [TWO[0]], undefined],
    ["none ticked", [], undefined],
  ])("%s", async (_n, models, want) => {
    localStorage.setItem("neoboard-ai-model", "gone");
    offered.models = models;
    const { result } = hook();
    await act(async () => result.current.ask("one"));
    expect(sent()).toBe(want);
  });

  it("never asks about the provider itself: the editor already does (#2845)", () => {
    hook();
    expect(offered.enabled).toHaveBeenCalled();
    expect(offered.enabled.mock.calls.every(([on]) => on === false)).toBe(true);
  });

  it("asks for the list again for no other failure", async () => {
    askChart.mockRejectedValue(new DescribeError("Busy.", "rate_limited"));
    const { result } = hook();
    await act(async () => result.current.ask("one"));
    expect(offered.refetch).not.toHaveBeenCalled();
  });

  it("asks for the list again when the model is refused", async () => {
    askChart.mockRejectedValue(
      new DescribeError("That model is gone.", "model_not_offered"),
    );
    const { result } = hook();
    await act(async () => result.current.ask("one"));
    expect(offered.refetch).toHaveBeenCalled();
  });

  it("still picks a model when the browser keeps nothing", async () => {
    const denied = () => {
      throw new DOMException("denied", "SecurityError");
    };
    const get = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(denied);
    const set = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(denied);
    offered.models = TWO;
    const { result } = hook();
    act(() => result.current.pickModel("b"));
    expect(result.current.model).toBe("b");
    get.mockRestore();
    set.mockRestore();
  });
});

describe("useAskAi: Summarise (#2852)", () => {
  const SUMMARY = {
    summary: "Mostly ones.",
    sent: 1,
    cut: false,
    cellsCut: false,
  };
  const summaryOf = () => editor().chat.at(-1)?.summary;

  async function drawnTurn(build?: Build) {
    askChart.mockResolvedValue(ANSWER);
    mutate.mockImplementation((_i, o) => o.onSuccess({ data: [{ n: 1 }] }));
    const view = hook("", undefined, build);
    await act(async () => view.result.current.ask("how many"));
    return view;
  }

  it("asks nothing until the press, then sends the question and the query, no rows", async () => {
    const { result } = await drawnTurn();
    expect(askSummary).not.toHaveBeenCalled();
    askSummary.mockResolvedValue(SUMMARY);
    await act(async () => result.current.summarise(editor().chat[0]));
    expect(askSummary.mock.calls[0][0]).toEqual({
      connectionId: "c1",
      database: "",
      chartType: "table",
      sentence: "how many",
      query: "RETURN 1",
    });
    expect(summaryOf()).toEqual({
      kind: "done",
      text: "Mostly ones.",
      sent: 1,
      cut: false,
      cellsCut: false,
    });
  });

  it("keeps a refusal on the turn", async () => {
    const { result } = await drawnTurn();
    askSummary.mockRejectedValue(new DescribeError("Summaries are off."));
    await act(async () => result.current.summarise(editor().chat[0]));
    expect(summaryOf()).toEqual({
      kind: "failed",
      message: "Summaries are off.",
    });
  });

  const press = async (result: { current: ReturnType<typeof useAskAi> }) =>
    act(async () => result.current.summarise(editor().chat[0]));

  it("sends the filter values the run needs, and the picked model", async () => {
    offered.models = [
      { id: "m-a", name: "A" },
      { id: "m-b", name: "B" },
    ];
    const { result } = await drawnTurn((query) => ({
      connectionId: "c1",
      query,
      params: { param_year: 1999 },
    }));
    askSummary.mockResolvedValue(SUMMARY);
    await press(result);
    expect(askSummary.mock.calls[0][0]).toMatchObject({
      params: { param_year: 1999 },
      model: "m-a",
    });
  });

  it("asks nothing when a filter has lost its value", async () => {
    let filled = true;
    const { result } = await drawnTurn((query) =>
      filled ? { connectionId: "c1", query } : null,
    );
    filled = false;
    await press(result);
    expect(askSummary).not.toHaveBeenCalled();
    expect(summaryOf()).toEqual({
      kind: "failed",
      message: "A filter the query uses has no value, so nothing was sent.",
    });
  });

  it("sends the reply's query, not what the editor holds now", async () => {
    const { result } = await drawnTurn();
    act(() => editor().setQuery("RETURN 'edited'"));
    askSummary.mockResolvedValue(SUMMARY);
    await press(result);
    expect(askSummary.mock.calls[0][0].query).toBe("RETURN 1");
  });

  it.each(["summaries_off", "model_not_offered"])(
    "reads the switch and the ticks again after %s",
    async (reason) => {
      const { result } = await drawnTurn();
      askSummary.mockRejectedValue(new DescribeError("No.", reason));
      await press(result);
      expect(offered.refetch).toHaveBeenCalled();
    },
  );

  it("is dropped, with no late answer, when the editor closes", async () => {
    const { result, rerender } = await drawnTurn();
    const late = held<typeof SUMMARY>();
    askSummary.mockReturnValue(late.promise);
    act(() => result.current.summarise(editor().chat[0]));
    expect(summaryOf()).toEqual({ kind: "asking" });
    rerender({ id: "c1", open: false });
    expect((askSummary.mock.calls[0][1] as AbortSignal).aborted).toBe(true);
    await act(async () => late.resolve(SUMMARY));
    expect(summaryOf()).toBeUndefined();
  });

  it("leaves no failure behind when the request fails after the close", async () => {
    const { result, rerender } = await drawnTurn();
    const late = held<typeof SUMMARY>();
    askSummary.mockReturnValue(late.promise);
    act(() => result.current.summarise(editor().chat[0]));
    rerender({ id: "c1", open: false });
    await act(async () => late.reject(new DOMException("", "AbortError")));
    expect(summaryOf()).toBeUndefined();
  });

  it("can be asked again after the editor was closed and reopened", async () => {
    const { result, rerender } = await drawnTurn();
    rerender({ id: "c1", open: false });
    rerender({ id: "c1", open: true });
    askSummary.mockResolvedValue(SUMMARY);
    await press(result);
    expect((askSummary.mock.calls[0][1] as AbortSignal).aborted).toBe(false);
    expect(summaryOf()).toMatchObject({ kind: "done" });
  });
});
