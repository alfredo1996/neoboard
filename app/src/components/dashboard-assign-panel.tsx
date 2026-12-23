"use client";

import { useState } from "react";
import { UserPlus } from "lucide-react";
import {
  useDashboardShares,
  useAssignDashboard,
  useRemoveDashboardShare,
} from "@/hooks/use-dashboards";
import { isEditorShareNoOp } from "@/lib/dashboard/share-role";
import {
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
  ShareRow,
} from "@neoboard/components";

interface DashboardAssignPanelProps {
  readonly dashboardId: string;
  readonly isPublic: boolean;
  readonly onTogglePublic: (value: boolean) => Promise<unknown>;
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

  // The switch shows the server's state, so a refusal only needs saying (#2790).
  async function handleTogglePublic(value: boolean) {
    setError(null);
    try {
      await onTogglePublic(value);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to change public access",
      );
    }
  }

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
            onCheckedChange={(value) => void handleTogglePublic(value)}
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
          <ShareRow
            key={share.id}
            name={share.userName}
            email={share.userEmail}
            role={share.role}
            note={
              isEditorShareNoOp(share.userRole, share.role)
                ? "Editor has no effect — this user’s Reader role blocks writes."
                : undefined
            }
            onRoleChange={(role) => {
              // Inline role change reuses the assign upsert (#1056).
              if (share.userEmail) {
                assign.mutate({ email: share.userEmail, role });
              }
            }}
            onRemove={() => removeShare.mutate(share.id)}
          />
        ))}
      </div>
    </div>
  );
}
