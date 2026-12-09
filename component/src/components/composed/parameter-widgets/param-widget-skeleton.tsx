import { Skeleton } from "@/components/ui/skeleton";
import { useCardTitle } from "./param-label";
import { cn } from "@/lib/utils";

export interface ParamWidgetSkeletonProps {
  /** Width of the label skeleton. Defaults to "w-20". */
  labelWidth?: string;
  className?: string;
}

/**
 * Shared loading skeleton for parameter widgets.
 * Shows a small label placeholder and a full-width input placeholder.
 */
function ParamWidgetSkeleton({
  labelWidth = "w-20",
  className,
}: ParamWidgetSkeletonProps) {
  const titled = !!useCardTitle(); // a titled card draws no label line (#2645)
  return (
    <div className={cn("space-y-1.5", className)}>
      {!titled && <Skeleton className={cn("h-3", labelWidth)} />}
      <Skeleton className="h-9 w-full" />
    </div>
  );
}

export { ParamWidgetSkeleton };
