import * as React from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";

import { cn } from "@/lib/utils";

/**
 * Lightweight floating panel anchored to a trigger, dismissed on outside click.
 * When to use: inline pickers and small option panels — a widget's color palette picker or date-range parameter.
 * When not to: use Dialog for focused tasks needing full attention, Tooltip for hover-only hints, DropdownMenu for action lists.
 */
const Popover = PopoverPrimitive.Root;

const PopoverTrigger = PopoverPrimitive.Trigger;

const PopoverAnchor = PopoverPrimitive.Anchor;

const PopoverContent = React.forwardRef<
  React.ElementRef<typeof PopoverPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>
>(
  (
    {
      className,
      align = "center",
      sideOffset = 4,
      onWheel,
      onTouchMove,
      ...props
    },
    ref,
  ) => (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        ref={ref}
        align={align}
        sideOffset={sideOffset}
        // A modal Dialog's scroll lock cancels, on `document`, every wheel and
        // touchmove outside its own content, and this panel is portalled to
        // <body>. Stopping them here lets it scroll (#2774). The page behind
        // stays put: the lock keeps `overflow: hidden` on <body>, and the app's
        // scroller, <main>, is not an ancestor of this panel, so no wheel
        // chains into it.
        onWheel={(e) => {
          e.stopPropagation();
          onWheel?.(e);
        }}
        onTouchMove={(e) => {
          e.stopPropagation();
          onTouchMove?.(e);
        }}
        className={cn(
          "z-50 w-72 rounded-overlay border border-rule-strong bg-popover p-4 text-popover-foreground shadow-overlay outline-none [transition-duration:var(--duration-fast)] [transition-timing-function:var(--ease-emphasized)] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 origin-[--radix-popover-content-transform-origin]",
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  ),
);
PopoverContent.displayName = PopoverPrimitive.Content.displayName;

export { Popover, PopoverTrigger, PopoverContent, PopoverAnchor };
