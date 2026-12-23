import { Users } from "lucide-react";
import { DashboardAssignPanel } from "@/components/dashboard-assign-panel";
import {
  Button,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@neoboard/components";

/** The sharing sheet, opened from the page header in view and edit mode. */
export function DashboardShareSheet({
  dashboardId,
  isPublic,
  onTogglePublic,
  label,
  compact = false,
}: Readonly<{
  dashboardId: string;
  isPublic: boolean;
  onTogglePublic: (value: boolean) => Promise<unknown>;
  label: string;
  /** Icon-only below xl, so a crowded header's actions do not wrap it taller (#2353). */
  compact?: boolean;
}>) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button
          variant="secondary"
          size="sm"
          aria-label={compact ? label : undefined}
        >
          <Users className={compact ? "h-4 w-4 xl:mr-2" : "mr-2 h-4 w-4"} />
          {compact ? <span className="hidden xl:inline">{label}</span> : label}
        </Button>
      </SheetTrigger>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Sharing</SheetTitle>
        </SheetHeader>
        <div className="mt-4">
          <DashboardAssignPanel
            dashboardId={dashboardId}
            isPublic={isPublic}
            onTogglePublic={onTogglePublic}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
