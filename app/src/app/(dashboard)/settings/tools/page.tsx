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
  Status,
} from "@neoboard/components";
import { List, ListRow, PageHeader } from "@neoboard/components/kit";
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

const COLUMNS = ["Tool", "Connection", "Parameters", "Created by", "State"];

const countOf = (n: number) => `${n} ${n === 1 ? "parameter" : "parameters"}`;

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
  const update = useUpdateTool();
  const remove = useDeleteTool();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [returnFocusTo, setReturnFocusTo] = useState<HTMLElement | null>(null);

  return (
    <ListRow
      title={tool.name}
      description={
        <>
          {tool.description}
          <span className="block text-xs text-muted-foreground">
            Query: {tool.templateName}
          </span>
        </>
      }
      meta={[
        `${tool.connectionName} (${connectionLabel})`,
        countOf(tool.paramNames.length),
        tool.createdByName ? `by ${tool.createdByName}` : "—",
        <Status key="state" tone={tool.enabled ? "good" : "none"}>
          {tool.enabled ? "On" : "Off"}
        </Status>,
      ]}
      menu={
        <>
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
              <DropdownMenuItem onClick={() => onEdit(tool)}>
                Edit
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() =>
                  update.mutate({ id: tool.id, enabled: !tool.enabled })
                }
              >
                {tool.enabled ? "Switch off" : "Switch on"}
              </DropdownMenuItem>
              <DropdownMenuItem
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
              remove.mutate(tool.id);
              setConfirmOpen(false);
            }}
          />
        </>
      }
    />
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
  const meta =
    "Saved queries an assistant can call by name at /api/mcp with an API key. Every tool runs read-only.";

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
          <List label="Tools" columns={COLUMNS}>
            {tools.map((tool) => (
              <ToolRow
                key={tool.id}
                tool={tool}
                connectionLabel={labelOf(tool.connectionType)}
                heading={headingRef}
                onEdit={(t) => setDialog({ open: true, tool: t })}
              />
            ))}
          </List>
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
