"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { unwrapResponse } from "@/lib/api/api-client";
import type { McpToolParam } from "@/lib/db/schema";

/** A saved query published as an MCP tool, as the Tools tab lists it (#2419). */
export interface ToolListItem {
  id: string;
  slug: string;
  /** `saved_<slug>`, what an assistant sees. */
  name: string;
  description: string;
  enabled: boolean;
  templateId: string;
  templateName: string;
  connectionId: string;
  connectionName: string;
  connectionType: string;
  database: string | null;
  params: Record<string, McpToolParam>;
  /** The query's `$param_` names, in order. Never the query itself. */
  paramNames: string[];
  createdByName: string | null;
  createdAt: string | null;
  /** False when the tool is on a connection this person cannot use: the routes refuse them. */
  canChange: boolean;
}

export interface CreateToolInput {
  templateId: string;
  connectionId: string;
  database?: string | null;
  slug: string;
  description: string;
  params: Record<string, McpToolParam>;
}

export interface UpdateToolInput {
  description?: string;
  connectionId?: string;
  database?: string | null;
  params?: Record<string, McpToolParam>;
  enabled?: boolean;
}

/** A refusal the server pins to one field of the dialog. */
export class ToolFieldError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
  }
}

async function send<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json" },
  });
  if (res.status === 400) {
    const body = (await res.clone().json()) as {
      error?: { message?: string; details?: { field?: string } };
    };
    const field = body.error?.details?.field;
    if (field) throw new ToolFieldError(field, body.error?.message ?? "");
  }
  return unwrapResponse<T>(res);
}

export function useTools() {
  return useQuery<ToolListItem[]>({
    queryKey: ["tools"],
    queryFn: async () =>
      unwrapResponse<ToolListItem[]>(await fetch("/api/tools")),
  });
}

/** Library lists show a badge from the tools a template backs. */
function useInvalidateTools() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["tools"] }),
      queryClient.invalidateQueries({ queryKey: ["widget-templates"] }),
    ]);
}

export function useCreateTool() {
  const invalidate = useInvalidateTools();
  return useMutation({
    mutationFn: (input: CreateToolInput) =>
      send("/api/tools", { method: "POST", body: JSON.stringify(input) }),
    onSuccess: invalidate,
  });
}

export function useUpdateTool() {
  const invalidate = useInvalidateTools();
  return useMutation({
    mutationFn: ({ id, ...input }: UpdateToolInput & { id: string }) =>
      send(`/api/tools/${id}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    onSuccess: invalidate,
  });
}

export function useDeleteTool() {
  const invalidate = useInvalidateTools();
  return useMutation({
    mutationFn: (id: string) => send(`/api/tools/${id}`, { method: "DELETE" }),
    onSuccess: invalidate,
  });
}

/**
 * Whether the signed-in user manages tools, as the server decides it: the
 * Settings tab shows on this, and the routes refuse without it.
 */
export function useCanManageTools(): boolean {
  const { data } = useQuery<{ canManageTools: boolean }>({
    queryKey: ["me"],
    queryFn: async () =>
      unwrapResponse<{ canManageTools: boolean }>(await fetch("/api/users/me")),
    staleTime: 60_000,
  });
  return data?.canManageTools === true;
}
