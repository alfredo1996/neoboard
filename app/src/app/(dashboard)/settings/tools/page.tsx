"use client";

import {
  useRef,
  useState,
  type MouseEventHandler,
  type RefObject,
} from "react";
import { MoreHorizontal, Plus } from "lucide-react";
import { useSession } from "next-auth/react";
import {
  Button,
  ConfirmDialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  focusedMenuTrigger,
  Panel,
  Switch,
  useToast,
} from "@neoboard/components";
import { PageHeader } from "@neoboard/components/kit";
import { useConnectors } from "@/hooks/use-connectors";
import {
  useCanManageTools,
  useDeleteTool,
  useTools,
  useUpdateTool,
  type ToolListItem,
} from "@/hooks/use-tools";
import { returnFocus } from "@/lib/return-focus";
import { SettingsTabs } from "../settings-tabs";
import { useSettingsCrumb } from "../settings-crumb";
import { ToolDialog } from "./tool-dialog";
import { withBase } from "@/lib/base-path";

const countOf = (n: number) => `${n} ${n === 1 ? "parameter" : "parameters"}`;

const REFUSAL = "On a connection you cannot use: ask someone who can.";

function ToolRow({
  tool,
  connectionLabel,
  heading,
  onEdit,
}: Readonly<{
  tool: ToolListItem;
  connectionLabel: string;
  heading: RefObject<HTMLHeadingElement | null>;
  onEdit: (tool: ToolListItem) => void;
}>) {
  const { toast } = useToast();
  const update = useUpdateTool();
  const remove = useDeleteTool();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [returnFocusTo, setReturnFocusTo] = useState<HTMLElement | null>(null);

  // A refusal is said, never swallowed: the row would keep looking as it did.
  const fail = (title: string) => (err: unknown) =>
    toast({
      title,
      description: err instanceof Error ? err.message : "Something went wrong.",
      variant: "destructive",
    });

  const meta = [
    `Query: ${tool.templateName}`,
    `${tool.connectionName} (${connectionLabel})`,
    countOf(tool.paramNames.length),
    tool.createdByName ? `by ${tool.createdByName}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <li className="flex items-center gap-4 px-4 py-3">
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="break-all font-mono text-sm font-medium">{tool.name}</p>
        <p className="text-sm text-foreground-2">{tool.description}</p>
        <p className="text-xs text-muted-foreground">{meta}</p>
        {!tool.canChange && (
          <p className="text-xs text-muted-foreground">{REFUSAL}</p>
        )}
      </div>
      <Switch
        stateLabel
        aria-label={tool.name}
        checked={tool.enabled}
        disabled={!tool.canChange}
        onCheckedChange={(enabled) =>
          update
            .mutateAsync({ id: tool.id, enabled })
            .catch(fail("Failed to switch the tool"))
        }
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            aria-label={`Tool actions for ${tool.name}`}
          >
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            disabled={!tool.canChange}
            onClick={() => onEdit(tool)}
          >
            Edit
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!tool.canChange}
            className="text-destructive focus:text-destructive"
            onClick={() => {
              setReturnFocusTo(focusedMenuTrigger());
              setConfirmOpen(true);
            }}
          >
            Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        action="Delete"
        object="tool"
        name={tool.name}
        consequences="Assistants can no longer call it. The saved query stays in the library."
        returnFocusTo={returnFocusTo}
        onConfirm={() => {
          setReturnFocusTo(heading.current);
          remove.mutateAsync(tool.id).catch(fail("Failed to delete the tool"));
          setConfirmOpen(false);
        }}
      />
    </li>
  );
}

export default function ToolsPage() {
  const { data: session } = useSession();
  const isAdmin = session?.user?.role === "admin";
  const manages = useCanManageTools();
  const canManage = isAdmin || manages;
  const { data: tools = [], isLoading } = useTools();
  const { data: connectors = [] } = useConnectors();
  const [dialog, setDialog] = useState<
    { open: false } | { open: true; tool?: ToolListItem }
  >({ open: false });
  const [returnFocusTo, setReturnFocusTo] = useState<HTMLElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const settingsCrumb = useSettingsCrumb();

  const openNew: MouseEventHandler<HTMLButtonElement> = (e) => {
    setReturnFocusTo(e.currentTarget);
    setDialog({ open: true });
  };
  const newButton = (variant: "primary" | "secondary") => (
    <Button variant={variant} onClick={openNew}>
      <Plus className="mr-2 h-4 w-4" />
      New tool
    </Button>
  );

  const labelOf = (type: string) =>
    connectors.find((c) => c.type === type)?.label ?? type;
  const meta = `Saved queries an assistant can call by name at ${withBase("/api/mcp")} with an API key. Every tool runs read-only.`;

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        breadcrumb={[settingsCrumb, { label: "Tools" }]}
        title="Tools"
        titleRef={headingRef}
        meta={meta}
        actions={canManage ? newButton("primary") : undefined}
        tabs={<SettingsTabs />}
      />

      <div className="flex-1 space-y-4 bg-page-ground p-4 md:p-7">
        {!canManage && (
          <EmptyState
            title="You can't manage tools"
            description="Ask an admin to allow it on the Users page."
          />
        )}

        {canManage && isLoading && (
          <div className="flex items-center justify-center py-12">
            <div className="h-6 w-6 animate-spin rounded-full border-4 border-primary border-t-transparent" />
          </div>
        )}

        {canManage && !isLoading && tools.length === 0 && (
          <EmptyState
            title="No tools yet"
            description="Publish a saved query from the Widget Library as a tool an assistant can call."
            action={newButton("secondary")}
          />
        )}

        {canManage && !isLoading && tools.length > 0 && (
          <Panel>
            <ul aria-label="Tools" className="divide-y divide-rule">
              {tools.map((tool) => (
                <ToolRow
                  key={tool.id}
                  tool={tool}
                  connectionLabel={labelOf(tool.connectionType)}
                  heading={headingRef}
                  onEdit={(t) => setDialog({ open: true, tool: t })}
                />
              ))}
            </ul>
          </Panel>
        )}
      </div>

      {dialog.open && (
        <ToolDialog
          // A fresh form for each tool: its fields start from the tool.
          key={dialog.tool?.id ?? "new"}
          open
          tool={dialog.tool}
          onClose={() => setDialog({ open: false })}
          onCloseAutoFocus={() =>
            returnFocus(returnFocusTo, headingRef.current)
          }
        />
      )}
    </div>
  );
}
