import { describe, it, expect } from "vitest";
import { endpointFields, keptKey, savedDetails } from "../provider-save";

const stored = {
  kind: "openai-compatible" as const,
  baseUrl: "http://host/v1",
  credentialsEncrypted: "cipher",
  allowSummaries: true,
};
const same = {
  kind: "openai-compatible" as const,
  baseUrl: "http://host/v1",
  model: "m",
};
const ticked = [{ id: "a" }];

describe("endpointFields (#2852, #2854)", () => {
  it.each([
    ["a first provider", undefined, same, [], false],
    [
      "a first provider that sends both",
      undefined,
      { ...same, models: ticked, allowSummaries: true },
      ticked,
      true,
    ],
    ["the same endpoint, neither sent", stored, same, undefined, undefined],
    [
      "the same endpoint, both sent",
      stored,
      { ...same, models: ticked, allowSummaries: false },
      ticked,
      false,
    ],
    [
      "a moved endpoint, whatever is sent",
      stored,
      {
        ...same,
        baseUrl: "http://host/other",
        models: ticked,
        allowSummaries: true,
      },
      [],
      false,
    ],
  ])("%s", (_n, row, body, models, allowSummaries) => {
    expect(endpointFields(row, body)).toEqual({
      baseUrl: body.baseUrl,
      models,
      allowSummaries,
    });
  });

  it("keeps no address for a kind with a fixed host", () => {
    expect(
      endpointFields(undefined, { ...same, kind: "anthropic" }).baseUrl,
    ).toBeNull();
  });
});

describe("keptKey", () => {
  it.each([
    ["a blank key, same target", stored, same, "cipher"],
    ["a typed key", stored, { ...same, apiKey: "new" }, null],
    ["another host", stored, { ...same, baseUrl: "http://else/v1" }, null],
    ["nothing saved", undefined, same, null],
  ])("%s", (_n, row, body, want) => {
    expect(keptKey(row, body)).toBe(want);
  });
});

describe("savedDetails: what the audit says of a save", () => {
  it.each([
    ["a kept key and switch", stored, "cipher", undefined, false, true],
    ["a new key, switch sent off", stored, "other", false, true, false],
    ["a removed key", stored, null, true, true, true],
    ["a first save, no key", undefined, null, false, false, false],
    ["a first save, no switch", undefined, "cipher", undefined, true, false],
  ])("%s", (_n, row, cipher, sent, keyChanged, allowSummaries) => {
    expect(
      savedDetails(row, {
        credentialsEncrypted: cipher,
        allowSummaries: sent,
      }),
    ).toEqual({ keyChanged, allowSummaries });
  });
});
