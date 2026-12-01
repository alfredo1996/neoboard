import { z } from "zod";
import { canonicalLocale } from "@neoboard/components/locale-tag";
import type { DashboardSettings } from "@/lib/db/schema";

const MIN_INTERVAL_SECONDS = 5;
const DEFAULT_INTERVAL_SECONDS = 60;

/**
 * Converts dashboard auto-refresh settings into a TanStack Query
 * `refetchInterval` value (milliseconds or `false` to disable).
 */
export function getRefetchInterval(
  settings?: DashboardSettings,
): number | false {
  if (!settings?.autoRefresh) return false;
  const rawSeconds =
    settings.refreshIntervalSeconds ?? DEFAULT_INTERVAL_SECONDS;
  const seconds = Number.isFinite(rawSeconds)
    ? rawSeconds
    : DEFAULT_INTERVAL_SECONDS;
  return Math.max(seconds, MIN_INTERVAL_SECONDS) * 1000;
}

/**
 * The settings after the auto-refresh choice, merged into the existing ones:
 * the view toolbar saves the whole `settings` object, so replacing it would
 * erase the locale (#2483).
 */
export function withRefreshInterval(
  settings: DashboardSettings,
  seconds: number | "off",
): DashboardSettings {
  if (seconds === "off") {
    const { refreshIntervalSeconds: _forgotten, ...rest } = settings;
    return { ...rest, autoRefresh: false };
  }
  return { ...settings, autoRefresh: true, refreshIntervalSeconds: seconds };
}

/**
 * A dashboard's settings as the PUT route and the import both accept them
 * (#2483). The locale is stored canonical (`it-it` becomes `it-IT`), and a tag
 * `Intl` cannot honour is refused, so a saved layout always reads the same.
 */
export const dashboardSettingsSchema = z.object({
  autoRefresh: z.boolean().optional(),
  refreshIntervalSeconds: z.number().min(5).optional(),
  locale: z
    .string()
    .transform((tag, ctx) => {
      const canonical = canonicalLocale(tag);
      if (!canonical) {
        ctx.addIssue({ code: "custom", message: "Not a supported locale tag" });
        return z.NEVER;
      }
      return canonical;
    })
    .optional(),
});
