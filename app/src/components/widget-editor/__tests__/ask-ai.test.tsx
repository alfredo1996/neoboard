import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@/plugins";
import {
  useWidgetEditorStore,
  type ChatReply,
  type ChatTurn,
} from "@/stores/widget-editor-store";
import { AskAi, type AskAiProps } from "../ask-ai";

afterEach(() => {
  cleanup();
  useWidgetEditorStore.getState().resetForAdd();
});

const written = {
  chart: "line" as const,
  query: "RETURN 1 AS one",
  says: "Counts movies per year.",
  terms: [{ kind: "entity", key: "Movie" }],
};
const turn = (reply: ChatReply, id = 1): ChatTurn => ({
  id,
  words: "movies per year",
  reply,
});
const show = (over: Partial<AskAiProps> = {}) => {
  const props: AskAiProps = {
    turns: [],
    hasQuery: false,
    drawn: [],
    chartType: "line",
    onSend: vi.fn(),
    onStop: vi.fn(),
    onAskAgain: vi.fn(),
    onEdit: vi.fn(),
    onRestore: vi.fn(),
    onPickType: vi.fn(),
    ...over,
  };
  const view = render(<AskAi {...props} />);
  return { ...props, ...view, props };
};
const box = () => screen.getByRole("textbox", { name: "Ask for a chart" });

describe("AskAi (#2845)", () => {
  it("sends the words on Enter, trimmed, and not an empty box", async () => {
    const user = userEvent.setup();
    const { onSend } = show();
    await user.type(box(), "   {Enter}");
    expect(onSend).not.toHaveBeenCalled();
    await user.type(box(), "movies{Enter}");
    expect(onSend).toHaveBeenCalledWith("movies");
    expect(box()).toHaveProperty("value", "");
  });

  // R5: a value typed in the query goes with it, and so do descriptions.
  it("says what a question sends to the provider", () => {
    show();
    expect(
      screen.getByText(
        "Sends your words, the query as written (values in it too), filter names and this connection's Model with its descriptions to your AI provider. Never rows or filter values.",
        { exact: true },
      ),
    ).toBeTruthy();
  });

  it.each<[string, ChatReply, string[]]>([
    ["a question on its way", { kind: "asking" }, ["Writing the query…"]],
    [
      "the AI cannot",
      { kind: "cannot", why: "There are no sales in the model." },
      ["There are no sales in the model.", "Nothing was changed."],
    ],
    [
      "the provider fails",
      { kind: "failed", message: "The AI provider did not answer in time." },
      ["The AI provider did not answer in time.", "Ask again"],
    ],
    [
      "the database refuses",
      { ...written, kind: "refused", error: "Type mismatch" },
      [
        "The database refused this query:",
        "Type mismatch",
        "RETURN 1 AS one",
        "Edit this query",
        "Ask again in other words, or edit the query. The error text is not sent to the AI.",
      ],
    ],
    [
      "a filter has no value",
      { ...written, kind: "waiting", names: ["actor"] },
      [
        "Waiting for a value in the filter “actor”.",
        "RETURN 1 AS one",
        "Edit this query",
      ],
    ],
    [
      "no rows",
      { ...written, kind: "drawn", rows: 0, truncated: false },
      [
        "The query ran and returned no rows.",
        "RETURN 1 AS one",
        "Edit this query",
      ],
    ],
    [
      "the query was changed meanwhile",
      { ...written, kind: "unapplied" },
      [
        "You changed the query while the AI was working, so this answer was not applied.",
        "RETURN 1 AS one",
        "Edit this query",
      ],
    ],
    [
      "rows drawn",
      { ...written, kind: "drawn", rows: 18, truncated: false },
      ["Counts movies per year.", "18 rows", "Uses Movie"],
    ],
    [
      "a result cut",
      { ...written, kind: "drawn", rows: 1000, truncated: true },
      ["1,000 rows, cut at 1,000"],
    ],
  ])("says when %s", (_name, reply, words) => {
    show({ turns: [turn(reply)] });
    for (const w of words) expect(screen.getByText(w)).toBeTruthy();
  });

  it("asks again for the last failed question only", () => {
    const failed = { kind: "failed", message: "Stopped." } as const;
    const { onAskAgain } = show({
      turns: [turn(failed, 1), turn(failed, 2)],
    });
    const again = screen.getByRole("button", { name: "Ask again" });
    fireEvent.click(again);
    expect(onAskAgain).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }));
  });

  it("opens the query and hands it to Edit this query", () => {
    const { onEdit } = show({
      turns: [turn({ ...written, kind: "drawn", rows: 2, truncated: false })],
    });
    expect(screen.queryByText("RETURN 1 AS one")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Query" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit this query" }));
    expect(onEdit).toHaveBeenCalledWith(1, "RETURN 1 AS one");
  });

  it("offers the other types on the last reply", () => {
    const { onPickType } = show({
      turns: [turn({ ...written, kind: "drawn", rows: 2, truncated: false })],
      drawn: ["line", "bar"],
    });
    expect(screen.getByRole("radiogroup", { name: "Drawn as" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Bar Chart" }));
    expect(onPickType).toHaveBeenCalledWith("bar");
  });

  it("is off, and says why, when it cannot ask", () => {
    show({ blocked: "Choose a connection first." });
    expect(box()).toHaveProperty("disabled", true);
    expect(screen.getByText("Choose a connection first.")).toBeTruthy();
  });

  it("offers Stop while a question is pending and takes no other", async () => {
    const user = userEvent.setup();
    const { onStop, onSend } = show({ turns: [turn({ kind: "asking" })] });
    await user.type(box(), "more{Enter}");
    expect(onSend).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStop).toHaveBeenCalled();
  });

  it("asks for a change when the widget has a query", () => {
    show({ hasQuery: true });
    expect(box()).toHaveProperty(
      "placeholder",
      "Ask for a change to this chart…",
    );
  });
});

describe("AskAi after the review (#2845)", () => {
  const drawn = {
    ...written,
    kind: "drawn",
    rows: 2,
    truncated: false,
  } as const;

  it("opens the query of a reply that is refused after it ran", () => {
    const running = turn({ ...written, kind: "running" });
    const { rerender, props } = show({ turns: [running] });
    expect(screen.queryByText("RETURN 1 AS one")).toBeNull();
    rerender(
      <AskAi
        {...props}
        turns={[turn({ ...written, kind: "refused", error: "Type mismatch" })]}
      />,
    );
    expect(screen.getByText("RETURN 1 AS one")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Edit this query" }),
    ).toBeTruthy();
  });

  it("lets the keyboard reach a refused query's error, under its name", () => {
    show({
      turns: [turn({ ...written, kind: "refused", error: "Type mismatch" })],
    });
    const error = screen.getByRole("region", { name: "Database error" });
    expect(error.getAttribute("tabindex")).toBe("0");
    expect(error.textContent).toBe("Type mismatch");
  });

  const failed = { kind: "failed", message: "No." } as const;
  it.each<[string, Partial<AskAiProps>]>([
    ["the box is off", { turns: [turn(failed)], blocked: "Choose." }],
    ["it can never succeed", { turns: [turn({ ...failed, final: true })] }],
  ])("does not offer Ask again when %s", (_why, over) => {
    show(over);
    expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull();
  });

  it("offers Restore previous query on a reply that replaced one", () => {
    const before = {
      query: "OLD",
      aiQuery: null,
      chartType: "bar",
      chartOptions: {},
      clickActionEnabled: false,
      stylingEnabled: false,
    };
    const { onRestore } = show({
      turns: [
        { ...turn(drawn, 1), undo: before },
        { ...turn(drawn, 2), undo: { ...before, query: "" } },
        turn(drawn, 3),
      ],
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Restore previous query" }),
    );
    expect(onRestore).toHaveBeenCalledWith(1);
  });

  it("ignores the second click of a double-click on Stop", () => {
    const { onStop } = show({ turns: [turn({ kind: "asking" })] });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }), {
      detail: 2,
    });
    expect(onStop).not.toHaveBeenCalled();
  });

  it("does not send on the Enter that ends an input method's word", () => {
    const { onSend } = show();
    fireEvent.change(box(), { target: { value: "movies" } });
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("does not send words typed before the box went off", () => {
    const { onSend, rerender, props } = show();
    fireEvent.change(box(), { target: { value: "movies" } });
    rerender(<AskAi {...props} blocked="Choose a connection first." />);
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("keeps the words across a visit to another tab", () => {
    const { unmount } = show();
    fireEvent.change(box(), { target: { value: "half a question" } });
    unmount();
    show();
    expect(box()).toHaveProperty("value", "half a question");
  });
});

Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.scrollIntoView ??= () => {};

describe("AskAi: the model picker (#2854)", () => {
  const TWO = [
    { id: "m-a", name: "Model A" },
    { id: "m-b", name: "m-b" },
  ];
  const picker = () => screen.queryByRole("combobox", { name: "Model" });

  it.each([
    ["none ticked", []],
    ["one ticked", [TWO[0]]],
  ])("has no picker with %s", (_n, models) => {
    show({ models });
    expect(picker()).toBeNull();
  });

  it("offers the ticked models by name and picks one", async () => {
    const user = userEvent.setup();
    const onPickModel = vi.fn();
    show({ models: TWO, model: "m-a", onPickModel });
    expect(picker()?.textContent).toContain("Model A");
    await user.click(picker()!);
    await user.click(screen.getByRole("option", { name: "m-b" }));
    expect(onPickModel).toHaveBeenCalledWith("m-b");
  });
});

describe("AskAi: the Summarise button (#2852)", () => {
  const OFF =
    "Summaries are off. An admin can turn them on in Settings → AI provider.";
  const drawn = (rows = 1_000, truncated = false): ChatReply => ({
    ...written,
    kind: "drawn",
    rows,
    truncated,
  });
  const button = () => screen.queryByRole("button", { name: "Summarise" });

  it("offers it under the last reply only, and asks on the press alone", () => {
    const onSummarise = vi.fn();
    const turns = [turn(drawn(), 1), turn(drawn(), 2)];
    show({ turns, summaries: true, canSummarise: true, onSummarise });
    expect(screen.queryByText(OFF)).toBeNull();
    expect(onSummarise).not.toHaveBeenCalled();
    fireEvent.click(button()!);
    expect(onSummarise).toHaveBeenCalledWith(turns[1]);
  });

  it("shows the one line instead while the switch is off", () => {
    show({ turns: [turn(drawn())], summaries: false, canSummarise: true });
    expect(screen.getByText(OFF)).toBeDefined();
    expect(button()).toBeNull();
  });

  it("says beside the button that a press sends rows", () => {
    show({ turns: [turn(drawn())], summaries: true, canSummarise: true });
    const line = screen.getByText("Sends up to 200 rows to your AI provider", {
      exact: true,
    });
    expect(button()!.getAttribute("aria-describedby")).toBe(line.id);
    expect(line.id).not.toBe("");
  });

  it("says once that summaries are off, after a press found them off", () => {
    const failed = {
      ...turn(drawn()),
      summary: { kind: "failed" as const, message: OFF },
    };
    show({ turns: [failed], summaries: false, canSummarise: true });
    expect(screen.getAllByText(OFF)).toHaveLength(1);
  });

  it.each<[string, Partial<AskAiProps>]>([
    ["no answer about the switch", { canSummarise: true }],
    ["rows that are not current", { summaries: true, canSummarise: false }],
  ])("shows neither with %s", (_, over) => {
    show({ turns: [turn(drawn())], ...over });
    expect(button()).toBeNull();
    expect(screen.queryByText(OFF)).toBeNull();
  });

  it("says in the footnote that only the press sends rows", () => {
    const { container, rerender, props } = show({ summaries: true });
    expect(container.textContent).toContain(
      "Never filter values, and rows only when you press Summarise.",
    );
    rerender(<AskAi {...props} summaries={false} />);
    expect(container.textContent).not.toContain("press Summarise");
  });

  const done = (sent: number, cut: boolean, cellsCut = false) => ({
    kind: "done" as const,
    text: "Mostly the nineties.",
    sent,
    cut,
    cellsCut,
  });
  it.each([
    [
      drawn(),
      done(200, true),
      "Sent the first 200 of 1,000 rows to your AI provider",
    ],
    [
      drawn(1_000, true),
      done(200, true),
      "Sent the first 200 of more than 1,000 rows to your AI provider",
    ],
    [drawn(37), done(37, false), "Sent all 37 rows"],
    [drawn(1), done(1, false), "Sent 1 row"],
    [
      drawn(50, true),
      done(50, true),
      "Sent the first 50 rows to your AI provider",
    ],
    [
      drawn(3),
      done(3, false, true),
      "Sent all 3 rows. Cells longer than 200 characters were cut.",
    ],
  ])("says what was sent", (reply, summary, line) => {
    show({
      turns: [{ ...turn(reply), summary }],
      summaries: true,
      canSummarise: true,
    });
    expect(screen.getByText("Mostly the nineties.")).toBeDefined();
    expect(screen.getByText(line, { exact: true })).toBeDefined();
    expect(button()).toBeNull();
  });

  it("waits, and offers the button again after a failure", () => {
    const at = (summary: ChatTurn["summary"]) => ({
      turns: [{ ...turn(drawn()), summary }],
      summaries: true,
      canSummarise: true,
    });
    const { rerender, props } = show(at({ kind: "asking" }));
    expect(screen.getByText("Summarising…")).toBeDefined();
    expect(button()).toBeNull();
    rerender(
      <AskAi {...props} {...at({ kind: "failed", message: "No answer." })} />,
    );
    expect(screen.getByRole("alert").textContent).toBe("No answer.");
    expect(button()).not.toBeNull();
  });
});

describe("AskAi: names in the picker (#2854)", () => {
  it("shows the id beside a name two models share, and titles each option", async () => {
    const user = userEvent.setup();
    show({
      models: [
        { id: "v1", name: "Twin" },
        { id: "v2", name: "Twin" },
        { id: "solo", name: "Solo" },
      ],
      model: "solo",
    });
    await user.click(screen.getByRole("combobox", { name: "Model" }));
    expect(screen.getByRole("option", { name: /Twin.*v1/ })).toBeDefined();
    expect(screen.getByRole("option", { name: /Twin.*v2/ })).toBeDefined();
    const solo = screen.getByRole("option", { name: "Solo" });
    expect(solo.querySelector('[title="Solo (solo)"]')).not.toBeNull();
  });

  it.each([
    ["the chosen model's name and id", "m-b", "Model B (m-b)"],
    ["nothing with no model chosen", undefined, null],
  ])("titles the closed picker with %s", (_n, model, title) => {
    show({
      models: [
        { id: "m-a", name: "Model A" },
        { id: "m-b", name: "Model B" },
      ],
      model,
    });
    const trigger = screen.getByRole("combobox", { name: "Model" });
    expect(trigger.getAttribute("title")).toBe(title);
  });
});

describe("AskAi after the screen review (#2845)", () => {
  const drawn: ChatReply = {
    ...written,
    query: "RETURN $param_actor AS a, $param_year AS y, $param_actor AS b",
    kind: "drawn",
    rows: 2,
    truncated: false,
    terms: [{ kind: "entity", key: "Movie" }],
  };

  it("names the filters a query reads, and the model names in full", () => {
    show({ turns: [turn(drawn)] });
    expect(screen.getByText("Filter: actor, year")).toBeDefined();
    expect(screen.getByTitle("Uses Movie").textContent).toBe("Uses Movie");
  });

  it("says Stopped plainly, not as an error", () => {
    show({ turns: [turn({ kind: "failed", message: "Stopped." })] });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Stopped.").className).toContain("muted");
  });

  it("shows the AI's sentence with a capital", () => {
    show({ turns: [turn({ kind: "cannot", why: "there are no sales." })] });
    expect(screen.getByText("There are no sales.")).toBeDefined();
  });

  it("says a reply was taken back", () => {
    show({ turns: [{ ...turn(drawn), restored: true }] });
    expect(screen.getByText("Previous query restored.")).toBeDefined();
  });

  it("says the chart's query is loaded when the widget has one", () => {
    show({ hasQuery: true });
    expect(
      screen.getByText(
        "This chart’s query is loaded. Ask for a change, for example “only the top five”.",
      ),
    ).toBeDefined();
  });

  it("brings an opened query into view", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    show({ turns: [turn(drawn)] });
    expect(scroll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Query" }));
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
  });

  const failed: ChatReply = { kind: "failed", message: "No answer." };
  it.each<[string, Partial<AskAiProps>]>([
    ["Send", {}],
    ["Stop", { turns: [turn({ kind: "asking" })] }],
    ["Ask again", { turns: [turn(failed)] }],
    [
      "Restore previous query",
      { turns: [{ ...turn(drawn), undo: { query: "RETURN 0" } as never }] },
    ],
  ])("leaves focus in the box after %s", (name, over) => {
    useWidgetEditorStore.getState().setChatDraft("movies");
    show(over);
    fireEvent.click(screen.getByRole("button", { name }));
    expect(document.activeElement).toBe(box());
  });
});
