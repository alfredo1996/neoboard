import * as React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { FilterEditorPopover } from "../filter-editor-popover";

function open(editor: () => React.ReactNode) {
  render(
    <FilterEditorPopover label="Region" editor={editor}>
      <button type="button">chip</button>
    </FilterEditorPopover>,
  );
  fireEvent.click(screen.getByRole("button", { name: "chip" }));
}

describe("FilterEditorPopover autofocus", () => {
  it("focuses the first input that can take focus, skipping a disabled one", () => {
    open(() => (
      <>
        <input aria-label="off" disabled />
        <input aria-label="on" />
      </>
    ));
    expect(screen.getByLabelText("on")).toHaveFocus();
  });

  it("leaves Radix's own focus alone when every input is disabled", () => {
    open(() => <input aria-label="off" disabled />);
    expect(screen.getByRole("dialog", { name: "Region" })).toHaveFocus();
  });

  it("focuses a search box that arrives after the values load", async () => {
    function Late() {
      const [ready, setReady] = React.useState(false);
      React.useEffect(() => {
        const t = setTimeout(() => setReady(true), 20);
        return () => clearTimeout(t);
      }, []);
      return (
        <>
          <button type="button">first</button>
          {ready ? <input aria-label="on" /> : <p>loading</p>}
        </>
      );
    }
    open(() => <Late />);
    await waitFor(() => expect(screen.getByLabelText("on")).toHaveFocus());
  });
});
