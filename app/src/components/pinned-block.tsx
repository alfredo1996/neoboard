"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The page tabs and the filter bar, pinned to the top of the page scroller
 * (#2625). A hairline and a shadow show only while it is stuck, i.e. while
 * something has scrolled under it, so the top of the page looks as it did.
 * A marker just above it tells the two apart: once the marker leaves the
 * scroller, the block is stuck. Empty (no tabs, no bar): nothing is drawn.
 */
export function PinnedBlock({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const marker = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = marker.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <>
      <div ref={marker} aria-hidden className="-mb-px h-px" />
      <div
        data-testid="pinned-block"
        data-pinned-block
        data-stuck={stuck}
        className="sticky top-0 z-20 [--tabs-gutter:1rem] md:[--tabs-gutter:1.75rem] border-b border-transparent bg-background empty:hidden data-[stuck=true]:border-rule data-[stuck=true]:shadow-[0_6px_12px_-8px_hsl(var(--foreground)/0.25)]"
      >
        {children}
      </div>
    </>
  );
}
