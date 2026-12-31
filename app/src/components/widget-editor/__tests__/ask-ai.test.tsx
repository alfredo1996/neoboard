import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@/plugins";
import type { ChatReply, ChatTurn } from "@/stores/widget-editor-store";
import { AskAi, type AskAiProps } from "../ask-ai";

afterEach(cleanup);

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
    onPickType: vi.fn(),
    ...over,
  };
  render(<AskAi {...props} />);
  return props;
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
      ["Waiting for a value in the filter “actor”."],
    ],
    [
      "no rows",
      { ...written, kind: "drawn", rows: 0, truncated: false },
      ["The query ran and returned no rows."],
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
    expect(onEdit).toHaveBeenCalledWith("RETURN 1 AS one");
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
