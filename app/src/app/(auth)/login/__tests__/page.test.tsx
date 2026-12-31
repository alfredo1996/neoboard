import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { renderToString } from "react-dom/server";

/* ---------- mocks ---------- */

const mockPush = vi.fn();
const mockSignIn = vi.fn();

vi.mock("next-auth/react", () => ({
  signIn: (...args: unknown[]) => mockSignIn(...args),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
}));

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@neoboard/components", async () => ({
  Field: (await import("@/__tests__/helpers/field-stub")).FieldStub,
  Wordmark: () => <span>NeoBoard</span>,
  Panel: ({
    children,
    className,
  }: {
    children: React.ReactNode;
    className?: string;
  }) => <div className={className}>{children}</div>,
  PanelContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PanelDescription: ({ children }: { children: React.ReactNode }) => (
    <p>{children}</p>
  ),
  PanelFooter: ({
    children,
    className,
  }: {
    children: React.ReactNode;
    className?: string;
  }) => <div className={className}>{children}</div>,
  PanelHeader: ({
    children,
    className,
  }: {
    children: React.ReactNode;
    className?: string;
  }) => <div className={className}>{children}</div>,
  PanelTitle: ({
    children,
    className,
  }: {
    children: React.ReactNode;
    className?: string;
  }) => <h2 className={className}>{children}</h2>,
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input {...props} />
  ),
  Label: ({
    children,
    htmlFor,
  }: {
    children: React.ReactNode;
    htmlFor?: string;
  }) => <label htmlFor={htmlFor}>{children}</label>,
  Alert: ({ children }: { children: React.ReactNode; variant?: string }) => (
    <div role="alert">{children}</div>
  ),
  AlertDescription: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
  LoadingButton: ({
    children,
    loading,
    loadingText,
    ...rest
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    loading?: boolean;
    loadingText?: string;
  }) => (
    // Mirrors the real LoadingButton: `disabled || loading`.
    <button {...rest} disabled={rest.disabled || loading}>
      {loading ? loadingText : children}
    </button>
  ),
  Button: ({
    variant: _variant,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) => (
    <button {...props} />
  ),
  PasswordInput: (props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input type="password" {...props} />
  ),
}));

const mockSsoOptions = vi.fn();
vi.mock("@/lib/auth/sso/policy", () => ({
  getSsoLoginOptions: () => mockSsoOptions(),
}));

/* ---------- import under test ---------- */
import LoginPage from "../page";

/* ---------- helpers ---------- */

// The page is an async server component (#2169): resolve it, then render.
async function renderPage(params: Record<string, string> = {}) {
  return render(await LoginPage({ searchParams: Promise.resolve(params) }));
}

/* ---------- tests ---------- */

const TWO = [
  { id: "sso-env-oidc", name: "Company" },
  { id: "sso-abc", name: "Partner" },
];
const sso = (providers = TWO, enforceSso = false) =>
  mockSsoOptions.mockResolvedValue({ providers, enforceSso });
beforeEach(() => sso([]));

describe("LoginPage single sign-on (#2690)", () => {
  const ssoNames = () =>
    screen
      .queryAllByRole("button", { name: /^Sign in with / })
      .map((b) => b.textContent);

  it("shows one button per provider, in order, then the password form", async () => {
    sso();
    await renderPage();

    expect(ssoNames()).toEqual([
      "Sign in with Company",
      "Sign in with Partner",
    ]);
    expect(screen.getByText("or with email")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
  });

  it("shows no button and no divider without a provider", async () => {
    await renderPage();

    expect(ssoNames()).toEqual([]);
    expect(screen.queryByText("or with email")).not.toBeInTheDocument();
  });

  it("starts the provider's flow and keeps callbackUrl", async () => {
    sso();
    mockSignIn.mockResolvedValue(undefined);
    await renderPage({ callbackUrl: "/abc/edit" });

    await userEvent.click(
      screen.getByRole("button", { name: "Sign in with Partner" }),
    );

    expect(mockSignIn).toHaveBeenCalledWith("sso-abc", {
      redirectTo: "/abc/edit",
    });
  });

  // Auth.js resolves a relative address against the origin alone (#2691).
  it("under a sub-path, sends the provider back inside it", async () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/reports");
    sso();
    mockSignIn.mockResolvedValue(undefined);
    await renderPage({ callbackUrl: "/abc/edit" });

    await userEvent.click(
      screen.getByRole("button", { name: "Sign in with Partner" }),
    );

    expect(mockSignIn).toHaveBeenCalledWith("sso-abc", {
      redirectTo: "/reports/abc/edit",
    });
    vi.unstubAllEnvs();
  });

  it("under Enforce SSO hides the form until the link is used, and offers no sign-up", async () => {
    sso(TWO, true);
    await renderPage();

    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Sign up" })).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Sign in with a password" }),
    );
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveFocus();
  });

  it.each([
    ["AccessDenied", /not allowed to sign in/i],
    ["OAuthCallbackError", /identity provider reported an error/i],
    ["OAuthAccountNotLinked", /already exists/i],
    ["<script>constructor", /sign-in failed/i],
    ["constructor", /sign-in failed/i],
    ["CredentialsSignin", /^sign-in failed/i],
  ])("?error=%s shows fixed text", async (error, text) => {
    sso();
    await renderPage({ error });

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(text);
    expect(alert).not.toHaveTextContent(error);
  });

  it("says nothing about ?error= without a provider", async () => {
    await renderPage({ error: "AccessDenied" });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each(["Sign in with Company", "Sign in"])(
    'clears the ?error= alert on "%s"',
    async (button) => {
      sso();
      mockSignIn.mockResolvedValue(undefined);
      await renderPage({ error: "AccessDenied" });
      await userEvent.type(screen.getByLabelText("Email"), "a@example.com");
      await userEvent.type(screen.getByLabelText("Password"), "password123");

      await userEvent.click(screen.getByRole("button", { name: button }));

      expect(screen.queryByText(/not allowed to sign in/i)).toBeNull();
    },
  );
});

describe("LoginPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    ["true", ["/signup"]],
    [undefined, []],
  ])(
    "decides the Sign up link on the server (REGISTRATION_ENABLED=%s), with no client fetch (#2169)",
    async (env, hrefs) => {
      vi.stubEnv("REGISTRATION_ENABLED", env);
      global.fetch = vi.fn();

      await renderPage();

      const links = screen.queryAllByRole("link", { name: "Sign up" });
      expect(links.map((a) => a.getAttribute("href"))).toEqual(hrefs);
      expect(global.fetch).not.toHaveBeenCalled();
    },
  );

  it("renders the login form with email and password fields", async () => {
    await renderPage();

    expect(screen.getByLabelText("Email")).toBeDefined();
    expect(screen.getByLabelText("Password")).toBeDefined();
    expect(screen.getByText("Sign in")).toBeDefined();
  });

  it("shows the wordmark, the product lead and a real h1 on one card (#2256)", async () => {
    await renderPage();

    // The only heading is the h1; the wordmark is not one.
    expect(screen.getAllByRole("heading")).toHaveLength(1);
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Sign in to your account",
      }),
    ).toBeDefined();
  });

  it("marks the form hydrated so callers can wait for interactivity (#1272)", async () => {
    const { container } = await renderPage();

    // The submit handler only exists after hydration. Before it, a click
    // performs the browser's native GET submit, which puts the password in
    // the URL. The signal lets E2E — and anything else — wait instead of
    // clicking blind and retrying.
    const form = container.querySelector("form");
    expect(form?.getAttribute("data-hydrated")).toBe("true");
  });

  it("keeps the submit button disabled in the server HTML, before hydration attaches the handler (#1272)", async () => {
    // The server HTML has the form since #2169, so a click before hydration
    // runs the native GET submit, which puts the password in the URL.
    const page = await LoginPage({ searchParams: Promise.resolve({}) });
    const doc = new DOMParser().parseFromString(
      renderToString(page),
      "text/html",
    );

    expect(doc.querySelector("form")?.getAttribute("data-hydrated")).toBe(
      "false",
    );
    expect(
      doc.querySelector('button[type="submit"]')?.hasAttribute("disabled"),
    ).toBe(true);
  });

  it("enables the submit button once hydrated (#1272)", async () => {
    await renderPage();

    expect(screen.getByRole("button", { name: /sign in/i })).not.toBeDisabled();
  });

  it("renders the NeoBoard title", async () => {
    await renderPage();

    expect(screen.getByText("NeoBoard")).toBeDefined();
  });

  it("shows error message when login fails", async () => {
    mockSignIn.mockResolvedValue({ error: "CredentialsSignin" });

    const user = userEvent.setup();
    await renderPage();

    const emailInput = screen.getByLabelText("Email");
    const passwordInput = screen.getByLabelText("Password");
    const submitButton = screen.getByText("Sign in");

    await user.type(emailInput, "test@example.com");
    await user.type(passwordInput, "wrongpassword");
    await user.click(submitButton);

    await waitFor(() => {
      expect(screen.getByText("Invalid email or password")).toBeDefined();
    });
  });

  it("takes callbackUrl and passwordChanged from the searchParams (#2169)", async () => {
    mockSignIn.mockResolvedValue({ error: null });

    const user = userEvent.setup();
    await renderPage({ callbackUrl: "/dashboards/abc", passwordChanged: "1" });
    expect(screen.getByText(/Password changed/)).toBeDefined();

    const emailInput = screen.getByLabelText("Email");
    const passwordInput = screen.getByLabelText("Password");
    const submitButton = screen.getByText("Sign in");

    await user.type(emailInput, "test@example.com");
    await user.type(passwordInput, "correctpassword");
    await user.click(submitButton);

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/dashboards/abc");
    });
  });
});
