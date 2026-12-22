import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The one error card every chart shows (#2704): the card colour with a red
 * edge and red text. A destructive wash read as maroon on the dark card.
 */
export function ChartErrorCard({
  className,
  children,
}: Readonly<{ className?: string; children: ReactNode }>) {
  return (
    <div
      className={cn(
        "flex h-full w-full flex-col items-center justify-center gap-1 rounded-md border border-destructive/50 bg-card p-4 text-center text-sm text-destructive",
        className,
      )}
      role="alert"
    >
      {children}
    </div>
  );
}
