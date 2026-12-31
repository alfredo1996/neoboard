import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DescribeRow } from "../describe-row";

const fetchMock = vi.fn();
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const available = (v: boolean) =>
  json(200, { data: { available: v }, error: null, meta: null });
const fail = (status: number, reason: string, extra = {}) =>
  json(status, {
    data: null,
    error: { code: "X", message: "m", details: { reason, ...extra } },
  });

function setup(props: Partial<React.ComponentProps<typeof DescribeRow>> = {}) {
  const onWritten = vi.fn();
  const utils = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <DescribeRow
        connectionId="c1"
        database=""
        chartType="bar"
        onWritten={onWritten}
        {...props}
      />
    </QueryClientProvider>,
  );
  return { onWritten, ...utils };
}
const field = () => screen.getByRole("textbox");
const write = () => screen.getByRole("button", { name: "Write query" });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("DescribeRow", () => {
  it("is visible but disabled on a widget database override, with the reason linked (#2665)", () => {
    fetchMock.mockImplementation(async () => available(true));
    setup({ database: "other" });
    expect(field()).toBeDisabled();
    expect(write()).toBeDisabled();
    const reason =
      "Describe works on the connection’s default database; this widget runs on “other”. Clear Database to describe.";
    expect(screen.getByText(reason)).toHaveAttribute(
      "id",
      "describe-override-note",
    );
    expect(field()).toHaveAttribute(
      "aria-describedby",
      "describe-override-note",
    );
    expect(write()).toHaveAttribute(
      "aria-describedby",
      "describe-override-note",
    );
  });

  it("shows one note for Describe and Build together, linked from the input (#2665)", () => {
    fetchMock.mockImplementation(async () => available(true));
    setup({ database: "other", withBuild: true });
    const note = screen.getByText(
      "Build and Describe work on the connection’s default database; this widget runs on “other”. Clear Database to use them.",
    );
    expect(note).toHaveAttribute("id", "describe-override-note");
    expect(field()).toHaveAttribute("aria-describedby", note.id);
    expect(write()).toHaveAttribute("aria-describedby", note.id);
    expect(screen.queryByText(/^Describe works on/)).toBeNull();
  });

  it("drops an answer that arrives after the database changed (#2665)", async () => {
    let resolve!: (r: Response) => void;
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method !== "POST"
        ? available(true)
        : new Promise<Response>((r) => (resolve = r)),
    );
    const onWritten = vi.fn();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const ui = (database: string) => (
      <QueryClientProvider client={client}>
        <DescribeRow
          connectionId="c1"
          database={database}
          chartType="bar"
          onWritten={onWritten}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(ui(""));
    fireEvent.change(field(), { target: { value: "movies" } });
    await waitFor(() => expect(write()).toBeEnabled());
    fireEvent.click(write());
    rerender(ui("other"));
    resolve(json(200, { data: { query: "MATCH (n) RETURN n", terms: [] } }));
    await new Promise((r) => setTimeout(r, 20));
    expect(onWritten).not.toHaveBeenCalled();
  });

  it("shows the override reason, not an earlier error, once a database is picked (#2665)", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method !== "POST" ? available(true) : fail(504, "timeout"),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const ui = (database: string) => (
      <QueryClientProvider client={client}>
        <DescribeRow
          connectionId="c1"
          database={database}
          chartType="bar"
          onWritten={vi.fn()}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(ui(""));
    fireEvent.change(field(), { target: { value: "movies" } });
    await waitFor(() => expect(write()).toBeEnabled());
    fireEvent.click(write());
    await screen.findByRole("alert");
    rerender(ui("other"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByText(/Describe works on the connection’s default database/),
    ).toHaveAttribute("id", "describe-override-note");
  });

  it.each([
    [
      true,
      "Build works on the connection’s default database; this widget runs on “other”. Clear Database to build. No AI provider is set for this workspace. An admin sets one in Settings → AI provider.",
    ],
    [
      false,
      "No AI provider is set for this workspace. An admin sets one in Settings → AI provider.",
    ],
  ])(
    "with no provider and an override (Build %s), promises nothing Clear Database cannot give (#2665)",
    async (withBuild, note) => {
      fetchMock.mockImplementation(async () => available(false));
      setup({ database: "other", withBuild });
      const el = await screen.findByText(note);
      expect(el).toHaveAttribute("id", "describe-override-note");
      expect(field()).toHaveAttribute("aria-describedby", el.id);
    },
  );

  it("renders nothing for a form widget", () => {
    fetchMock.mockImplementation(async () => available(true));
    const { container } = setup({ chartType: "form" });
    expect(container).toBeEmptyDOMElement();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the sentence and hands the query and terms over, on the button and on Enter", async () => {
    fetchMock.mockImplementation(async (_u: string, init?: RequestInit) =>
      init?.method === "POST"
        ? json(200, {
            data: {
              query: "MATCH (m) RETURN m",
              terms: [{ kind: "entity", key: "m" }],
            },
          })
        : available(true),
    );
    const { onWritten } = setup();
    await waitFor(() => expect(field()).toBeEnabled());
    fireEvent.change(field(), { target: { value: "movies per year" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() =>
      expect(onWritten).toHaveBeenCalledWith("MATCH (m) RETURN m", [
        { kind: "entity", key: "m" },
      ]),
    );
    const post = fetchMock.mock.calls.find((c) => c[1]?.method === "POST")!;
    expect(JSON.parse(post[1].body)).toEqual({
      connectionId: "c1",
      database: "",
      chartType: "bar",
      sentence: "movies per year",
    });
  });

  it("is disabled with its reason when no connection is chosen", async () => {
    fetchMock.mockImplementation(async () => available(true));
    setup({ connectionId: "" });
    expect(field()).toBeDisabled();
    expect(screen.getByText("Choose a connection first.")).toBeInTheDocument();
  });

  it("says where the sentence goes", async () => {
    fetchMock.mockImplementation(async () => available(true));
    setup();
    expect(
      await screen.findByText(
        "Sends your sentence and this connection's model (names and descriptions, no data) to the workspace's AI provider.",
      ),
    ).toBeInTheDocument();
  });

  it("is disabled with its message when no provider is saved", async () => {
    fetchMock.mockImplementation(async () => available(false));
    setup();
    expect(
      await screen.findByText(
        "No AI provider is set for this workspace. An admin sets one in Settings → AI provider.",
      ),
    ).toBeInTheDocument();
    expect(field()).toBeDisabled();
  });

  it.each([
    ["not_a_query", 422, {}, "The model did not return a query."],
    ["model_too_large", 413, { terms: 4120 }, "4,120 terms"],
    ["rate_limited", 503, {}, "Try again in a minute."],
    ["structure", 502, {}, "structure cannot be read"],
    ["timeout", 504, {}, "did not answer in time"],
  ])(
    "says why on %s and writes nothing",
    async (reason, status, extra, words) => {
      fetchMock.mockImplementation(async (_u: string, init?: RequestInit) =>
        init?.method === "POST" ? fail(status, reason, extra) : available(true),
      );
      const { onWritten } = setup();
      await waitFor(() => expect(field()).toBeEnabled());
      fireEvent.change(field(), { target: { value: "x" } });
      fireEvent.click(write());
      expect(await screen.findByText(new RegExp(words))).toBeInTheDocument();
      expect(onWritten).not.toHaveBeenCalled();
      // The refusal takes the help line's place.
      expect(screen.queryByText(/no data\) to the workspace/)).toBeNull();
    },
  );

  it("turns the button into Cancel while waiting, and Cancel aborts the call", async () => {
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation(async (_u: string, init?: RequestInit) => {
      if (init?.method !== "POST") return available(true);
      signal = init.signal as AbortSignal;
      return new Promise<Response>((_res, rej) =>
        signal!.addEventListener("abort", () =>
          rej(new DOMException("aborted", "AbortError")),
        ),
      );
    });
    const { onWritten } = setup();
    await waitFor(() => expect(field()).toBeEnabled());
    fireEvent.change(field(), { target: { value: "x" } });
    fireEvent.click(write());
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(signal!.aborted).toBe(true));
    expect(
      await screen.findByRole("button", { name: "Write query" }),
    ).toBeInTheDocument();
    expect(onWritten).not.toHaveBeenCalled();
  });

  it("aborts the call when the editor closes", async () => {
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation(async (_u: string, init?: RequestInit) => {
      if (init?.method !== "POST") return available(true);
      signal = init.signal as AbortSignal;
      return new Promise<Response>(() => {});
    });
    const { unmount } = setup();
    await waitFor(() => expect(field()).toBeEnabled());
    fireEvent.change(field(), { target: { value: "x" } });
    fireEvent.click(write());
    await waitFor(() => expect(signal).toBeDefined());
    unmount();
    expect(signal!.aborted).toBe(true);
  });

  it.each([
    ["connection", { connectionId: "c2" }],
    ["chart type", { chartType: "form" }],
  ])(
    "aborts the call and writes nothing when the %s changes meanwhile",
    async (_name, change) => {
      let signal: AbortSignal | undefined;
      let answer: (r: Response) => void = () => {};
      fetchMock.mockImplementation(async (_u: string, init?: RequestInit) => {
        if (init?.method !== "POST") return available(true);
        signal = init.signal as AbortSignal;
        return new Promise<Response>((res) => (answer = res));
      });
      const { onWritten, rerender } = setup();
      await waitFor(() => expect(field()).toBeEnabled());
      fireEvent.change(field(), { target: { value: "x" } });
      fireEvent.click(write());
      await waitFor(() => expect(signal).toBeDefined());
      rerender(
        <QueryClientProvider client={new QueryClient()}>
          <DescribeRow
            connectionId="c1"
            database=""
            chartType="bar"
            onWritten={onWritten}
            {...change}
          />
        </QueryClientProvider>,
      );
      expect(signal!.aborted).toBe(true);
      // An answer that still arrives is dropped.
      answer(json(200, { data: { query: "MATCH (n) RETURN n", terms: [] } }));
      await new Promise((r) => setTimeout(r, 20));
      expect(onWritten).not.toHaveBeenCalled();
    },
  );
});
