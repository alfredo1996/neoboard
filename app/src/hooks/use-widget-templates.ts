"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { unwrapFullResponse, unwrapResponse } from "@/lib/api/api-client";
import type { WidgetTemplate } from "@/lib/db/schema";

export interface WidgetTemplateFilters {
  chartType?: string;
  connectorType?: string;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  return unwrapResponse<T>(res);
}

type TemplateRow = WidgetTemplate & { toolNames?: string[] };

/** Asked for per page; the server may grant less (its MAX_LIMIT), and the hook steps by what it granted. */
const LIST_PAGE_SIZE = 1000;

/** Every template of the workspace, across as many pages as `meta.total` says (#2648). */
async function loadAllTemplates(
  filters: URLSearchParams,
): Promise<TemplateRow[]> {
  const page = async (offset: number) => {
    const qs = new URLSearchParams(filters);
    qs.set("limit", String(LIST_PAGE_SIZE));
    qs.set("offset", String(offset));
    return unwrapFullResponse<TemplateRow[]>(
      await fetch(`/api/widget-templates?${qs}`),
    );
  };
  const first = await page(0);
  const total = Number(first.meta?.total ?? first.data.length);
  const step = Number(first.meta?.limit) || first.data.length;
  const offsets: number[] = [];
  for (let o = step; step > 0 && o < total; o += step) offsets.push(o);
  const rest = await Promise.all(offsets.map(page));
  const rows = [first, ...rest].flatMap((p) => p.data);
  return [...new Map(rows.map((t) => [t.id, t])).values()];
}

export function useWidgetTemplates(
  filters?: WidgetTemplateFilters,
  /** `enabled: false` skips the request — dashboard view mode has no use for it. */
  options?: { enabled?: boolean },
) {
  const params = new URLSearchParams();
  if (filters?.chartType) params.set("chartType", filters.chartType);
  if (filters?.connectorType)
    params.set("connectorType", filters.connectorType);

  return useQuery<(WidgetTemplate & { toolNames?: string[] })[]>({
    queryKey: ["widget-templates", filters],
    queryFn: () => loadAllTemplates(params),
    enabled: options?.enabled ?? true,
  });
}

export interface CreateWidgetTemplateInput {
  name: string;
  description?: string;
  tags?: string[];
  chartType: string;
  /** Absent when the widget needs no connection (#1900). */
  connectorType?: string;
  connectionId?: string;
  query?: string;
  params?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  previewImageUrl?: string;
}

export interface UpdateWidgetTemplateInput {
  name?: string;
  description?: string;
  tags?: string[];
  chartType?: string;
  connectorType?: string;
  connectionId?: string | null;
  query?: string;
  params?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  previewImageUrl?: string;
}

export function useCreateWidgetTemplate() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: CreateWidgetTemplateInput) =>
      fetchJson<WidgetTemplate>("/api/widget-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["widget-templates"] });
    },
  });
}

export function useUpdateWidgetTemplate() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      id,
      ...input
    }: UpdateWidgetTemplateInput & { id: string }) =>
      fetchJson<WidgetTemplate>(`/api/widget-templates/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["widget-templates"] });
    },
  });
}

export function useDeleteWidgetTemplate() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) =>
      fetchJson<{ success: boolean }>(`/api/widget-templates/${id}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["widget-templates"] });
    },
  });
}
