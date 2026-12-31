import { PASSWORD_HINT } from "@/lib/auth/password-schema";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React from "react";

vi.mock("@neoboard/components", async () => {
  const { FieldStub } = await import("@/__tests__/helpers/field-stub");
  const div = ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  );
  return {
    Field: FieldStub,
    Panel: div,
    PanelContent: div,
    PanelDescription: div,
    PanelHeader: div,
    PanelTitle: div,
    Wordmark: () => <span>NeoBoard</span>,
    Alert: ({ children }: { children: React.ReactNode }) => (
      <div role="alert">{children}</div>
    ),
    AlertDescription: div,
    Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => (
      <input {...props} />
    ),
    PasswordInput: (props: React.InputHTMLAttributes<HTMLInputElement>) => (
      <input type="password" {...props} />
    ),
    Label: ({
      children,
      ...props
    }: React.LabelHTMLAttributes<HTMLLabelElement>) => (
      <label {...props}>{children}</label>
    ),
    LoadingButton: ({
      children,
      loading: _loading,
      loadingText: _loadingText,
      ...props
    }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
      loading?: boolean;
      loadingText?: string;
    }) => <button {...props}>{children}</button>,
  };
});

const mockSignOut = vi.fn();
vi.mock("next-auth/react", () => ({ signOut: (o: unknown) => mockSignOut(o) }));

import ChangePasswordPage from "../page";

beforeEach(() => {
  global.fetch = vi.fn() as unknown as typeof fetch;
});

describe("ChangePasswordPage (#2011)", () => {
  it("shows the wordmark, a heading and the real password rule (#2256)", () => {
    render(<ChangePasswordPage />);
    expect(screen.getByText("NeoBoard")).toBeDefined();
    expect(
      screen.getByRole("heading", { level: 1, name: "Change password" }),
    ).toBeDefined();
    expect(screen.getByLabelText("New password")).toHaveAccessibleDescription(
      PASSWORD_HINT,
    );
  });

  it("shows the message from the API's error envelope", async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: async () => ({
        data: null,
        error: { code: "FORBIDDEN", message: "Current password is incorrect" },
        meta: null,
      }),
    } as Response);
    render(<ChangePasswordPage />);
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "wrongpass1" },
    });
    fireEvent.change(screen.getByLabelText("New password", { exact: true }), {
      target: { value: "newpass123" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "newpass123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Current password is incorrect",
    );
  });

  it("clears the mismatch error when a field changes (#2339)", async () => {
    render(<ChangePasswordPage />);
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "oldpass123" },
    });
    fireEvent.change(screen.getByLabelText("New password", { exact: true }), {
      target: { value: "newpass123" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "newpass124" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByRole("alert")).toBeDefined();

    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "newpass12" },
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("names a proxy when a 403 answers with HTML (#2487)", async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: () => Promise.reject(new SyntaxError("Unexpected token <")),
    } as Response);
    render(<ChangePasswordPage />);
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "wrongpass1" },
    });
    fireEvent.change(screen.getByLabelText("New password", { exact: true }), {
      target: { value: "newpass123" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "newpass123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /response could not be read \(HTTP 403\)/,
    );
  });

  it("falls back to a plain message when the error carries none", async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ data: null, error: null, meta: null }),
    } as Response);
    render(<ChangePasswordPage />);
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "wrongpass1" },
    });
    fireEvent.change(screen.getByLabelText("New password", { exact: true }), {
      target: { value: "newpass123" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "newpass123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Failed to change password",
    );
  });
});

// #2160: the change ends every session signed in before it, this one too, so
// the page signs out and says so on the login page, as the profile page does.
it.each([
  ["", "/login?passwordChanged=1"],
  ["/reports", "/reports/login?passwordChanged=1"],
])(
  "after a change, built for %j, signs out and goes to %s (#2160, #2691)",
  async (base, login) => {
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", base);
    vi.mocked(global.fetch).mockResolvedValue(
      new Response(JSON.stringify({ data: {} }), { status: 200 }),
    );
    const assign = vi.fn();
    vi.stubGlobal("location", {
      set href(v: string) {
        assign(v);
      },
    });
    render(<ChangePasswordPage />);
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "oldpass123" },
    });
    fireEvent.change(screen.getByLabelText("New password", { exact: true }), {
      target: { value: "newSecurePass123" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "newSecurePass123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(login));
    expect(mockSignOut).toHaveBeenCalledWith({ redirect: false });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  },
);
