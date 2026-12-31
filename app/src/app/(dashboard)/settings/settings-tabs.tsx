"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { ArrowUpRight } from "lucide-react";
import { cn, tabRowClass, tabTriggerClass } from "@neoboard/components";
import { useFeature, type FeatureId } from "@/hooks/use-features";
import { useCanManageTools } from "@/hooks/use-tools";
import { withBase } from "@/lib/base-path";

interface Tab {
  href: string;
  label: string;
  /** When set, the tab is only rendered if this feature is enabled. */
  requiresFeature?: FeatureId;
  /** Opens in a new tab via an anchor (e.g. the Swagger UI HTML route). */
  external?: boolean;
  /** Only admins see the tab (#2416). The API enforces it as well. */
  adminOnly?: boolean;
  /** Admins, and users an admin allowed to manage tools (#2419). */
  toolManagers?: boolean;
}

const tabs: Tab[] = [
  { href: "/settings/profile", label: "Profile" },
  { href: "/settings/api-keys", label: "API keys" },
  { href: "/settings/tools", label: "Tools", toolManagers: true },
  // Swagger UI lives at an API route, not a settings page — link out so the
  // OpenAPI docs are discoverable from the app (#1056).
  { href: "/api/docs", label: "API docs", external: true },
  {
    href: "/settings/model-provider",
    label: "AI provider",
    adminOnly: true,
  },
  { href: "/settings/system", label: "System", adminOnly: true },
  {
    href: "/settings/authentication",
    label: "Authentication",
    requiresFeature: "sso",
  },
];

export function SettingsTabs() {
  const pathname = usePathname();
  // Subscribe to features once; useFeature returns undefined during the
  // initial load — we hide gated tabs in that window to avoid a flicker of
  // enterprise UI on community installs.
  const ssoEnabled = useFeature("sso");
  const { data: session } = useSession();
  const isAdmin =
    (session?.user as { role?: string } | undefined)?.role === "admin";

  const canManageTools = useCanManageTools();

  const visibleTabs = tabs.filter((t) => {
    if (t.adminOnly && !isAdmin) return false;
    if (t.toolManagers && !isAdmin && !canManageTools) return false;
    if (!t.requiresFeature) return true;
    if (t.requiresFeature === "sso") return ssoEnabled === true;
    // Unknown feature gate: hide by default (safer than leak).
    return false;
  });

  return (
    // The library tab look (#2221): centred, no icons.
    <nav
      aria-label="Settings"
      className={cn(tabRowClass, "border-b-0 px-[var(--tabs-gutter,12px)]")}
    >
      {visibleTabs.map(({ href, label, external }) => {
        const active = !external && pathname === href;
        const state = active ? "active" : "inactive";
        if (external) {
          return (
            <a
              key={href}
              href={withBase(href)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${label} (opens in a new tab)`}
              data-state={state}
              className={tabTriggerClass}
            >
              {label}
              <ArrowUpRight className="h-3 w-3" aria-hidden />
            </a>
          );
        }
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            data-state={state}
            className={tabTriggerClass}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
