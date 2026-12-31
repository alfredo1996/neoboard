import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  act,
  render,
  screen,
  waitFor,
  fireEvent,
  within,
} from "@testing-library/react";
import React from "react";

const mockToast = vi.fn();
vi.mock("@neoboard/components", async (orig) => ({
  ...(await orig<typeof import("@neoboard/components")>()),
  useToast: () => ({ toast: mockToast }),
}));
vi.mock("../../settings-tabs", () => ({
  SettingsTabs: () => <nav aria-label="Settings" />,
}));

import ModelProviderPage from "../page";

const SAVED = {
  configured: true,
  kind: "anthropic",
  baseUrl: null,
  model: "claude-x",
  hasKey: true,
  keyReadable: true,
  updatedByName: "Giulia Bianchi",
  updatedAt: "2026-11-27T10:00:00.000Z",
};
const NOT_SET = { configured: false };

const envelope = (data: unknown, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => ({ data, error: null, meta: null }),
});

/** Answers by method and path; records what was sent. */
function stub(initial: unknown, testAnswer: unknown = undefined) {
  let current = initial;
  const calls: {
    url: string;
    method: string;
    body?: Record<string, unknown>;
  }[] = [];
  global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.endsWith("/test")) return envelope(testAnswer);
    if (method === "PUT") {
      current = { ...SAVED, ...body, apiKey: undefined, hasKey: true };
      return envelope({ success: true });
    }
    if (method === "DELETE") {
      current = NOT_SET;
      return envelope({ deleted: true });
    }
    return envelope(current);
  }) as never;
  return calls;
}

async function loaded() {
  render(<ModelProviderPage />);
  await screen.findByRole("form", { name: "Provider" });
}
const form = () => screen.getByRole("form", { name: "Provider" });
const type = (label: RegExp | string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AI provider page", () => {
  it("shows Off and a disabled Save when nothing is saved", async () => {
    stub(NOT_SET);
    await loaded();
    expect(screen.getByText("Off")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Remove provider" }),
    ).toBeNull();
    expect(within(form()).getByRole("button", { name: "Save" })).toBeDisabled();
    expect(within(form()).getByRole("button", { name: "Test" })).toBeDisabled();
  });

  it("an Anthropic provider needs a key and a model; the address field is absent", async () => {
    stub(NOT_SET);
    await loaded();
    expect(screen.queryByLabelText(/Address/)).toBeNull();
    type("Model", "claude-x");
    expect(within(form()).getByRole("button", { name: "Save" })).toBeDisabled();
    type(/API key/, "sk-ant-1");
    expect(within(form()).getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("names every empty required field instead of only greying out Save", async () => {
    stub(NOT_SET);
    await loaded();
    expect(screen.getByText("Enter the API key.")).toBeInTheDocument();
    expect(screen.getByText("Enter the model id.")).toBeInTheDocument();
    expect(screen.getByLabelText(/API key/)).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    fireEvent.click(screen.getByRole("radio", { name: /OpenAI-compatible/ }));
    expect(screen.getByText("Enter the server's address.")).toBeInTheDocument();
    type("Model", "qwen");
    expect(screen.queryByText("Enter the model id.")).toBeNull();
  });

  it("asks for the key again when the address origin changes", async () => {
    stub({
      ...SAVED,
      kind: "openai-compatible",
      baseUrl: "http://gpu:8000/v1",
    });
    await loaded();
    expect(screen.getByText(/A key is saved/)).toBeInTheDocument();
    type(/Address/, "http://gpu:8000/other");
    expect(screen.getByText(/A key is saved/)).toBeInTheDocument();
    type(/Address/, "http://evil.example/v1");
    expect(screen.queryByText(/A key is saved/)).toBeNull();
    expect(
      screen.getByText(/isn't sent to a different address/),
    ).toBeInTheDocument();
  });

  it("an OpenAI-compatible provider needs an address but no key", async () => {
    stub(NOT_SET);
    await loaded();
    fireEvent.click(screen.getByRole("radio", { name: /OpenAI-compatible/ }));
    type("Model", "qwen");
    expect(within(form()).getByRole("button", { name: "Save" })).toBeDisabled();
    type(/Address/, "localhost:11434");
    expect(screen.getByText(/starts with http/)).toBeInTheDocument();
    type(/Address/, "http://localhost:11434/v1");
    expect(within(form()).getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("shows On with who saved it, never the key, and keeps the key field empty", async () => {
    stub(SAVED);
    await loaded();
    expect(screen.getByText("On")).toBeInTheDocument();
    expect(screen.getByText(/Saved by Giulia Bianchi on/)).toBeInTheDocument();
    expect(screen.getByLabelText(/API key/)).toHaveValue("");
    expect(screen.getByText(/A key is saved/)).toBeInTheDocument();
    expect(within(form()).getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("Test sends the form's unsaved values, shows the answer, and editing clears it", async () => {
    const calls = stub(SAVED, {
      success: false,
      code: "auth",
      message: "The provider rejected the key (HTTP 401).",
    });
    await loaded();
    type("Model", "claude-y");
    fireEvent.click(within(form()).getByRole("button", { name: "Test" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The provider rejected the key (HTTP 401).",
    );
    const sent = calls.find((c) => c.url.endsWith("/test"));
    expect(sent?.body).toEqual({
      kind: "anthropic",
      apiKey: "",
      model: "claude-y",
    });
    type("Model", "claude-z");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a passing Test is announced as a status", async () => {
    stub(SAVED, {
      success: true,
      code: "ok",
      message: "Works. claude-x answered in 1.2 s.",
    });
    await loaded();
    fireEvent.click(within(form()).getByRole("button", { name: "Test" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Works.");
  });

  it("Save sends a blank key to keep the stored one, then shows the fresh state", async () => {
    const calls = stub(SAVED);
    await loaded();
    type("Model", "claude-y");
    fireEvent.click(within(form()).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith({
        title: "Saved. AI features are on.",
      }),
    );
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
      kind: "anthropic",
      apiKey: "",
      model: "claude-y",
    });
    expect(screen.getByLabelText("Model")).toHaveValue("claude-y");
  });

  it("changing the kind drops a typed key and says the saved key isn't sent", async () => {
    stub(SAVED);
    await loaded();
    fireEvent.click(screen.getByRole("radio", { name: /OpenAI-compatible/ }));
    expect(screen.getByLabelText(/API key/)).toHaveValue("");
    expect(
      screen.getByText(/saved key belongs to Anthropic and isn't sent here/),
    ).toBeInTheDocument();
  });

  it("Remove asks first, then turns the status Off", async () => {
    const calls = stub(SAVED);
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Remove provider" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(/turn off for everyone here/);
    expect(
      within(dialog).getByRole("heading", { name: "Remove the AI provider?" }),
    ).toBeInTheDocument();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove provider" }),
    );
    await waitFor(() => expect(screen.getByText("Off")).toBeInTheDocument());
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
  });

  /** A fetch whose answer to `hold` waits until `release()`. */
  function held(
    hold: (url: string, method: string) => boolean,
    answer: unknown,
  ) {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (hold(url, method)) {
        await gate;
        return envelope(answer);
      }
      return envelope(SAVED);
    }) as never;
    return release;
  }

  it("a Test answer that arrives after an edit is dropped, not shown beside the new model", async () => {
    const release = held((u) => u.endsWith("/test"), {
      success: true,
      code: "ok",
      message: "Works. claude-x answered.",
    });
    await loaded();
    type("Model", "claude-y");
    fireEvent.click(within(form()).getByRole("button", { name: "Test" }));
    type("Model", "claude-z");
    release();
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/Works\./)).toBeNull();
  });

  it("edits typed while Save is pending survive the refresh", async () => {
    const release = held((_u, m) => m === "PUT", { success: true });
    await loaded();
    type("Model", "claude-y");
    fireEvent.click(within(form()).getByRole("button", { name: "Save" }));
    type("Model", "claude-typed-meanwhile");
    release();
    await waitFor(() => expect(mockToast).toHaveBeenCalled());
    expect(screen.getByLabelText("Model")).toHaveValue(
      "claude-typed-meanwhile",
    );
  });

  it("Remove is disabled while Save is pending", async () => {
    held((_u, m) => m === "PUT", { success: true });
    await loaded();
    type("Model", "claude-y");
    fireEvent.click(within(form()).getByRole("button", { name: "Save" }));
    expect(
      await screen.findByRole("button", { name: "Remove provider" }),
    ).toBeDisabled();
  });

  it("is titled AI provider, in the title and the breadcrumb", async () => {
    stub(NOT_SET);
    await loaded();
    expect(
      screen.getByRole("heading", { level: 1, name: "AI provider" }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("navigation", { name: /breadcrumb/i })).getByText(
        "AI provider",
      ),
    ).toBeInTheDocument();
  });

  it("says it could not load the AI provider", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValue({ ok: false, status: 500 }) as never;
    render(<ModelProviderPage />);
    expect(
      await screen.findByText("Couldn't load the AI provider."),
    ).toBeInTheDocument();
  });

  it("says who can see it on a 403", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValue({ ok: false, status: 403 }) as never;
    render(<ModelProviderPage />);
    expect(
      await screen.findByText("Only admins can see the AI provider."),
    ).toBeInTheDocument();
  });

  it("warns, in words, when the saved key can't be read", async () => {
    stub({ ...SAVED, keyReadable: false });
    await loaded();
    expect(screen.getByRole("alert")).toHaveTextContent(/can't be read/);
  });
});

describe("the models offered in the chat (#2854)", () => {
  const LIST = [{ id: "m-a", name: "Model A" }, { id: "m-b" }];
  const CANNOT =
    "This endpoint does not list its models. The model above is used.";
  function withList(
    models: unknown,
    saved: object = SAVED,
    answer: () => unknown = () => envelope({ models, cut: false }),
  ) {
    const calls = stub(saved);
    const base = global.fetch;
    global.fetch = vi.fn(async (url: string, init?: RequestInit) =>
      url.endsWith("/models") ? answer() : base(url, init),
    ) as never;
    return calls;
  }
  const COMPAT = {
    ...SAVED,
    kind: "openai-compatible",
    baseUrl: "https://gw.example/openai/v1",
    models: [{ id: "m-b" }],
  };
  const sentModels = (calls: ReturnType<typeof stub>) =>
    calls.find((c) => c.method === "PUT")?.body?.models;
  const load = () =>
    fireEvent.click(screen.getByRole("button", { name: "Load models" }));
  const tick = (name: string) =>
    fireEvent.click(screen.getByRole("checkbox", { name }));
  const save = () =>
    fireEvent.click(within(form()).getByRole("button", { name: "Save" }));

  it("shows the ticks after Load models and saves them in the order ticked", async () => {
    const calls = withList(LIST);
    await loaded();
    expect(screen.queryByRole("checkbox")).toBeNull();
    load();
    await screen.findByRole("checkbox", { name: "Model A" });
    tick("m-b");
    tick("Model A");
    // The first ticked is the default.
    expect(
      within(screen.getByRole("listitem", { name: "m-b" })).getByText(
        "Default",
      ),
    ).toBeInTheDocument();
    save();
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PUT")?.body?.models).toEqual([
        { id: "m-b" },
        { id: "m-a", name: "Model A" },
      ]),
    );
  });

  // Another admin may have unticked since this page was opened (#2854).
  it("leaves the saved ticks alone when only the typed model changes", async () => {
    const calls = withList(LIST, { ...SAVED, models: [{ id: "m-b" }] });
    await loaded();
    type("Model", "claude-y");
    save();
    await waitFor(() => expect(mockToast).toHaveBeenCalled());
    expect(calls.find((c) => c.method === "PUT")?.body).not.toHaveProperty(
      "models",
    );
  });

  it("does not send back old ticks after a save that had typing over it", async () => {
    const puts: Record<string, unknown>[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // Another admin unticks m-b while this page is open.
    let saved = { ...SAVED, models: [{ id: "m-b" }] };
    global.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return envelope(saved);
      puts.push(JSON.parse(String(init.body)));
      saved = { ...saved, models: [] };
      await gate;
      return envelope({ success: true });
    }) as never;
    await loaded();
    type("Model", "claude-y");
    save();
    type("Model", "claude-z");
    release();
    await waitFor(() => expect(mockToast).toHaveBeenCalled());
    save();
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).not.toHaveProperty("models");
  });

  it("shows the saved ticks before any load, and unticking makes Save ready", async () => {
    const calls = withList(LIST, { ...SAVED, models: [{ id: "gone" }] });
    await loaded();
    expect(screen.getByRole("checkbox", { name: "gone" })).toBeChecked();
    tick("gone");
    save();
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PUT")?.body?.models).toEqual([]),
    );
  });

  it("says so when the endpoint cannot list", async () => {
    withList([]);
    await loaded();
    load();
    expect(await screen.findByText(CANNOT)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("does not claim the typed model is used while ticks stand", async () => {
    withList([], { ...SAVED, models: [{ id: "m-b" }] });
    await loaded();
    load();
    expect(
      await screen.findByText(/did not list its models just now/),
    ).toBeInTheDocument();
    expect(screen.queryByText(CANNOT)).toBeNull();
    expect(screen.getByRole("checkbox", { name: "m-b" })).toBeChecked();
  });

  it("asks for a save first when the endpoint on the form is not the saved one", async () => {
    const calls = withList(LIST, { ...SAVED, models: [{ id: "m-b" }] });
    await loaded();
    type(/API key/, "another-key");
    expect(screen.getByRole("button", { name: "Load models" })).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: /OpenAI-compatible/ }));
    expect(screen.queryByRole("checkbox")).toBeNull();
    type("Address", "http://localhost:11434/v1");
    type("Model", "qwen");
    save();
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PUT")?.body?.models).toEqual([]),
    );
  });

  it("has nothing to load before a provider is saved", async () => {
    withList(LIST, NOT_SET);
    await loaded();
    expect(screen.queryByRole("button", { name: "Load models" })).toBeNull();
  });

  it.each([
    ["another path on the same host", "https://gw.example/mistral/v1"],
    ["another host", "https://other.example/openai/v1"],
  ])("drops the ticks and Load models for %s", async (_n, address) => {
    const calls = withList(LIST, COMPAT);
    await loaded();
    expect(screen.getByRole("checkbox", { name: "m-b" })).toBeChecked();
    type("Address", address);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Load models" })).toBeNull();
    save();
    await waitFor(() => expect(sentModels(calls)).toEqual([]));
  });

  it("brings the saved ticks back with the saved kind", async () => {
    withList(LIST, COMPAT);
    await loaded();
    fireEvent.click(screen.getByRole("radio", { name: /Anthropic/ }));
    fireEvent.click(screen.getByRole("radio", { name: /OpenAI-compatible/ }));
    expect(screen.getByRole("checkbox", { name: "m-b" })).toBeChecked();
  });

  it("marks only the first ticked as Default", async () => {
    withList(LIST, { ...SAVED, models: [{ id: "one" }, { id: "two" }] });
    await loaded();
    const row = (name: string) =>
      within(screen.getByRole("listitem", { name }));
    expect(row("one").getByText("Default")).toBeInTheDocument();
    expect(row("two").queryByText("Default")).toBeNull();
  });

  it.each([
    ["our own route refuses", () => envelope(null, 500)],
    [
      "the request does not go out",
      () => {
        throw new TypeError("offline");
      },
    ],
  ])("says the list could not be loaded when %s", async (_n, answer) => {
    withList(LIST, SAVED, answer);
    await loaded();
    load();
    expect(
      await screen.findByText("The list could not be loaded. Try again."),
    ).toBeInTheDocument();
    expect(screen.queryByText(CANNOT)).toBeNull();
    expect(screen.getByRole("button", { name: "Load models" })).toBeEnabled();
  });

  it("says when the list was cut", async () => {
    withList(LIST, SAVED, () => envelope({ models: LIST, cut: true }));
    await loaded();
    load();
    expect(
      await screen.findByText(/more than 1,000 models/),
    ).toBeInTheDocument();
  });

  it("takes a ticked model's new name from the list, ready to save", async () => {
    const calls = withList(LIST, {
      ...SAVED,
      models: [{ id: "m-a", name: "Old name" }],
    });
    await loaded();
    const button = within(form()).getByRole("button", { name: "Save" });
    expect(button).toBeDisabled();
    load();
    await waitFor(() => expect(button).toBeEnabled());
    save();
    await waitFor(() =>
      expect(sentModels(calls)).toEqual([{ id: "m-a", name: "Model A" }]),
    );
  });

  /** A promise and its release: an answer that waits for the test. */
  function gated() {
    let release!: () => void;
    const wait = new Promise<void>((r) => (release = r));
    return { wait, release };
  }

  it("ignores a list that answers after its endpoint is gone", async () => {
    const calls = stub(COMPAT);
    const base = global.fetch;
    const a = gated();
    let asked = 0;
    global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.endsWith("/models")) return base(url, init);
      if (++asked > 1) {
        return envelope({ models: [{ id: "m-b", name: "At B" }] });
      }
      await a.wait;
      return envelope({ models: [{ id: "m-b", name: "At A" }] });
    }) as never;
    await loaded();
    load();
    type("Address", "https://gw.example/mistral/v1");
    save();
    await waitFor(() => expect(mockToast).toHaveBeenCalled());
    load();
    await screen.findByRole("checkbox", { name: "At B" });
    tick("At B");
    await act(async () => a.release());
    calls.length = 0;
    save();
    await waitFor(() =>
      expect(sentModels(calls)).toEqual([{ id: "m-b", name: "At B" }]),
    );
  });

  it("follows the saved ticks when an unchanged list answers during a save", async () => {
    const puts: Record<string, unknown>[] = [];
    const list = gated();
    const put = gated();
    let saved = { ...SAVED, models: [{ id: "m-b" }] };
    global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) {
        await list.wait;
        return envelope({ models: LIST });
      }
      if (init?.method !== "PUT") return envelope(saved);
      const body = JSON.parse(String(init.body));
      puts.push(body);
      // Another admin clears the ticks before this page reads them again.
      saved = { ...saved, model: body.model, models: [] };
      await put.wait;
      return envelope({ success: true });
    }) as never;
    await loaded();
    load();
    type("Model", "claude-y");
    save();
    await act(async () => list.release());
    await act(async () => put.release());
    await waitFor(() => expect(mockToast).toHaveBeenCalled());
    expect(screen.getByRole("checkbox", { name: "m-b" })).not.toBeChecked();
    type("Model", "claude-z");
    save();
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).not.toHaveProperty("models");
  });

  it("drops the list loaded with the old key once a new key is saved", async () => {
    withList(LIST);
    await loaded();
    load();
    await screen.findByRole("checkbox", { name: "Model A" });
    type(/API key/, "sk-ant-new");
    save();
    await waitFor(() => expect(screen.queryByRole("checkbox")).toBeNull());
    expect(screen.getByRole("button", { name: "Load models" })).toBeEnabled();
  });

  it("tells two models of one name apart by id, and titles each row", async () => {
    withList([
      { id: "v1", name: "Twin" },
      { id: "v2", name: "Twin" },
      { id: "solo", name: "Solo" },
    ]);
    await loaded();
    load();
    expect(
      await screen.findByRole("checkbox", { name: /Twin.*v1/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: /Twin.*v2/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Solo" })).toBeInTheDocument();
    expect(screen.getByTitle("Solo (solo)")).toBeInTheDocument();
  });
});

describe("the summaries switch (#2852)", () => {
  const box = () =>
    screen.queryByRole("switch", { name: "Allow summaries of results" });
  const save = () =>
    fireEvent.click(within(form()).getByRole("button", { name: "Save" }));
  const put = (calls: ReturnType<typeof stub>) =>
    calls.find((c) => c.method === "PUT")?.body;

  it("is off for a saved provider, and turning it on saves it", async () => {
    const calls = stub(SAVED);
    await loaded();
    expect(box()).not.toBeChecked();
    fireEvent.click(box()!);
    save();
    await waitFor(() => expect(put(calls)?.allowSummaries).toBe(true));
  });

  it("shows a switch that is on, and turns it off", async () => {
    const calls = stub({ ...SAVED, allowSummaries: true });
    await loaded();
    expect(box()).toBeChecked();
    fireEvent.click(box()!);
    save();
    await waitFor(() => expect(put(calls)?.allowSummaries).toBe(false));
  });

  it("has no switch before a provider is saved", async () => {
    stub(NOT_SET);
    await loaded();
    expect(box()).toBeNull();
  });

  it("does not carry it to another endpoint", async () => {
    const calls = stub({ ...SAVED, allowSummaries: true });
    await loaded();
    fireEvent.click(screen.getByRole("radio", { name: /OpenAI-compatible/ }));
    expect(box()).toBeNull();
    type("Address", "http://localhost:11434/v1");
    type("Model", "qwen");
    save();
    await waitFor(() => expect(put(calls)).toBeDefined());
    expect(put(calls)).not.toHaveProperty("allowSummaries");
  });

  // Another admin may have turned it off since this page was opened.
  it("is not sent by a save that did not flip it", async () => {
    const calls = stub({ ...SAVED, allowSummaries: true });
    await loaded();
    type("Model", "claude-y");
    save();
    await waitFor(() => expect(put(calls)).toBeDefined());
    expect(put(calls)).not.toHaveProperty("allowSummaries");
  });

  it("is not carried by a switch flipped before the address changed", async () => {
    const calls = stub({
      ...SAVED,
      kind: "openai-compatible",
      baseUrl: "http://localhost:11434/v1",
    });
    await loaded();
    fireEvent.click(box()!);
    type("Address", "http://localhost:8000/v1");
    expect(box()).toBeNull();
    save();
    await waitFor(() => expect(put(calls)).toBeDefined());
    expect(put(calls)).not.toHaveProperty("allowSummaries");
  });

  it("follows the saved value for a switch left alone while a save ran", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const bodies: Record<string, unknown>[] = [];
    // Another admin turns it off before this page's first save lands.
    global.fetch = vi.fn(async (_: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        bodies.push(JSON.parse(String(init.body)));
        if (bodies.length === 1) await gate;
        return envelope({ success: true });
      }
      return envelope({ ...SAVED, allowSummaries: bodies.length === 0 });
    }) as never;
    await loaded();
    type("Model", "claude-y");
    save();
    type("Model", "claude-typed-meanwhile");
    release();
    await waitFor(() => expect(box()).not.toBeChecked());
    save();
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).not.toHaveProperty("allowSummaries");
  });

  it("keeps a switch flipped while a save ran, and sends it next", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const bodies: Record<string, unknown>[] = [];
    global.fetch = vi.fn(async (_: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        bodies.push(JSON.parse(String(init.body)));
        if (bodies.length === 1) await gate;
        return envelope({ success: true });
      }
      return envelope({ ...SAVED, allowSummaries: false });
    }) as never;
    await loaded();
    type("Model", "claude-y");
    save();
    fireEvent.click(box()!);
    release();
    await waitFor(() => expect(mockToast).toHaveBeenCalled());
    expect(box()).toBeChecked();
    save();
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1].allowSummaries).toBe(true);
  });

  it("brings the saved switch back with the saved kind", async () => {
    stub({ ...SAVED, allowSummaries: true });
    await loaded();
    fireEvent.click(screen.getByRole("radio", { name: /OpenAI-compatible/ }));
    fireEvent.click(screen.getByRole("radio", { name: /Anthropic/ }));
    expect(box()).toBeChecked();
  });
});
