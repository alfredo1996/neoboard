"use client";

import { useState } from "react";
import { UserPlus, Trash2 } from "lucide-react";
import {
  useDashboardShares,
  useAssignDashboard,
  useRemoveDashboardShare,
} from "@/hooks/use-dashboards";
import { isEditorShareNoOp } from "@/lib/dashboard/share-role";
import {
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Alert,
  AlertDescription,
  LoadingButton,
  Switch,
  Separator,
  Field,
} from "@neoboard/components";

interface DashboardAssignPanelProps {
  readonly dashboardId: string;
  readonly isPublic: boolean;
  readonly onTogglePublic: (value: boolean) => void;
}

export function DashboardAssignPanel({
  dashboardId,
  isPublic,
  onTogglePublic,
}: Readonly<DashboardAssignPanelProps>) {
  const { data: shares, isLoading } = useDashboardShares(dashboardId);
  const assign = useAssignDashboard(dashboardId);
  const removeShare = useRemoveDashboardShare(dashboardId);

  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"viewer" | "editor">("viewer");
  const [error, setError] = useState<string | null>(null);

  async function handleAssign(e: React.SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    try {
      await assign.mutateAsync({ email, role });
      setEmail("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to assign user");
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold">Access</h3>
        <div className="mt-3 flex items-center justify-between">
          <div className="space-y-0.5">
            <Label htmlFor="public-toggle" className="text-sm">
              Public access
            </Label>
            <p className="text-xs text-muted-foreground">
              Anyone in the organization can view this dashboard
            </p>
          </div>
          <Switch
            stateLabel
            id="public-toggle"
            checked={isPublic}
            onCheckedChange={onTogglePublic}
          />
        </div>
      </div>

      <Separator />

      <h3 className="text-sm font-semibold">People</h3>

      <form onSubmit={handleAssign} className="flex flex-wrap items-end gap-2">
        <Field label="Email" id="assign-email" className="w-full">
          <Input
            type="email"
            placeholder="user@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="h-8 text-sm"
          />
        </Field>
        <Field label="Role" id="assign-role" className="w-28">
          <Select
            value={role}
            onValueChange={(v) => setRole(v as "viewer" | "editor")}
          >
            <SelectTrigger className="h-8 text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="viewer">Viewer</SelectItem>
              <SelectItem value="editor">Editor</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <LoadingButton
          type="submit"
          size="sm"
          loading={assign.isPending}
          loadingText="Assigning..."
          className="h-8"
        >
          <UserPlus className="mr-1.5 h-3.5 w-3.5" />
          Assign
        </LoadingButton>
      </form>

      {error && (
        <Alert variant="destructive">
          <AlertDescription className="text-xs">{error}</AlertDescription>
        </Alert>
      )}

      <div className="space-y-2">
        {isLoading && (
          <p className="text-xs text-muted-foreground">Loading assignments…</p>
        )}
        {!isLoading && (!shares || shares.length === 0) && (
          <p className="text-xs text-muted-foreground">
            No users assigned yet.
          </p>
        )}
        {shares?.map((share) => (
          <div
            key={share.id}
            className="space-y-1 rounded border px-3 py-2 text-sm"
          >
            <div className="flex items-center justify-between gap-2">
              {/* truncate + title: a long email is clipped, not painted under the role select (#1776) */}
              <div
                className="min-w-0 flex-1 truncate"
                title={
                  share.userName
                    ? `${share.userName} (${share.userEmail})`
                    : (share.userEmail ?? undefined)
                }
              >
                <span className="font-medium">
                  {share.userName ?? share.userEmail}
                </span>
                {share.userName && (
                  <span className="ml-1 text-xs text-muted-foreground">
                    ({share.userEmail})
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {/* Inline role change reuses the assign upsert (#1056). */}
                <Select
                  value={share.role}
                  onValueChange={(v) => {
                    if (share.userEmail) {
                      assign.mutate({
                        email: share.userEmail,
                        role: v as "viewer" | "editor",
                      });
                    }
                  }}
                >
                  <SelectTrigger
                    className="h-7 w-24 text-xs"
                    aria-label={`Role for ${share.userEmail}`}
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
                  onClick={() => removeShare.mutate(share.id)}
                  aria-label={`Remove ${share.userEmail}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
            {isEditorShareNoOp(share.userRole, share.role) && (
              <p className="text-[11px] text-amber-600 dark:text-amber-500">
                Editor has no effect — this user’s Reader role blocks writes.
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
