import { describe, it, expect } from "vitest";
import tokens from "../../design-tokens.css?raw";

describe("leaflet ground (#2704)", () => {
  it("paints the card colour in light mode, so 'No data' keeps AA contrast", () => {
    expect(tokens).toMatch(
      /\n:root \.leaflet-container\s*\{[^}]*background-color:\s*hsl\(var\(--card\)\)/,
    );
  });
});
