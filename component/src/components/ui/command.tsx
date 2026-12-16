import * as React from "react";
import { type DialogProps } from "@radix-ui/react-dialog";
import { Command as CommandPrimitive, defaultFilter } from "cmdk";
import { Search } from "lucide-react";

import { cn } from "@/lib/utils";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { spinnerVariants } from "@/components/ui/spinner";

/**
 * Filterable command palette (cmdk) — compose with CommandInput, CommandList,
 * CommandGroup, CommandItem; CommandDialog wraps it in a Dialog.
 * When to use: type-to-filter over many options — e.g. searching connections
 * or dashboards in a combobox (Command inside a Popover).
 * When not to: short single-choice form fields — use Select; static action
 * menus on a trigger — use DropdownMenu or ContextMenu.
 */
const Command = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive>
>(({ className, ...props }, ref) => (
  <CommandPrimitive
    ref={ref}
    className={cn(
      "flex h-full w-full flex-col overflow-hidden rounded-md bg-popover text-popover-foreground",
      className,
    )}
    {...props}
  />
));
Command.displayName = CommandPrimitive.displayName;

/**
 * `filter` for a `<Command>` whose items carry a machine `value` (an id) and
 * pass their visible label as `keywords={[label]}`. Scores the label only.
 * Scoring `value` hides an option when its id differs from its label, and
 * making the label the `value` merges options that share a label into one
 * cmdk identity — keyboard navigation then cannot reach the second (#1411).
 * An item without keywords (e.g. a "Create…" row) is scored on its value.
 */
function filterOnLabel(value: string, search: string, keywords?: string[]) {
  return defaultFilter(keywords?.length ? keywords.join(" ") : value, search);
}

/**
 * cmdk identity for an option value. cmdk trims `value` and scores an empty
 * one as 0 before any filter runs, so "" would be hidden on every search and
 * "NY" / "NY " would collapse into one item. JSON quoting is never empty and
 * keeps the whitespace inside the quotes.
 */
function toCmdkValue(value: string) {
  return JSON.stringify(value);
}

/**
 * An option label with the part the search matched underlined (#2217). A
 * contiguous, case-insensitive match only; cmdk's looser fuzzy match still
 * shows the option, just without an underline.
 */
function HighlightMatch({
  text,
  query,
}: {
  readonly text: string;
  readonly query?: string;
}) {
  const needle = query?.trim().toLowerCase();
  const at = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (!needle || at < 0) return <>{text}</>;
  const end = at + needle.length;
  return (
    <>
      {text.slice(0, at)}
      <mark className="bg-transparent font-semibold text-inherit underline underline-offset-2">
        {text.slice(at, end)}
      </mark>
      {text.slice(end)}
    </>
  );
}

const CommandDialog = ({ children, ...props }: DialogProps) => {
  return (
    <Dialog {...props}>
      <DialogContent className="overflow-hidden p-0">
        <Command className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group]:not([hidden])_~[cmdk-group]]:pt-0 [&_[cmdk-group]]:px-2 [&_[cmdk-input-wrapper]_svg]:h-5 [&_[cmdk-input-wrapper]_svg]:w-5 [&_[cmdk-input]]:h-12 [&_[cmdk-item]]:px-2 [&_[cmdk-item]]:py-3 [&_[cmdk-item]_svg]:h-5 [&_[cmdk-item]_svg]:w-5">
          {children}
        </Command>
      </DialogContent>
    </Dialog>
  );
};

const CommandInput = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.Input>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Input>
>(({ className, ...props }, ref) => (
  <div className="flex items-center border-b px-3" cmdk-input-wrapper="">
    <Search className="mr-2 h-4 w-4 shrink-0 opacity-50" />
    <CommandPrimitive.Input
      ref={ref}
      className={cn(
        "flex h-9 w-full rounded-md bg-transparent py-2 text-[13px] [@media(pointer:coarse)]:text-base outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  </div>
));

CommandInput.displayName = CommandPrimitive.Input.displayName;

const CommandList = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.List>
>(({ className, ...props }, ref) => (
  <CommandPrimitive.List
    ref={ref}
    className={cn("max-h-[300px] overflow-y-auto overflow-x-hidden", className)}
    {...props}
  />
));

CommandList.displayName = CommandPrimitive.List.displayName;

const CommandEmpty = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.Empty>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Empty>
>((props, ref) => (
  <CommandPrimitive.Empty
    ref={ref}
    className="py-6 text-center text-sm"
    {...props}
  />
));

CommandEmpty.displayName = CommandPrimitive.Empty.displayName;

const CommandGroup = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.Group>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Group>
>(({ className, ...props }, ref) => (
  <CommandPrimitive.Group
    ref={ref}
    className={cn(
      "overflow-hidden p-1 text-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground",
      className,
    )}
    {...props}
  />
));

CommandGroup.displayName = CommandPrimitive.Group.displayName;

const CommandSeparator = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <CommandPrimitive.Separator
    ref={ref}
    className={cn("-mx-1 h-px bg-border", className)}
    {...props}
  />
));
CommandSeparator.displayName = CommandPrimitive.Separator.displayName;

const CommandItem = React.forwardRef<
  React.ElementRef<typeof CommandPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Item>
>(({ className, ...props }, ref) => (
  <CommandPrimitive.Item
    ref={ref}
    className={cn(
      "relative flex min-h-8 cursor-default gap-2 py-1.5 select-none items-center rounded-sm px-2 text-[13px] outline-none transition-[color,background-color,border-color,box-shadow,transform] [transition-duration:var(--duration-fast)] [transition-timing-function:var(--ease-standard)] data-[disabled=true]:pointer-events-none data-[selected=true]:bg-active data-[selected=true]:text-foreground data-[selected=true]:ring-1 data-[selected=true]:ring-inset data-[selected=true]:ring-ring data-[disabled=true]:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
      className,
    )}
    {...props}
  />
));

CommandItem.displayName = CommandPrimitive.Item.displayName;

const CommandShortcut = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) => {
  return (
    <span
      className={cn(
        "ml-auto text-xs tracking-widest text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
};
CommandShortcut.displayName = "CommandShortcut";

/**
 * Says "Loading…" while a list's options query runs (#2675). A polite live
 * region that stays mounted, so the change is announced; it sits outside the
 * listbox because a progressbar there fails aria-required-children.
 */
const CommandLoadingStatus = ({
  fetching,
  className,
}: {
  fetching: boolean;
  className?: string;
}) => (
  // <output> carries the implicit "status" role (Sonar S6819); its content is
  // phrasing only, so the row is a span.
  <output className={cn("block text-sm text-muted-foreground", className)}>
    {fetching && (
      <span className="flex items-center gap-2 px-2 py-1.5">
        <span aria-hidden className={spinnerVariants({ size: "sm" })} />
        {"Loading…"}
      </span>
    )}
  </output>
);

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandLoadingStatus,
  CommandGroup,
  CommandItem,
  filterOnLabel,
  toCmdkValue,
  HighlightMatch,
  CommandShortcut,
  CommandSeparator,
};
