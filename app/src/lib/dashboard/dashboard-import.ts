import { z } from "zod";
// Relative, not "@/": the root scripts suite imports this file without the app alias.
import { dashboardTagsSchema } from "./dashboard-tags";
import { dashboardSettingsSchema } from "./dashboard-settings";
import type { DashboardLayoutV2 } from "@/lib/db/schema";

// ---------------------------------------------------------------------------
// Widget settings sub-schemas (strict validation for known settings fields)
// ---------------------------------------------------------------------------

export const stylingRuleSchema = z.object({
  id: z.string(),
  column: z.string().optional(),
  operator: z.string(),
  value: z.union([z.number(), z.string()]),
  valueTo: z.union([z.number(), z.string()]).optional(),
  parameterRef: z.string().optional(),
  parameterRefTo: z.string().optional(),
  color: z.string(),
  target: z.enum(["color", "backgroundColor", "textColor"]).optional(),
  bold: z.boolean().optional(),
});

export const stylingConfigSchema = z.object({
  enabled: z.boolean(),
  rules: z.array(stylingRuleSchema),
});

export const colorScaleSchema = z.object({
  column: z.string(),
  minColor: z.string(),
  maxColor: z.string(),
});

export const conditionalFormattingSchema = z.object({
  colorScales: z.array(colorScaleSchema).optional(),
});

// ---------------------------------------------------------------------------
// Widget + layout schemas
// ---------------------------------------------------------------------------

/** Keys that belong inside chartOptions, NOT at the settings root. */
const CHART_OPTION_KEYS = new Set([
  "colorPalette",
  "colorblindMode",
  "donut",
  "smooth",
  "area",
  "showValues",
  "showLegend",
  "showLabels",
  "enableSorting",
  "enablePagination",
  "pageSize",
  "orientation",
  "barWidth",
  "barGap",
  "labelPosition",
  "filled",
  "shape",
  "enableGrouping",
  "groupBy",
  "hiddenColumns",
  "aggregationFn",
  "enableColumnResizing",
  "enableGlobalFilter",
  "enableColumnFilters",
  "enableSelection",
]);

const widgetSettingsSchema = z
  .object({
    stylingConfig: stylingConfigSchema.optional(),
    conditionalFormatting: conditionalFormattingSchema.optional(),
  })
  .passthrough()
  .superRefine((val, ctx) => {
    // A selector's empty value is "" or [] and nothing else (#2683).
    const emptyValue = (val.chartOptions as Record<string, unknown> | undefined)
      ?.emptyValue;
    const emptyOk =
      emptyValue === undefined ||
      emptyValue === "" ||
      (Array.isArray(emptyValue) && emptyValue.length === 0);
    if (!emptyOk) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '"emptyValue" must be "" or []',
        path: ["chartOptions", "emptyValue"],
      });
    }
    for (const key of Object.keys(val)) {
      if (CHART_OPTION_KEYS.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `"${key}" should be inside settings.chartOptions, not at the settings root`,
          path: [key],
        });
      }
    }
  });

const widgetSchema = z
  .object({
    id: z.string(),
    chartType: z.string().min(1),
    connectionId: z.string(),
    query: z.string(),
    settings: widgetSettingsSchema.optional(),
  })
  .passthrough();

const gridLayoutItemSchema = z
  .object({
    i: z.string(),
    x: z.number(),
    y: z.number(),
    w: z.number(),
    h: z.number(),
  })
  .passthrough();

const pageSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    widgets: z.array(widgetSchema),
    gridLayout: z.array(gridLayoutItemSchema),
  })
  .passthrough();

export const dashboardLayoutSchema = z
  .object({
    version: z.literal(2),
    pages: z.array(pageSchema),
    settings: dashboardSettingsSchema.optional(),
  })
  .passthrough();

export const neoboardExportSchema = z
  .object({
    formatVersion: z.literal(1),
    exportedAt: z.string(),
    dashboard: z.object({
      name: z.string().min(1),
      description: z.string().nullable().optional(),
      // Absent in an older export and in a NeoDash file (#1692).
      tags: dashboardTagsSchema.optional(),
    }),
    connections: z.record(
      z.string(),
      z.object({
        name: z.string(),
        type: z.string(),
      }),
    ),
    layout: dashboardLayoutSchema,
  })
  .superRefine((file, ctx) => {
    // `connections` indexes the file's source keys: a widget naming any other
    // id would be saved with it and never counted as unassigned (#1999).
    file.layout.pages.forEach((page, p) => {
      page.widgets.forEach((widget, w) => {
        const id = widget.connectionId;
        if (id && !Object.hasOwn(file.connections, id)) {
          ctx.addIssue({
            code: "custom",
            path: ["layout", "pages", p, "widgets", w, "connectionId"],
            message: `"${id}" is not a key of connections`,
          });
        }
      });
    });
  });

export type NeoboardExportInput = z.infer<typeof neoboardExportSchema>;

/**
 * Validate a dashboard layout object against the schema.
 * Returns the validated layout or throws with descriptive errors.
 */
export function validateDashboardLayout(layout: unknown): DashboardLayoutV2 {
  return dashboardLayoutSchema.parse(layout) as DashboardLayoutV2;
}

export function applyConnectionMapping(
  layout: DashboardLayoutV2,
  mapping: Record<string, string>,
): DashboardLayoutV2 {
  return {
    ...layout,
    pages: layout.pages.map((page) => ({
      ...page,
      widgets: page.widgets.map((widget) => ({
        ...widget,
        connectionId:
          widget.connectionId && mapping[widget.connectionId] !== undefined
            ? mapping[widget.connectionId]
            : widget.connectionId,
      })),
      gridLayout: page.gridLayout.map((item) => ({ ...item })),
    })),
  };
}
