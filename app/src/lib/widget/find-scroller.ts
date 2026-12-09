/** The nearest ancestor that scrolls vertically: the page scroller. */
export function findScroller(el: Element): HTMLElement | undefined {
  for (let n = el.parentElement; n; n = n.parentElement) {
    const overflow = getComputedStyle(n).overflowY;
    if (overflow === "auto" || overflow === "scroll") return n;
  }
  return undefined;
}
