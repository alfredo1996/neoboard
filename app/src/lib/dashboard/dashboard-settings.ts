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
