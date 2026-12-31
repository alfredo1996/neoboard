/**
 * The part of a dashboard import that does not depend on who asked for it: read
 * the file, then save the dashboard. The import route and the first-start step
 * (#2692) both go through here, so a file imports the same way from either.
 */
import { and, eq } from "drizzle-orm";
import type { db } from "@/lib/db";
import { dashboards, type DashboardLayoutV2 } from "@/lib/db/schema";
import { neoboardExportSchema } from "@/lib/dashboard/dashboard-import";
import {
  isNeoDashFormat,
  convertNeoDashWithNotes,
} from "@/lib/dashboard/neodash-converter";
import { cleanDashboardTags } from "@/lib/dashboard/dashboard-tags";
import { isContentOnlyChartType } from "@/lib/widget/content-only-chart";

/**
 * A NeoDash or NeoBoard file as a NeoBoard export. A NeoDash file names no
 * connection, so its widgets get `neoDashConnectionId`.
 */
export function readImportFile(payload: unknown, neoDashConnectionId: string) {
  if (isNeoDashFormat(payload)) {
    const { export: file, notes } = convertNeoDashWithNotes(
      payload,
      neoDashConnectionId,
    );
    return { ok: true as const, isNeoDash: true, file, notes };
  }
  const parsed = neoboardExportSchema.safeParse(payload);
  if (!parsed.success) return { ok: false as const, error: parsed.error };
  return {
    ok: true as const,
    isNeoDash: false,
    file: parsed.data,
    notes: [] as string[],
  };
}

type ImportedFile = Extract<
  ReturnType<typeof readImportFile>,
  { ok: true }
>["file"];

/**
 * Widgets that need a connection and have none. Content-only ones (markdown,
 * iframe) never had one, so counting them would report work that does not
 * exist (#1377).
 */
export function countUnassignedWidgets(layout: DashboardLayoutV2) {
  return layout.pages
    .flatMap((page) => page.widgets)
    .filter((w) => !w.connectionId && !isContentOnlyChartType(w.chartType))
    .length;
}

/** What the `dashboard.import` audit entry records. */
export function importAuditDetails(
  name: string,
  layout: DashboardLayoutV2,
  isNeoDash: boolean,
) {
  return {
    name,
    widgetCount: layout.pages.flatMap((page) => page.widgets).length,
    source: isNeoDash ? "neodash" : "neoboard",
  };
}

/**
 * Save an imported file as `userId`'s own dashboard. `executor` is the database,
 * or the transaction the caller is in.
 */
export async function insertImportedDashboard(
  executor: Pick<typeof db, "select" | "insert">,
  {
    file,
    layout,
    userId,
    tenantId,
    isPublic,
  }: {
    file: ImportedFile;
    layout: DashboardLayoutV2;
    userId: string;
    tenantId: string;
    isPublic: boolean;
  },
) {
  // Append "(imported)" only if the name already exists in this tenant.
  let name = file.dashboard.name;
  const [existing] = await executor
    .select({ id: dashboards.id })
    .from(dashboards)
    .where(and(eq(dashboards.name, name), eq(dashboards.tenantId, tenantId)))
    .limit(1);
  if (existing) {
    name = name + " (imported)";
  }

  const [created] = await executor
    .insert(dashboards)
    .values({
      userId,
      tenantId,
      name,
      description: file.dashboard.description ?? null,
      tags: cleanDashboardTags(file.dashboard.tags ?? []),
      layoutJson: layout,
      isPublic,
      updatedBy: userId,
    })
    .returning();

  return { created, name };
}
