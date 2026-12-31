import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import React from "react";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockToast = vi.fn();
const mockSignOut = vi.fn().mockResolvedValue(undefined);

vi.mock("next-auth/react", () => ({
  useSession: () => ({ update: vi.fn() }),
  signOut: (...args: unknown[]) => mockSignOut(...args),
}));

vi.mock("@neoboard/components", async () => ({
  Field: (await import("@/__tests__/helpers/field-stub")).FieldStub,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PanelContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PanelDescription: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PanelHeader: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PanelTitle: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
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
  Alert: ({ children }: { children: React.ReactNode }) => (
    <div role="alert">{children}</div>
  ),
  AlertDescription: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  LoadingButton: ({
    children,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    loading?: boolean;
    loadingText?: string;
  }) => <button {...props}>{children}</button>,
  PasswordInput: (props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input type="password" {...props} />
  ),
  useToast: () => ({ toast: mockToast }),
}));

const PROFILE = {
  id: "u1",
  name: "Alice",
  email: "alice@example.com",
  role: "admin",
  canWrite: true,
  createdAt: "2026-01-01T00:00:00.000Z",
};

vi.mock("../../settings-tabs", () => ({
  SettingsTabs: () => <nav aria-label="Settings" />,
}));

import ProfilePage from "../page";

async function renderLoaded() {
  render(<ProfilePage />);
  await waitFor(() =>
    expect(screen.getByLabelText("Current password")).toBeInTheDocument(),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ data: PROFILE, error: null, meta: null }),
  }) as unknown as typeof fetch;
});

/** The next fetch answers the route's error envelope (#2011). */
function failNextFetch(status: number, code: string, message: string) {
  vi.mocked(global.fetch).mockResolvedValueOnce({
    ok: false,
    status,
    json: async () => ({ data: null, error: { code, message }, meta: null }),
  } as Response);
}

/** The next fetch answers a proxy's HTML page (#2487). */
function failNextFetchWithHtml(status: number) {
  vi.mocked(global.fetch).mockResolvedValueOnce({
    ok: false,
    status,
    json: () => Promise.reject(new SyntaxError("Unexpected token <")),
  } as Response);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ProfilePage write access (#2313)", () => {
  it.each([
    ["admin", false, "Yes"],
    ["reader", true, "No"],
    ["creator", false, "No"],
  ])("shows %s with flag %s as %s", async (role, canWrite, expected) => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: { ...PROFILE, role, canWrite },
        error: null,
        meta: null,
      }),
    }) as unknown as typeof fetch;
    await renderLoaded();
    expect(
      screen.getByText("Write access").nextElementSibling,
    ).toHaveTextContent(expected);
  });
});

describe("ProfilePage chrome (#2255)", () => {
  it("keeps the header and tabs while the profile loads", () => {
    global.fetch = vi.fn(
      () => new Promise(() => {}),
    ) as unknown as typeof fetch;
    render(<ProfilePage />);
    expect(
      screen.getByRole("heading", { name: "Profile" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("navigation", { name: "Settings" }),
    ).toBeInTheDocument();
  });

  it("shows the role as plain text, not a badge", async () => {
    await renderLoaded();
    const dd = screen.getByText("Role").closest("div")!.querySelector("dd")!;
    expect(dd).toHaveTextContent(/^Admin$/);
    expect(dd.children).toHaveLength(0);
  });
});

describe("ProfilePage password form (#1038)", () => {
  it("sets autocomplete hints on the password inputs", async () => {
    await renderLoaded();
    expect(screen.getByLabelText("Current password")).toHaveAttribute(
      "autocomplete",
      "current-password",
    );
    expect(screen.getByLabelText("New password")).toHaveAttribute(
      "autocomplete",
      "new-password",
    );
    expect(screen.getByLabelText("Confirm new password")).toHaveAttribute(
      "autocomplete",
      "new-password",
    );
  });

  it("disables native validation so errors render inline (noValidate)", async () => {
    await renderLoaded();
    const form = screen
      .getByRole("button", { name: "Change password" })
      .closest("form");
    expect(form).toHaveAttribute("noValidate");
  });

  it("shows a styled inline error for a too-short new password", async () => {
    await renderLoaded();
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "oldpassword" },
    });
    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "short" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "short" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Use at least 8 characters, with a letter and a number.",
    );
    // It validated client-side and never hit the password endpoint.
    expect(global.fetch).not.toHaveBeenCalledWith(
      "/api/users/me/password",
      expect.anything(),
    );
  });

  it("does not render a redundant inline success alert (single signal)", async () => {
    await renderLoaded();
    // The removed double-feedback copy must be gone from the component.
    expect(screen.queryByText(/changed successfully/i)).not.toBeInTheDocument();
  });
});

describe("ProfilePage shows the API's error message (#2011)", () => {
  it("renders the envelope's message when the current password is wrong", async () => {
    await renderLoaded();
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "wrongpassword" },
    });
    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "newpass123" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "newpass123" },
    });
    failNextFetch(403, "FORBIDDEN", "Current password is incorrect");
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));

    expect(
      await screen.findByText("Current password is incorrect"),
    ).toBeInTheDocument();
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it("puts the envelope's message in the toast when saving the name fails", async () => {
    await renderLoaded();
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Bob" },
    });
    failNextFetch(400, "VALIDATION_ERROR", "Name is required");
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Failed to update name",
          description: "Name is required",
        }),
      ),
    );
  });

  it("names a proxy when the password change gets HTML (#2487)", async () => {
    await renderLoaded();
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "wrongpassword" },
    });
    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "newpass123" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "newpass123" },
    });
    failNextFetchWithHtml(403);
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));

    expect(
      await screen.findByText(/response could not be read \(HTTP 403\)/),
    ).toBeInTheDocument();
  });

  it("under a sub-path, goes to the login page inside it (#2691)", async () => {
    await renderLoaded();
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/reports");
    const assign = vi.fn();
    vi.stubGlobal("location", {
      set href(v: string) {
        assign(v);
      },
    });
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "oldpass123" },
    });
    for (const label of ["New password", "Confirm new password"]) {
      fireEvent.change(screen.getByLabelText(label), {
        target: { value: "newpass123" },
      });
    }
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("/reports/login?passwordChanged=1"),
    );
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("names a proxy in the toast when saving the name gets HTML (#2487)", async () => {
    await renderLoaded();
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Bob" },
    });
    failNextFetchWithHtml(403);
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          description: expect.stringMatching(
            /response could not be read \(HTTP 403\)/,
          ),
        }),
      ),
    );
  });
});

describe("ProfilePage load failures (#2487)", () => {
  it("names a proxy in a toast when the profile load gets HTML", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: () => Promise.reject(new SyntaxError("Unexpected token <")),
    }) as unknown as typeof fetch;
    render(<ProfilePage />);
    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Failed to load profile",
          description: expect.stringMatching(
            /response could not be read \(HTTP 403\)/,
          ),
        }),
      ),
    );
  });

  it("shows the envelope's own message when the profile load is refused", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({
        data: null,
        error: { code: "UNAUTHORIZED", message: "Session expired" },
        meta: null,
      }),
    }) as unknown as typeof fetch;
    render(<ProfilePage />);
    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({ description: "Session expired" }),
      ),
    );
  });
});

describe("ProfilePage fallback messages (#2487)", () => {
  it("falls back to a plain message when the password error carries none", async () => {
    await renderLoaded();
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "oldpassword" },
    });
    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "newpass123" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "newpass123" },
    });
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ data: null, error: null, meta: null }),
    } as Response);
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Failed to change password",
    );
  });

  it("falls back to a plain message when the error carries none", async () => {
    await renderLoaded();
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Bob" },
    });
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ data: null, error: null, meta: null }),
    } as Response);
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({ description: "Something went wrong." }),
      ),
    );
  });
});

describe("ProfilePage sections (#2255)", () => {
  it("says who is signed in and lays the page out as Account, Display name, Password", async () => {
    await renderLoaded();
    expect(
      screen.getByText("Signed in as alice@example.com"),
    ).toBeInTheDocument();
    for (const name of ["Account", "Display name", "Password"]) {
      expect(screen.getByRole("region", { name })).toBeInTheDocument();
    }
    const account = screen.getByRole("region", { name: "Account" });
    for (const label of ["Email", "Role", "Member since"]) {
      expect(account).toHaveTextContent(label);
    }
  });

  it("states the real password policy", async () => {
    await renderLoaded();
    expect(
      screen.getByText(
        "Use at least 8 characters, with a letter and a number.",
      ),
    ).toBeInTheDocument();
  });
});
