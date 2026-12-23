import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Popover, PopoverContent } from "../popover";

describe("PopoverContent scroll events (#2774)", () => {
  it("keeps wheel and touchmove from the document and still calls the caller's handlers", () => {
    const onWheel = vi.fn();
    const onTouchMove = vi.fn();
    const onDocument = vi.fn();
    render(
      <Popover open>
        <PopoverContent onWheel={onWheel} onTouchMove={onTouchMove}>
          Options
        </PopoverContent>
      </Popover>,
    );
    document.addEventListener("wheel", onDocument);
    document.addEventListener("touchmove", onDocument);
    try {
      const content = screen.getByText("Options");
      fireEvent.wheel(content);
      fireEvent.touchMove(content);
    } finally {
      document.removeEventListener("wheel", onDocument);
      document.removeEventListener("touchmove", onDocument);
    }
    expect(onWheel).toHaveBeenCalledOnce();
    expect(onTouchMove).toHaveBeenCalledOnce();
    expect(onDocument).not.toHaveBeenCalled();
  });
});
