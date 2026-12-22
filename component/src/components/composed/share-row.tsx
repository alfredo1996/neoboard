import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export interface ShareRowProps {
  readonly name?: string | null;
  readonly email?: string | null;
  readonly role: "viewer" | "editor";
  /** Explanation shown under the row (e.g. an Editor share that has no effect). */
  readonly note?: string;
  readonly onRoleChange: (role: "viewer" | "editor") => void;
  readonly onRemove: () => void;
}

/** One assigned user in the dashboard Sharing panel. A long email is clipped
 *  with an ellipsis, not painted under the role select, and stays readable in
 *  the title (#1776). */
export function ShareRow({
  name,
  email,
  role,
  note,
  onRoleChange,
  onRemove,
}: ShareRowProps) {
  const who = name || email || undefined;
  const label = email || name || undefined;
  const both = Boolean(name && email);
  const title = both ? `${name} (${email})` : who;
  return (
    <div className="space-y-1 rounded border px-3 py-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1 truncate" title={title}>
          <span className="font-medium">{who}</span>
          {both && (
            <span className="ml-1 text-xs text-muted-foreground">
              ({email})
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Select
            value={role}
            onValueChange={(v) => onRoleChange(v as "viewer" | "editor")}
          >
            <SelectTrigger
              className="h-7 w-24 text-xs"
              aria-label={`Role for ${label}`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="viewer">Viewer</SelectItem>
              <SelectItem value="editor">Editor</SelectItem>
            </SelectContent>
          </Select>
          <Button
            variant="danger"
            size="icon-sm"
            onClick={onRemove}
            aria-label={`Remove ${label}`}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      {note && (
        <p className="text-[11px] text-amber-700 dark:text-amber-400">{note}</p>
      )}
    </div>
  );
}
