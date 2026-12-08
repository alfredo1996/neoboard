import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { PinnedBlock } from "@/components/pinned-block";

let notify: (intersecting: boolean) => void = () => {};
class FakeObserver {
  constructor(cb: IntersectionObserverCallback) {
    notify = (isIntersecting) =>
      cb(
        [{ isIntersecting } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      );
  }
  observe = vi.fn();
  disconnect = vi.fn();
}

afterEach(() => vi.unstubAllGlobals());

describe("PinnedBlock", () => {
  it("is not stuck at the top of the page, and is once its marker scrolls out", () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    render(
      <PinnedBlock>
        <p>tabs</p>
      </PinnedBlock>,
    );
    const block = screen.getByTestId("pinned-block");
    expect(block).toHaveAttribute("data-stuck", "false");
    act(() => notify(false));
    expect(block).toHaveAttribute("data-stuck", "true");
    act(() => notify(true));
    expect(block).toHaveAttribute("data-stuck", "false");
  });

  it("renders without an IntersectionObserver", () => {
    render(
      <PinnedBlock>
        <p>tabs</p>
      </PinnedBlock>,
    );
    expect(screen.getByTestId("pinned-block")).toHaveAttribute(
      "data-stuck",
      "false",
    );
  });
});
