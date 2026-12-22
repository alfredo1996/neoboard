import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { ShareRow } from "../share-row";

const base = {
  role: "viewer" as const,
  onRoleChange: vi.fn(),
  onRemove: vi.fn(),
};

describe("ShareRow (#1776)", () => {
  it("exposes name and email in a title, since the label is clipped", () => {
    render(<ShareRow {...base} name="Carol" email="carol@example.com" />);
    expect(screen.getByTitle("Carol (carol@example.com)")).toBeInTheDocument();
  });

  it("falls back to the email alone when there is no name", () => {
    render(<ShareRow {...base} name={null} email="carol@example.com" />);
    expect(screen.getByTitle("carol@example.com")).toHaveTextContent(
      "carol@example.com",
    );
  });

  it("clips the label instead of painting it under the role select", () => {
    render(<ShareRow {...base} name="Carol" email="carol@example.com" />);
    expect(screen.getByTitle("Carol (carol@example.com)").className).toContain(
      "truncate",
    );
  });

  it("shows the note under the row", () => {
    render(<ShareRow {...base} name="C" email="c@x.io" note="No effect" />);
    expect(screen.getByText("No effect")).toBeInTheDocument();
  });
});
