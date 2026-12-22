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

  it("keeps the email as the controls' accessible name when both exist", () => {
    render(<ShareRow {...base} name="Carol" email="carol@example.com" />);
    expect(screen.getByLabelText("Role for carol@example.com")).toBeVisible();
    expect(screen.getByLabelText("Remove carol@example.com")).toBeVisible();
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

  it.each([
    ["no email", "Carol", null, "Carol"],
    ["empty name", "", "carol@example.com", "carol@example.com"],
  ])("uses the identity it has when there is %s", (_l, name, email, who) => {
    render(<ShareRow {...base} name={name} email={email} />);
    expect(screen.getByTitle(who)).toHaveTextContent(who);
    expect(screen.getByTitle(who)).not.toHaveTextContent("(");
    expect(screen.getByLabelText(`Role for ${who}`)).toBeInTheDocument();
    expect(screen.getByLabelText(`Remove ${who}`)).toBeInTheDocument();
  });
});
