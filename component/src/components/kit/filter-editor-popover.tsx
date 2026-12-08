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
  children,
}: Readonly<{
  label: string;
  editor: FilterEditor;
  side?: "bottom" | "left";
  onCloseAll?: () => void;
  children: React.ReactNode;
}>) {
  const [open, setOpen] = React.useState(false);
  const close = () => setOpen(false);
  const trigger = React.useRef<HTMLButtonElement>(null);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild ref={trigger}>
        {children}
      </PopoverTrigger>
      <PopoverContent
        side={side}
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
