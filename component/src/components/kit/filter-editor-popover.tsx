"use client";

import * as React from "react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

/**
 * What a chip or a Filters row opens (#2626): the app builds the node, this
 * package only places it. `close` shuts this popover; `closeAll` also shuts
 * the Filters menu around it, for a jump that leaves the page's place.
 */
export type FilterEditor = (api: {
  close: () => void;
  closeAll: () => void;
  /** The filter's name: the editor draws it as its heading. */
  label: string;
}) => React.ReactNode;

function FilterEditorPopover({
  label,
  editor,
  side,
  onCloseAll,
  open: openProp,
  onOpenChange,
  children,
}: Readonly<{
  label: string;
  editor: FilterEditor;
  side?: "bottom" | "left";
  onCloseAll?: () => void;
  /** Controlled by a parent that must keep it open across a remount of its trigger. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: React.ReactNode;
}>) {
  const [own, setOwn] = React.useState(false);
  const open = openProp ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const close = () => setOpen(false);
  const trigger = React.useRef<HTMLButtonElement>(null);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild ref={trigger}>
        {children}
      </PopoverTrigger>
      <PopoverContent
        side={side}
        // A search box takes focus on open, so a reader who opens the chip and
        // types is typing into it, not onto "Go to selector".
        onOpenAutoFocus={(e) => {
          const content = e.currentTarget as HTMLElement;
          const find = () =>
            content.querySelector<HTMLInputElement>("input:not(:disabled)");
          const input = find();
          if (input) {
            e.preventDefault();
            input.focus();
            return;
          }
          // The values may still be loading, so Radix has focused the first
          // button ("Go to selector"): move to the box when it arrives.
          const watch = new MutationObserver(() => {
            const late = find();
            if (!late) return;
            watch.disconnect();
            if (content.contains(document.activeElement)) late.focus();
          });
          watch.observe(content, { childList: true, subtree: true });
          setTimeout(() => watch.disconnect(), 5000);
        }}
        // Focus goes back to the chip, without scrolling the page to it.
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          trigger.current?.focus({ preventScroll: true });
        }}
        align="start"
        aria-label={label}
        className="w-auto min-w-[248px] max-w-[calc(100vw-48px)] p-3"
      >
        {editor({
          label,
          close,
          closeAll: () => {
            close();
            onCloseAll?.();
          },
        })}
      </PopoverContent>
    </Popover>
  );
}

export { FilterEditorPopover };
