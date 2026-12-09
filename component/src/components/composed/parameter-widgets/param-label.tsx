import * as React from "react";
import { Label } from "@/components/ui/label";
import { humanizeParamName } from "@/lib/humanize-param-name";
import { cn } from "@/lib/utils";

/**
 * A widget card that already shows the selector's title names the parameter
 * (#2232): inside this scope a single select is named after that title (an
 * aria-label, no label line of its own) and its placeholder asks for it
 * ("Pick region…"). `parentLabel` is the parent parameter's name on the page,
 * for the cascading hints; the app resolves it, this library only shows it.
 */
const ParamLabelContext = React.createContext<{
  label?: string;
  parentLabel?: string;
  inline?: boolean;
  onPick?: () => void;
}>({});

export function ParamLabelScope({
  label,
  parentLabel,
  inline,
  onPick,
  children,
}: Readonly<{
  label?: string;
  parentLabel?: string;
  /**
   * Inside a popover that already names the filter (#2626): a select lists its
   * values directly, no trigger and no Clear; the label line is read, not drawn.
   */
  inline?: boolean;
  /** Inline only: called when a single select picks a value (even the one shown). */
  onPick?: () => void;
  children: React.ReactNode;
}>) {
  const value = React.useMemo(
    () => ({ label, parentLabel, inline, onPick }),
    [label, parentLabel, inline, onPick],
  );
  return (
    <ParamLabelContext.Provider value={value}>
      {children}
    </ParamLabelContext.Provider>
  );
}

/** The scope's label, or `undefined` outside one. */
export function useParamLabelScope(): string | undefined {
  return React.useContext(ParamLabelContext).label;
}

/** The parent parameter's name on the page, or `undefined` outside a scope. */
export function useParentLabelScope(): string | undefined {
  return React.useContext(ParamLabelContext).parentLabel;
}

/** Whether the widget sits in an inline scope (#2626). */
export function useInlineScope(): boolean {
  return !!React.useContext(ParamLabelContext).inline;
}

/** What an inline single select calls on a pick (#2626). */
export function useOnPick(): (() => void) | undefined {
  return React.useContext(ParamLabelContext).onPick;
}

/**
 * The label every parameter widget draws for itself (#2213): the parameter
 * key as words in sentence case, never the raw key in capitals.
 */
export function ParamLabel({
  parameterName,
  ...props
}: Readonly<
  { parameterName: string } & Pick<
    React.ComponentProps<typeof Label>,
    "id" | "htmlFor"
  >
>) {
  const inline = useInlineScope();
  return (
    <Label
      {...props}
      className={cn(
        "text-xs font-medium text-muted-foreground",
        inline && "sr-only",
      )}
    >
      {humanizeParamName(parameterName)}
    </Label>
  );
}
