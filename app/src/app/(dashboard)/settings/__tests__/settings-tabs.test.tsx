import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import React from "react";

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({
    href,
    children,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/settings/profile",
}));

// SSO feature off by default so the Authentication tab is hidden.
vi.mock("@/hooks/use-features", () => ({
  useFeature: () => false,
}));

let mockRole = "creator";
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { role: mockRole } } }),
}));

let mockCanManageTools = false;
vi.mock("@/hooks/use-tools", () => ({
  useCanManageTools: () => mockCanManageTools,
}));

import { SettingsTabs } from "../settings-tabs";

describe("SettingsTabs — Tools tab (#2419, AC2)", () => {
  it.each([
    ["an admin", "admin", false, "/settings/tools"],
    ["a creator allowed to manage tools", "creator", true, "/settings/tools"],
    ["a creator who is not", "creator", false, undefined],
    ["a reader", "reader", false, undefined],
  ])("%s: the Tools tab links to %s", (_n, role, manages, href) => {
    mockRole = role;
    mockCanManageTools = manages;
    render(<SettingsTabs />);
    const link = screen.queryByRole("link", { name: "Tools" });
    expect(link?.getAttribute("href")).toBe(href);
    mockRole = "creator";
    mockCanManageTools = false;
  });
});

describe("SettingsTabs — System tab (#2416)", () => {
  it("an admin sees it, linked to /settings/system", () => {
    mockRole = "admin";
    render(<SettingsTabs />);
    expect(screen.getByRole("link", { name: "System" })).toHaveAttribute(
      "href",
      "/settings/system",
    );
    mockRole = "creator";
  });

  it.each(["creator", "reader"])("a %s does not", (role) => {
    mockRole = role;
    render(<SettingsTabs />);
    expect(screen.queryByRole("link", { name: "System" })).toBeNull();
    mockRole = "creator";
  });
});

describe("SettingsTabs — AI provider tab (#2417)", () => {
  it("an admin sees it, linked to /settings/model-provider, before System", () => {
    mockRole = "admin";
    render(<SettingsTabs />);
    const names = screen
      .getAllByRole("link")
      .map((l) => l.textContent?.replace(/\s+/g, " ").trim());
    expect(screen.getByRole("link", { name: "AI provider" })).toHaveAttribute(
      "href",
      "/settings/model-provider",
    );
    expect(names.indexOf("AI provider")).toBe(names.indexOf("System") - 1);
    mockRole = "creator";
  });

  it.each(["creator", "reader"])("a %s does not", (role) => {
    mockRole = role;
    render(<SettingsTabs />);
    expect(screen.queryByRole("link", { name: "AI provider" })).toBeNull();
    mockRole = "creator";
  });
});

describe("SettingsTabs — API docs discoverability (#1056, #2255)", () => {
  it("renders an API docs link that opens /api/docs in a new tab", () => {
    render(<SettingsTabs />);
    const link = screen.getByRole("link", { name: /API docs/i });
    expect(link).toHaveAttribute("href", "/api/docs");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
  });

  it("under a sub-path, opens the API docs inside it (#2691)", () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/reports");
    render(<SettingsTabs />);
    expect(screen.getByRole("link", { name: /API docs/i })).toHaveAttribute(
      "href",
      "/reports/api/docs",
    );
    vi.unstubAllEnvs();
  });

  it("renders the Profile and API keys tabs as links to their routes (#2268)", () => {
    render(<SettingsTabs />);
    expect(screen.getByRole("link", { name: "Profile" })).toHaveAttribute(
      "href",
      "/settings/profile",
    );
    expect(screen.getByRole("link", { name: "API keys" })).toHaveAttribute(
      "href",
      "/settings/api-keys",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("marks only the current page's tab with aria-current=page", () => {
    render(<SettingsTabs />);
    expect(screen.getByRole("link", { name: "Profile" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "API keys" })).not.toHaveAttribute(
      "aria-current",
    );
    expect(screen.getByRole("link", { name: /API docs/i })).not.toHaveAttribute(
      "aria-current",
    );
  });
});

describe("SettingsTabs — the library tab look (#2221)", () => {
  it("names API docs as opening in a new tab", () => {
    render(<SettingsTabs />);
    expect(
      screen.getByRole("link", { name: "API docs (opens in a new tab)" }),
    ).toBeInTheDocument();
  });

  it("draws no icons on the tabs, only the arrow on API docs", () => {
    render(<SettingsTabs />);
    const nav = screen.getByRole("navigation", { name: "Settings" });
    expect(nav.querySelectorAll("svg")).toHaveLength(1);
    expect(
      screen.getByRole("link", { name: /API docs/i }).querySelector("svg"),
    ).not.toBeNull();
  });

  it("marks the current page's tab as the active tab", () => {
    render(<SettingsTabs />);
    expect(screen.getByRole("link", { name: "Profile" })).toHaveAttribute(
      "data-state",
      "active",
    );
    expect(screen.getByRole("link", { name: "API keys" })).toHaveAttribute(
      "data-state",
      "inactive",
    );
  });

  it("draws no hairline of its own: the page header owns the rule", () => {
    render(<SettingsTabs />);
    expect(screen.getByRole("navigation", { name: "Settings" })).toHaveClass(
      "border-b-0",
    );
  });
});
