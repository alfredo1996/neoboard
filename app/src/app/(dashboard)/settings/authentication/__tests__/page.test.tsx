import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  act,
  fireEvent,
  render as rtlRender,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import type { ConfirmDialogProps } from "@neoboard/components";
import type { PageHeaderProps } from "@neoboard/components/kit";
import {
  MockDialog,
  MockDialogContent,
} from "@/__tests__/helpers/dialog-mocks";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockUseSsoProviders = vi.fn();
const mockCreateMutate = vi.fn();
const mockDeleteMutate = vi.fn();

// Auth.js's own provider listing. The sub-path is not a supported deployment:
// it only rules out a URI built from an origin by hand (#2842).
const AUTH_BASE = "https://boards.example.com/neoboard/auth/callback/";
const mockGetProviders = vi.fn();
vi.mock("next-auth/react", () => ({
  getProviders: () => mockGetProviders(),
}));

function render(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retryDelay: 0 } },
  });
  return rtlRender(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

vi.mock("@/hooks/use-sso-providers", () => ({
  useSsoProviders: () => mockUseSsoProviders(),
  useCreateSsoProvider: () => ({
    mutateAsync: mockCreateMutate,
    isPending: false,
    error: null,
    reset: vi.fn(),
  }),
  useDeleteSsoProvider: () => ({
    mutate: mockDeleteMutate,
    isPending: false,
  }),
}));

// FeatureGate: default to rendering children (feature enabled). Override
// `mockSsoEnabled = false` to test the disabled path.
let mockSsoEnabled: boolean | undefined = true;
vi.mock("@/components/feature-gate", () => ({
  FeatureGate: ({
    children,
    fallback,
  }: {
    feature: string;
    children: React.ReactNode;
    fallback?: React.ReactNode;
  }) => {
    if (mockSsoEnabled === true) return <>{children}</>;
    return <>{fallback ?? null}</>;
  },
}));

vi.mock("@/components/enterprise-required-empty-state", () => ({
  EnterpriseRequiredEmptyState: ({ feature }: { feature: string }) => (
    <div data-testid="enterprise-required" data-feature={feature}>
      Enterprise feature required: {feature}
    </div>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/settings/authentication",
}));

vi.mock("@neoboard/components/kit", () => ({
  PageHeader: ({ title, meta, actions, titleRef, tabs }: PageHeaderProps) => (
    <div data-testid="page-header">
      {tabs}
      <h1 ref={titleRef} tabIndex={-1}>
        {title}
      </h1>
      <p>{meta}</p>
      {actions}
    </div>
  ),
}));

vi.mock("../../settings-tabs", () => ({
  SettingsTabs: () => <nav aria-label="Settings" />,
}));

vi.mock("@neoboard/components", async () => ({
  CopyButton: ({
    value,
    "aria-label": ariaLabel,
  }: {
    value: string;
    "aria-label"?: string;
  }) => <button type="button" aria-label={ariaLabel} data-value={value} />,
  Field: (await import("@/__tests__/helpers/field-stub")).FieldStub,
  Button: ({
    children,
    onClick,
    disabled,
    ...rest
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: string;
    size?: string;
  }) => (
    <button onClick={onClick} disabled={disabled} {...rest}>
      {children}
    </button>
  ),
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input {...props} />
  ),
  Label: ({
    children,
    ...props
  }: React.LabelHTMLAttributes<HTMLLabelElement>) => (
    <label {...props}>{children}</label>
  ),
  Status: ({
    children,
    tone,
  }: {
    children: React.ReactNode;
    tone?: string;
  }) => <span data-tone={tone}>{children}</span>,
  Switch: ({
    checked,
    onCheckedChange,
    "aria-labelledby": labelledBy,
    "aria-describedby": describedBy,
  }: {
    checked: boolean;
    onCheckedChange: (v: boolean) => void;
    "aria-labelledby"?: string;
    "aria-describedby"?: string;
  }) => (
    <button
      role="switch"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-checked={checked}
      onClick={() => onCheckedChange(!checked)}
    >
      {checked ? "On" : "Off"}
    </button>
  ),
  Select: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectContent: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  SelectItem: ({
    children,
    value,
  }: {
    children: React.ReactNode;
    value: string;
  }) => <option value={value}>{children}</option>,
  SelectTrigger: ({
    children,
    ...props
  }: {
    children: React.ReactNode;
    "aria-labelledby"?: string;
    "aria-describedby"?: string;
  }) => (
    <button type="button" role="combobox" {...props}>
      {children}
    </button>
  ),
  SelectValue: () => null,
  EmptyState: ({
    title,
    description,
    action,
  }: {
    icon: React.ReactNode;
    title: string;
    description: string;
    action: React.ReactNode;
  }) => (
    <div data-testid="empty-state">
      <p>{title}</p>
      <p>{description}</p>
      {action}
    </div>
  ),
  // Hands focus back after the render that closes it, as Radix does.
  ConfirmDialog: function ConfirmDialog({
    open,
    onOpenChange,
    onConfirm,
    action,
    name,
    returnFocusTo,
  }: ConfirmDialogProps) {
    React.useEffect(() => {
      if (!open) returnFocusTo?.focus();
    }, [open, returnFocusTo]);
    return open ? (
      <div data-testid="confirm-dialog">
        <p>{`${action} ${name ?? ""}?`}</p>
        <button onClick={() => onOpenChange(false)}>Cancel</button>
        <button onClick={onConfirm}>Confirm</button>
      </div>
    ) : null;
  },
  Dialog: MockDialog,
  DialogContent: MockDialogContent,
  DialogHeader: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: ({ children }: { children: React.ReactNode }) => (
    <h2>{children}</h2>
  ),
  DialogDescription: ({
    children,
  }: {
    children: React.ReactNode;
    className?: string;
  }) => <p>{children}</p>,
  DialogFooter: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PasswordInput: (props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input {...props} type="password" />
  ),
}));

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("AuthenticationPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSsoEnabled = true;
    mockGetProviders.mockResolvedValue({
      credentials: { callbackUrl: AUTH_BASE + "credentials" },
    });
  });

  it("renders enterprise-required empty state on community edition", async () => {
    mockSsoEnabled = false;
    mockUseSsoProviders.mockReturnValue({ data: undefined, isLoading: false });

    const { default: Page } = await import("../page");
    render(<Page />);

    // The page is reachable by URL only: no tab strip, the SSO subtitle (#2339).
    expect(screen.getByTestId("page-header")).toBeInTheDocument();
    expect(
      screen.queryByRole("navigation", { name: "Settings" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "Configure single sign-on (SSO) providers for your organization.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId("enterprise-required")).toBeInTheDocument();
    expect(screen.getByTestId("enterprise-required")).toHaveAttribute(
      "data-feature",
      "sso",
    );
    // The community page must NOT render the SSO management UI
    expect(screen.queryByText("Add SSO Provider")).not.toBeInTheDocument();
  });

  it("shows loading spinner when fetching", async () => {
    mockUseSsoProviders.mockReturnValue({
      data: undefined,
      isLoading: true,
    });

    const { default: Page } = await import("../page");
    render(<Page />);

    expect(screen.getByText("Authentication")).toBeInTheDocument();
    expect(screen.queryByTestId("empty-state")).not.toBeInTheDocument();
  });

  it("shows empty state when no providers", async () => {
    mockUseSsoProviders.mockReturnValue({
      data: [],
      isLoading: false,
    });

    const { default: Page } = await import("../page");
    render(<Page />);

    expect(screen.getByTestId("empty-state")).toBeInTheDocument();
    expect(screen.getByText("No SSO providers")).toBeInTheDocument();
  });

  it("renders provider list when providers exist", async () => {
    mockUseSsoProviders.mockReturnValue({
      data: [
        {
          id: "sso-1",
          name: "Company SSO",
          protocol: "oidc",
          issuer: "https://idp.example.com",
          clientId: "c",
          scopes: "openid",
          claimMappings: null,
          autoProvision: true,
          defaultRole: "creator",
          enforceSso: false,
          enabled: true,
          createdAt: "2026-01-01",
          updatedAt: "2026-01-01",
        },
      ],
      isLoading: false,
    });

    const { default: Page } = await import("../page");
    render(<Page />);

    expect(screen.getByText("Company SSO")).toBeInTheDocument();
    expect(screen.getByText("https://idp.example.com")).toBeInTheDocument();
    expect(screen.getByText("Enabled")).toHaveAttribute("data-tone", "good");
    expect(screen.getByText("creator")).toBeInTheDocument();
  });

  it("shows each provider's redirect URI, ready to copy (#2842)", async () => {
    // Disabled rows too: Auth.js lists enabled providers only.
    mockUseSsoProviders.mockReturnValue({
      data: [
        { id: "a1", name: "Okta", enabled: true },
        { id: "b2", name: "Entra", enabled: false },
      ],
      isLoading: false,
    });

    const { default: Page } = await import("../page");
    render(<Page />);

    for (const [name, id] of [
      ["Okta", "a1"],
      ["Entra", "b2"],
    ]) {
      const uri = `${AUTH_BASE}sso-${id}`;
      expect(await screen.findByText(uri)).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: `Copy redirect URI for ${name}` }),
      ).toHaveAttribute("data-value", uri);
    }
  });

  it("retries a failed provider listing, then says the URI could not be loaded (#2842)", async () => {
    // getProviders() answers null on any error instead of throwing.
    mockGetProviders.mockResolvedValue(null);
    mockUseSsoProviders.mockReturnValue({
      data: [{ id: "a1", name: "Okta", enabled: true }],
      isLoading: false,
    });

    const { default: Page } = await import("../page");
    render(<Page />);

    expect(
      await screen.findByText(
        "The redirect URI could not be loaded. Reload the page.",
      ),
    ).toBeInTheDocument();
    expect(mockGetProviders).toHaveBeenCalledTimes(4);
    expect(
      screen.queryByRole("button", { name: /^Copy redirect URI/ }),
    ).not.toBeInTheDocument();
  });

  it("marks the fields the form accepts empty as optional (#2217)", async () => {
    mockUseSsoProviders.mockReturnValue({ data: [], isLoading: false });
    const { default: Page } = await import("../page");
    render(<Page />);
    const user = userEvent.setup();
    await user.click(screen.getAllByText("Add Provider")[0]);
    await user.type(screen.getByLabelText(/IdP Claim Key/), "groups");
    for (const name of [
      "Scopes",
      "IdP Claim Key",
      "Admin",
      "Creator",
      "Reader",
    ]) {
      expect(screen.getByLabelText(`${name} (optional)`)).toBeInTheDocument();
    }
    expect(screen.getByLabelText("Client ID")).toBeInTheDocument();
  });

  it("names and describes both provisioning switches (#2276)", async () => {
    mockUseSsoProviders.mockReturnValue({ data: [], isLoading: false });
    const { default: Page } = await import("../page");
    render(<Page />);
    const user = userEvent.setup();
    await user.click(screen.getAllByText("Add Provider")[0]);
    for (const [name, help] of [
      [
        "Auto-provision new users",
        "Automatically create accounts for new SSO users.",
      ],
      [
        "Enforce SSO",
        "Only the bootstrap admin can still sign in with a password. Sign-up is off.",
      ],
    ]) {
      expect(screen.getByRole("switch", { name })).toHaveAccessibleDescription(
        help,
      );
    }
    expect(
      screen.getByRole("combobox", { name: "Default role" }),
    ).toHaveAccessibleDescription(
      "Role assigned when no claim mapping matches.",
    );
  });

  it("opens add dialog when Add Provider is clicked", async () => {
    mockUseSsoProviders.mockReturnValue({ data: [], isLoading: false });

    const { default: Page } = await import("../page");
    render(<Page />);

    const user = userEvent.setup();
    const addButtons = screen.getAllByText("Add Provider");
    await user.click(addButtons[0]);

    expect(screen.getByText("Add SSO Provider")).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText("https://idp.example.com"),
    ).toBeInTheDocument();
  });

  it("shows delete confirmation when trash icon clicked", async () => {
    mockUseSsoProviders.mockReturnValue({
      data: [
        {
          id: "sso-1",
          name: "Test Provider",
          protocol: "oidc",
          issuer: "https://test.com",
          clientId: "c",
          scopes: "openid",
          claimMappings: null,
          autoProvision: true,
          defaultRole: "creator",
          enforceSso: false,
          enabled: true,
          createdAt: "2026-01-01",
          updatedAt: "2026-01-01",
        },
      ],
      isLoading: false,
    });

    const { default: Page } = await import("../page");
    render(<Page />);

    const user = userEvent.setup();
    const deleteBtn = screen.getByLabelText("Delete Test Provider");
    await user.click(deleteBtn);

    expect(screen.getByTestId("confirm-dialog")).toBeInTheDocument();
    expect(screen.getByText("Delete Test Provider?")).toBeInTheDocument();
  });

  it("shows Disabled badge for disabled providers", async () => {
    mockUseSsoProviders.mockReturnValue({
      data: [
        {
          id: "sso-2",
          name: "Disabled Provider",
          protocol: "oidc",
          issuer: "https://disabled.com",
          clientId: "c",
          scopes: "openid",
          claimMappings: null,
          autoProvision: true,
          defaultRole: "reader",
          enforceSso: false,
          enabled: false,
          createdAt: "2026-01-01",
          updatedAt: "2026-01-01",
        },
      ],
      isLoading: false,
    });

    const { default: Page } = await import("../page");
    render(<Page />);

    expect(screen.getByText("Disabled")).toHaveAttribute("data-tone", "none");
    expect(screen.getByText("reader")).toBeInTheDocument();
  });

  it.each([
    ["Cancel", () => screen.getByLabelText("Delete Okta")],
    ["Confirm", () => screen.getByRole("heading", { name: "Authentication" })],
  ])(
    "%s on Delete SSO Provider hands focus back: the button, or the heading once the row is gone (#2125)",
    async (button, target) => {
      mockUseSsoProviders.mockReturnValue({
        data: [
          {
            id: "sso-1",
            name: "Okta",
            issuer: "https://okta.test",
            enabled: true,
          },
        ],
        isLoading: false,
      });
      const { default: Page } = await import("../page");
      render(<Page />);

      fireEvent.click(screen.getByLabelText("Delete Okta"));
      fireEvent.click(screen.getByRole("button", { name: button }));

      expect(target()).toHaveFocus();
    },
  );
});

// #2146: Add SSO Provider has no Trigger either.
const cancel = async () =>
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
// The dialog closes as the create resolves, before the list refetches.
async function create() {
  for (const [label, value] of [
    [/Display Name/, "Okta"],
    [/Issuer URL/, "https://okta.test"],
    [/Client ID/, "client"],
    [/Client Secret/, "secret"],
  ] as const) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Add Provider",
    }),
  );
  await act(async () => {});
}
it.each([
  ["Cancel", "the header's button", 0, cancel],
  ["Cancel", "the empty state's button", 1, cancel],
  // The empty state leaves with the refetch, taking that button.
  ["A create from the empty state", "the heading", 1, create],
])("%s puts focus on %s (#2146)", async (_, target, i, close) => {
  mockSsoEnabled = true;
  mockUseSsoProviders.mockReturnValue({ data: [], isLoading: false });
  mockCreateMutate.mockResolvedValue({ id: "sso-1" });
  const { default: Page } = await import("../page");
  render(<Page />);
  const add = screen.getAllByRole("button", { name: "Add Provider" })[i];

  fireEvent.click(add);
  await close();

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    target === "the heading"
      ? screen.getByRole("heading", { name: "Authentication" })
      : add,
  ).toHaveFocus();
});
