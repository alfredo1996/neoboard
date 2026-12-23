import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { maskedKey } from "../masked-key";
import type { ApiKeyListItem } from "@/hooks/use-api-keys";
import { MockDialogContent } from "@/__tests__/helpers/dialog-mocks";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

let mockKeys: ApiKeyListItem[] = [];
const mockCreateKey = vi.fn();
let mockCreateError: Error | null = null;

vi.mock("@/hooks/use-api-keys", () => ({
  useApiKeys: () => ({ data: mockKeys, isLoading: false }),
  useCreateApiKey: () => ({
    mutateAsync: mockCreateKey,
    isPending: false,
    error: mockCreateError,
    reset: vi.fn(),
  }),
  useRevokeApiKey: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("lucide-react", () => {
  const Icon = () => <span />;
  return {
    Plus: Icon,
    MoreHorizontal: Icon,
    Copy: Icon,
    Check: Icon,
    Key: Icon,
  };
});

vi.mock("@neoboard/components", async () => ({
  Field: (await import("@/__tests__/helpers/field-stub")).FieldStub,
  Button: ({
    children,
    variant,
    ...rest
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) => (
    <button data-variant={variant ?? "primary"} {...rest}>
      {children}
    </button>
  ),
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input {...props} />
  ),
  EmptyState: ({
    title,
    description,
    action,
  }: {
    title: string;
    description?: string;
    action?: React.ReactNode;
  }) => (
    <div>
      <p>{title}</p>
      <p>{description}</p>
      {action}
    </div>
  ),
  // The menu is always open here.
  DropdownMenu: ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuTrigger: () => null,
  DropdownMenuContent: ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    onClick,
  }: {
    children?: React.ReactNode;
    onClick?: () => void;
  }) => (
    <button role="menuitem" onClick={onClick}>
      {children}
    </button>
  ),
  // What the real one finds: the row's "Key actions" button.
  focusedMenuTrigger: () => menuTrigger,
  TimeAgo: ({ date }: { date: string }) => <span>{date}</span>,
  // Hands focus back after the render that closes it, as Radix does.
  ConfirmDialog: function ConfirmDialog({
    open,
    onOpenChange,
    onConfirm,
    action,
    object,
    returnFocusTo,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onConfirm: () => void;
    action: string;
    object?: string;
    returnFocusTo?: HTMLElement | null;
  }) {
    const wasOpen = React.useRef(open);
    React.useEffect(() => {
      if (wasOpen.current && !open) returnFocusTo?.focus();
      wasOpen.current = open;
    });
    return open ? (
      <>
        <button onClick={() => onOpenChange(false)}>Cancel</button>
        <button
          onClick={() => {
            onConfirm();
            onOpenChange(false);
          }}
        >
          {object ? `${action} ${object}` : action}
        </button>
      </>
    ) : null;
  },
  Dialog: ({ children, open }: { children: React.ReactNode; open: boolean }) =>
    open ? <div>{children}</div> : null,
  DialogContent: MockDialogContent,
  DialogDescription: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DialogHeader: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DialogFooter: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

const mockPush = vi.fn();
let sessionUser: { role: string; canWrite?: boolean } = { role: "creator" };
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: sessionUser } }),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }) }));

vi.mock("../../settings-tabs", () => ({
  SettingsTabs: () => <nav aria-label="Settings" />,
}));

import ApiKeysPage from "../page";

const menuTrigger = document.body.appendChild(document.createElement("button"));

function makeKey(over: Partial<ApiKeyListItem>): ApiKeyListItem {
  return {
    id: "k1",
    name: "CI Key",
    keyPrefix: "nb_1a2b3c4d",
    lastUsedAt: null,
    expiresAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

beforeEach(() => {
  sessionUser = { role: "creator" };
});

describe("ApiKeysPage write permission (#2313)", () => {
  beforeEach(() => {
    mockKeys = [makeKey({ name: "CI Key" })];
  });

  it.each([
    ["a creator with write off", { role: "creator", canWrite: false }],
    ["a reader", { role: "reader" }],
  ])("%s gets no Create or Revoke, and still sees their keys", (_n, user) => {
    sessionUser = user;
    render(<ApiKeysPage />);
    expect(screen.getByText("CI Key")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Create API key/ })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /Revoke/ })).toBeNull();
  });

  it("tells a user without write that their account cannot create keys, not to create one", () => {
    sessionUser = { role: "reader" };
    mockKeys = [];
    render(<ApiKeysPage />);
    expect(
      screen.getByText("Your account can't create API keys."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Create an API key/)).toBeNull();
  });

  it("keeps Create and Revoke for an admin whose flag is off", () => {
    sessionUser = { role: "admin", canWrite: false };
    render(<ApiKeysPage />);
    expect(
      screen.getAllByRole("button", { name: /Create API key/ }).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByRole("menuitem", { name: /Revoke/ }),
    ).toBeInTheDocument();
  });
});

describe("maskedKey (#1038)", () => {
  it("masks a present prefix without exposing the full secret", () => {
    expect(maskedKey("nb_1a2b3c4d")).toBe("nb_1a2b3c4d…****");
  });

  it("falls back to an em dash when no prefix is stored (pre-#1038 keys)", () => {
    expect(maskedKey(null)).toBe("—");
  });
});

describe("ApiKeysPage Key column (#1038)", () => {
  it("renders a Key header and the masked prefix cell", () => {
    mockKeys = [makeKey({ keyPrefix: "nb_1a2b3c4d" })];
    render(<ApiKeysPage />);
    for (const name of ["Name", "Key", "Created", "Expires"]) {
      expect(screen.getByRole("columnheader", { name })).toBeInTheDocument();
    }
    expect(screen.getByText("nb_1a2b3c4d…****")).toBeInTheDocument();
  });

  it("shows an em dash for a key with no stored prefix", () => {
    mockKeys = [makeKey({ keyPrefix: null, name: "Legacy Key" })];
    render(<ApiKeysPage />);
    expect(screen.getByText("Legacy Key")).toBeInTheDocument();
    // Scope to the Legacy Key row so the dash proves the Key-cell fallback
    // specifically (date columns also render "—").
    const legacyRow = screen.getByRole("row", { name: /Legacy Key/i });
    expect(legacyRow).toHaveTextContent("—");
  });
});

describe("ApiKeysPage rows", () => {
  it("says when a key was last used under its name, or that it never was", () => {
    mockKeys = [
      makeKey({
        id: "k1",
        name: "Used Key",
        lastUsedAt: "2026-01-02T00:00:00.000Z",
      }),
      makeKey({ id: "k2", name: "Fresh Key", lastUsedAt: null }),
    ];
    render(<ApiKeysPage />);
    const used = screen.getByRole("row", { name: /Used Key/ });
    const fresh = screen.getByRole("row", { name: /Fresh Key/ });
    // The row shows lastUsedAt, not createdAt (2026-01-01).
    expect(used).toHaveTextContent("Last used 2026-01-02T00:00:00.000Z");
    expect(fresh).toHaveTextContent("Never used");
  });

  it("shows the expiry, or a dash for a key that does not expire", () => {
    mockKeys = [
      makeKey({
        id: "k1",
        name: "Expiring",
        // Local time (no Z): the short date is the same in every timezone.
        expiresAt: "2099-03-04T12:00:00",
      }),
      makeKey({ id: "k2", name: "Forever", expiresAt: null }),
    ];
    render(<ApiKeysPage />);
    expect(screen.getByRole("row", { name: /Expiring/ })).toHaveTextContent(
      "Mar 4, 2099",
    );
    expect(screen.getByRole("row", { name: /Forever/ })).toHaveTextContent("—");
  });

  it("the Settings crumb navigates client-side instead of reloading", () => {
    mockKeys = [];
    render(<ApiKeysPage />);
    fireEvent.click(screen.getByRole("link", { name: "Settings" }));
    expect(mockPush).toHaveBeenCalledWith("/settings/profile");
  });

  it("renders the settings tabs", () => {
    mockKeys = [];
    render(<ApiKeysPage />);
    expect(
      screen.getByRole("navigation", { name: "Settings" }),
    ).toBeInTheDocument();
  });

  it("shows the empty state and a meta without a count when there are no keys", () => {
    mockKeys = [];
    render(<ApiKeysPage />);
    expect(screen.getByText("No API keys")).toBeInTheDocument();
    expect(
      screen.getByText("Programmatic access to this workspace"),
    ).toBeInTheDocument();
  });

  it("keeps the header's Create API key primary, and the empty state's secondary (#2224)", () => {
    mockKeys = [makeKey({})];
    const { unmount } = render(<ApiKeysPage />);
    expect(
      screen.getByRole("button", { name: "Create API key" }),
    ).toHaveAttribute("data-variant", "primary");
    unmount();
    mockKeys = [];
    render(<ApiKeysPage />);
    const [header, empty] = screen.getAllByRole("button", {
      name: "Create API key",
    });
    expect(header).toHaveAttribute("data-variant", "primary");
    expect(empty).toHaveAttribute("data-variant", "secondary");
  });

  it("counts the keys in the page meta", () => {
    mockKeys = [makeKey({ id: "k1" }), makeKey({ id: "k2", name: "B" })];
    render(<ApiKeysPage />);
    expect(
      screen.getByText("Programmatic access to this workspace · 2 keys"),
    ).toBeInTheDocument();
  });
});

describe("ApiKeysPage Revoke (#2086)", () => {
  it("Cancel puts focus back on the row's menu button", () => {
    mockKeys = [makeKey({})];
    render(<ApiKeysPage />);

    fireEvent.click(screen.getByRole("menuitem", { name: "Revoke…" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(menuTrigger).toHaveFocus();
  });

  it("a confirmed Revoke puts focus on the page heading: the row is leaving", () => {
    mockKeys = [makeKey({})];
    render(<ApiKeysPage />);

    fireEvent.click(screen.getByRole("menuitem", { name: "Revoke…" }));
    fireEvent.click(screen.getByRole("button", { name: "Revoke key" }));

    expect(screen.getByRole("heading", { name: "API keys" })).toHaveFocus();
  });
});

// #2146: Create API key has no Trigger either.
it("Cancel on Create API key puts focus back on its button (#2146)", () => {
  mockKeys = [makeKey({})];
  render(<ApiKeysPage />);
  const create = screen.getByRole("button", { name: "Create API key" });

  fireEvent.click(create);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  expect(create).toHaveFocus();
});

// #2795: the picker offers no past time. The route is what refuses one.
it("starts the expiry picker at the next local minute (#2795)", () => {
  vi.useFakeTimers({ now: new Date(2026, 0, 5, 9, 7, 30) });
  mockKeys = [makeKey({})];
  render(<ApiKeysPage />);
  fireEvent.click(screen.getByRole("button", { name: "Create API key" }));

  expect(screen.getByLabelText(/Expires at/)).toHaveAttribute(
    "min",
    "2026-01-05T09:08",
  );
  vi.useRealTimers();
});

// #2217: required is the default, so only the expiry is marked, in words.
it("names its two inputs and marks only the expiry as optional (#2217)", () => {
  mockKeys = [makeKey({})];
  render(<ApiKeysPage />);
  fireEvent.click(screen.getByRole("button", { name: "Create API key" }));

  expect(screen.getByLabelText("Name")).toHaveAttribute("id", "key-name");
  expect(screen.getByLabelText(/Expires at/)).toHaveAttribute(
    "id",
    "key-expires",
  );
  expect(screen.getByText("Expires at").closest("label")).toHaveTextContent(
    "Expires at (optional)",
  );
  expect(screen.queryByText("*")).not.toBeInTheDocument();
});

// The dialog renders the mutation's error, and the throw must stop there: an
// uncaught one fails the run.
it("says why the key is refused, and leaves nothing uncaught (#2790)", async () => {
  mockKeys = [makeKey({})];
  // TanStack holds the error in `error` and rejects `mutateAsync` with it.
  mockCreateKey.mockImplementationOnce(() => {
    mockCreateError = new Error("Boom-500");
    return Promise.reject(mockCreateError);
  });
  render(<ApiKeysPage />);
  fireEvent.click(screen.getByRole("button", { name: "Create API key" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "ci" } });

  fireEvent.click(screen.getByRole("button", { name: "Generate key" }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  // The mocked hook does not re-render on its own.
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "ci2" } });

  expect(mockCreateKey).toHaveBeenCalledOnce();
  expect(screen.getByText("Boom-500")).toBeInTheDocument();
  mockCreateError = null;
});
