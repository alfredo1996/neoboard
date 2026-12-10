"use client";

import { useMemo, useState } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@neoboard/components";
import type { McpToolParam } from "@/lib/db/schema";
import { useConnections } from "@/hooks/use-connections";
import { useConnectors } from "@/hooks/use-connectors";
import { DatabaseSelector } from "@/components/widget-editor/database-selector";
import { useWidgetTemplates } from "@/hooks/use-widget-templates";
import {
  ToolFieldError,
  useCreateTool,
  useUpdateTool,
  type ToolListItem,
} from "@/hooks/use-tools";
import {
  TOOL_PREFIX,
  proposeSlug,
  queryParamNames,
} from "@/lib/mcp/tool-params";

const TYPE_LABELS: Record<McpToolParam["type"], string> = {
  text: "Text",
  number: "Number",
  boolean: "Yes / no",
};

/** Default connection choice for a "no connection kind" sentinel in Select. */
const DEFAULT_DB = "";

interface ToolDialogProps {
  open: boolean;
  /** The tool being edited; absent for a new one. */
  tool?: ToolListItem;
  onClose: () => void;
  onCloseAutoFocus?: () => void;
}

/** What an edit changed: the audit row and the template check follow what is sent. */
function changedFields(
  tool: ToolListItem,
  next: {
    connectionId: string;
    database: string | null;
    description: string;
    params: Record<string, McpToolParam>;
  },
) {
  const out: Partial<typeof next> = {};
  if (next.connectionId !== tool.connectionId) {
    out.connectionId = next.connectionId;
  }
  if (next.database !== tool.database) out.database = next.database;
  if (next.description !== tool.description) {
    out.description = next.description;
  }
  if (JSON.stringify(next.params) !== JSON.stringify(tool.params)) {
    out.params = next.params;
  }
  return out;
}

export function ToolDialog({
  open,
  tool,
  onClose,
  onCloseAutoFocus,
}: Readonly<ToolDialogProps>) {
  const editing = tool !== undefined;
  const { data: templates = [] } = useWidgetTemplates();
  const { data: connections = [] } = useConnections();
  const { data: connectors = [] } = useConnectors();
  const create = useCreateTool();
  const update = useUpdateTool();

  const [templateId, setTemplateId] = useState(tool?.templateId ?? "");
  const [connectionId, setConnectionId] = useState(tool?.connectionId ?? "");
  const [database, setDatabase] = useState(tool?.database ?? DEFAULT_DB);
  const [slug, setSlug] = useState(tool?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(editing);
  const [description, setDescription] = useState(tool?.description ?? "");
  const [params, setParams] = useState<Record<string, McpToolParam>>(
    tool?.params ?? {},
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);

  // Only a query that reads: a form is not offered (it is the only widget that writes).
  const offered = useMemo(
    () => templates.filter((t) => t.chartType !== "form" && t.query.trim()),
    [templates],
  );
  const template = templates.find((t) => t.id === templateId);
  const names = useMemo(
    () =>
      template ? queryParamNames(template.query) : (tool?.paramNames ?? []),
    [template, tool],
  );
  // Of the kind the query is written for; a query written for none fits all.
  const usable = connections.filter(
    (c) => !template?.connectorType || c.type === template.connectorType,
  );
  const picked = connections.find((c) => c.id === connectionId);
  const labelOf = (type: string) =>
    connectors.find((c) => c.type === type)?.label ?? type;

  const pickConnection = (id: string) => {
    setConnectionId(id);
    // A database only means something where the connection allows one per query.
    if (!connections.find((c) => c.id === id)?.allowPerCardDb) {
      setDatabase(DEFAULT_DB);
    }
  };

  const pickTemplate = (id: string) => {
    setTemplateId(id);
    const picked = templates.find((t) => t.id === id);
    if (picked && !slugTouched) setSlug(proposeSlug(picked.name));
    const kind = picked?.connectorType;
    const current = connections.find((c) => c.id === connectionId);
    if (kind && current && current.type !== kind) setConnectionId("");
  };

  const setParam = (name: string, patch: Partial<McpToolParam>) =>
    setParams((p) => ({
      ...p,
      [name]: {
        ...p[name],
        ...patch,
        type: patch.type ?? p[name]?.type ?? "text",
      },
    }));

  const pending = create.isPending || update.isPending;
  const ready =
    description.trim() !== "" &&
    connectionId !== "" &&
    // Until the connection is known its database setting is too: saving now would clear it.
    picked !== undefined &&
    (editing || (templateId !== "" && slug !== ""));

  const submit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrors({});
    setFailure(null);
    const shared = {
      connectionId,
      database: picked?.allowPerCardDb ? database.trim() || null : null,
      description: description.trim(),
      params,
    };
    try {
      if (tool) {
        await update.mutateAsync({
          id: tool.id,
          ...changedFields(tool, shared),
        });
      } else await create.mutateAsync({ templateId, slug, ...shared });
      onClose();
    } catch (error) {
      if (error instanceof ToolFieldError) {
        setErrors({ [error.field]: error.message });
      } else {
        setFailure(
          error instanceof Error ? error.message : "Something went wrong.",
        );
      }
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{editing ? "Edit tool" : "New tool"}</DialogTitle>
          <DialogDescription>
            Read-only: the database refuses any write this query attempts.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <Field
            label="Saved query"
            help="A Widget Library template that has a query. Forms are not offered: tools only read."
            error={errors.templateId}
          >
            <Select
              value={templateId}
              onValueChange={pickTemplate}
              disabled={editing}
            >
              <SelectTrigger>
                <SelectValue
                  placeholder={
                    editing ? tool.templateName : "Choose a saved query"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {offered.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <Field label="Connection" error={errors.connectionId}>
            <Select value={connectionId} onValueChange={pickConnection}>
              <SelectTrigger>
                <SelectValue placeholder="Choose a connection" />
              </SelectTrigger>
              <SelectContent>
                {usable.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name} ({labelOf(c.type)})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          {picked?.allowPerCardDb && (
            <DatabaseSelector
              connectionId={picked.id}
              database={database}
              onDatabaseChange={setDatabase}
            />
          )}

          <Field
            label="Tool name"
            help="Lower-case letters, digits and underscores. Unique in your workspace."
            error={errors.slug}
          >
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-sm text-muted-foreground">
                {TOOL_PREFIX}
              </span>
              <Input
                value={slug}
                disabled={editing}
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlug(e.target.value);
                }}
              />
            </div>
          </Field>

          <Field
            label="Description"
            help="One sentence. The assistant reads it to decide when to call the tool."
            error={errors.description}
          >
            <Textarea
              value={description}
              maxLength={300}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>

          {names.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Parameters</legend>
              {names.map((name) => (
                <div
                  key={name}
                  className="grid grid-cols-[6rem_8rem_1fr] items-center gap-2"
                  data-testid={`param-row-${name}`}
                >
                  <code className="truncate text-sm">{name}</code>
                  <Select
                    value={params[name]?.type ?? "text"}
                    onValueChange={(type) =>
                      setParam(name, { type: type as McpToolParam["type"] })
                    }
                  >
                    <SelectTrigger aria-label={`Type of ${name}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(TYPE_LABELS).map(([value, label]) => (
                        <SelectItem key={value} value={value}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    aria-label={`Description of ${name}`}
                    placeholder="Description (optional)"
                    maxLength={200}
                    value={params[name]?.description ?? ""}
                    onChange={(e) =>
                      setParam(name, { description: e.target.value })
                    }
                  />
                </div>
              ))}
              <p className="text-xs text-muted-foreground">
                One row for each $param_ name in the query. Types: Text, Number,
                Yes / no.
              </p>
            </fieldset>
          )}

          {failure && <p className="text-sm text-destructive">{failure}</p>}
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!ready || pending}>
              {editing ? "Save tool" : "Create tool"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
