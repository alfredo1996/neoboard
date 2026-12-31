import { describe, it, expect } from "vitest";
import { keepsSavedKey, type Draft, type ProviderData } from "../fields";

const saved: ProviderData = {
  configured: true,
  kind: "openai-compatible",
  baseUrl: "http://gpu:8000/v1",
  model: "m",
  hasKey: true,
  keyReadable: true,
  updatedByName: null,
  updatedAt: null,
};
const draft = (over: Partial<Draft> = {}): Draft => ({
  kind: "openai-compatible",
  baseUrl: "http://gpu:8000/v1",
  apiKey: "",
  model: "m",
  models: [],
  allowSummaries: false,
  ...over,
});

describe("a blank key keeps the saved one only for the same kind and address origin", () => {
  it.each([
    [draft(), true],
    [draft({ baseUrl: "http://gpu:8000/other" }), true],
    [draft({ baseUrl: "http://evil.example/v1" }), false],
    [draft({ baseUrl: "http://gpu:9000/v1" }), false],
    [draft({ kind: "anthropic", baseUrl: "" }), false],
  ])("%j -> %s", (d, keeps) => {
    expect(keepsSavedKey(saved, d)).toBe(keeps);
  });
});
