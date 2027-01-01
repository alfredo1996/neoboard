import { OAuth2Server } from "oauth2-mock-server";
import type { APIRequestContext, Browser, Page } from "@playwright/test";
import { test, expect, ALICE, BOB, uid } from "../fixtures";
import { AuthPage } from "../pages/auth";

/**
 * Single sign-on against the enterprise server (#2690, #933): an env provider,
 * and one added in Settings with Enforce SSO on. The identity provider is a
 * mock in this worker, on the port the server was given.
 */

// Turns password sign-in off for the whole server while it runs.
test.describe.configure({ mode: "serial" });

const port = Number(process.env.E2E_OIDC_PORT);
const issuer = `http://localhost:${port}`;
const idp = new OAuth2Server();
/** What the identity provider says about whoever signs in next. */
let claims: Record<string, unknown> = {};

test.beforeAll(async () => {
  await idp.issuer.keys.generate("RS256");
  idp.service.on("beforeTokenSigning", (token) =>
    Object.assign(token.payload, claims),
  );
  await idp.start(port, "localhost");
});

test.afterAll(async () => {
  await idp.stop();
});

function nextSignIn(groups: string[]) {
  const email = `sso_${uid()}@example.com`;
  claims = { sub: email, email, name: "SSO User", groups };
  return email;
}

async function sessionUser(page: Page) {
  const res = await page.request.get("/api/auth/session");
  expect(res.ok()).toBeTruthy();
  return (await res.json())?.user;
}

/** Deletes an SSO-provisioned user by id, as the admin. */
async function deleteUser(browser: Browser, email: string) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto("/login");
    await signInByPassword(page, ALICE);
    const users = await (await page.request.get("/api/users?limit=200")).json();
    const user = users.data.find((u: { email: string }) => u.email === email);
    if (user) {
      expect((await page.request.delete(`/api/users/${user.id}`)).ok()).toBe(
        true,
      );
    }
  } finally {
    await context.close();
  }
}

/** Through the form, behind its link when SSO is enforced. */
async function signInByPassword(page: Page, user: typeof ALICE) {
  const link = page.getByRole("button", {
    name: "Sign in with a password",
    exact: true,
  });
  const email = page.getByLabel("Email");
  await expect(link.or(email)).toBeVisible();
  if (await link.isVisible()) await link.click();
  await email.fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL("/");
}

/** A credentials POST as a client that never renders the form. */
async function postPassword(api: APIRequestContext, user: typeof BOB) {
  const { csrfToken } = await (await api.get("/api/auth/csrf")).json();
  await api.post("/api/auth/callback/credentials", {
    form: { ...user, csrfToken },
    maxRedirects: 0,
  });
}

test("a mapped reader signs in through the identity provider and cannot open the editor", async ({
  page,
  browser,
}) => {
  const email = nextSignIn(["readers"]);
  try {
    await page.goto("/login?callbackUrl=%2Fdash-001");
    await page
      .getByRole("button", { name: "Sign in with SSO", exact: true })
      .click();
    await page.waitForURL("/dash-001");

    // The mapped role from the first sign-in, not the column default.
    expect(await sessionUser(page)).toMatchObject({
      email,
      role: "reader",
      canWrite: false,
    });

    await page.goto("/dash-001/edit");
    await expect(page).toHaveURL(/\/dash-001$/);
    await expect(
      page.getByRole("heading", { name: "Movie Analytics", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Edit", exact: true }),
    ).toHaveCount(0);
  } finally {
    await deleteUser(browser, email);
  }
});

test("a sign-in the identity provider refuses lands on the sign-in page with the provider-error message", async ({
  page,
}) => {
  idp.service.once("beforeAuthorizeRedirect", ({ url }) => {
    url.searchParams.delete("code");
    url.searchParams.set("error", "access_denied");
    url.searchParams.set("error_description", "User is not assigned");
  });

  await page.goto("/login");
  await page
    .getByRole("button", { name: "Sign in with SSO", exact: true })
    .click();

  await expect(
    page.getByText(
      "The identity provider reported an error. Please try again.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/login\?/);
  expect(await sessionUser(page)).toBeUndefined();
});

test("an admin adds a provider with Enforce SSO, then removes it", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const name = `IdP ${uid()}`;
  let visitor = await browser.newContext();
  // A new context, not clearCookies(): a session request still in flight from
  // the signed-in page would put the cookie back.
  const signedOutAgain = async () => {
    await visitor.close();
    visitor = await browser.newContext();
    const next = await visitor.newPage();
    await next.goto("/login");
    return next;
  };
  let email: string | undefined;
  let providerId: string | undefined;
  try {
    await new AuthPage(page).login(ALICE.email, ALICE.password);
    await page.goto("/settings/authentication");
    await page
      .getByRole("button", { name: "Add Provider", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Display Name").fill(name);
    await dialog.getByLabel("Issuer URL").fill(issuer);
    await dialog.getByLabel("Client ID").fill("neoboard");
    await dialog
      .getByLabel("Client Secret", { exact: true })
      .fill("e2e-client-secret");
    await dialog.getByLabel("IdP Claim Key").fill("groups");
    await dialog.getByPlaceholder("neoboard-viewers").fill("readers");
    await dialog
      .getByRole("switch", { name: "Enforce SSO", exact: true })
      .click();
    const created = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/sso-providers") &&
        r.request().method() === "POST",
    );
    await dialog
      .getByRole("button", { name: "Add Provider", exact: true })
      .click();
    providerId = (await (await created).json()).data.id;
    await expect(page.getByRole("cell", { name, exact: true })).toBeVisible();

    // The same issuer a second time is refused in words (#2863).
    await page
      .getByRole("button", { name: "Add Provider", exact: true })
      .first()
      .click();
    await dialog.getByLabel("Display Name").fill(`${name} again`);
    await dialog.getByLabel("Issuer URL").fill(issuer);
    await dialog.getByLabel("Client ID").fill("neoboard");
    await dialog
      .getByLabel("Client Secret", { exact: true })
      .fill("e2e-client-secret");
    await dialog
      .getByRole("button", { name: "Add Provider", exact: true })
      .click();
    await expect(
      dialog.getByText("An SSO provider with this issuer already exists", {
        exact: true,
      }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeHidden();

    // What the admin registers with the identity provider (#2842).
    const redirectUri = `${new URL(page.url()).origin}/api/auth/callback/sso-${providerId}`;
    await expect(page.getByText(redirectUri, { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: `Copy redirect URI for ${name}`,
        exact: true,
      }),
    ).toBeVisible();

    // Signed out: the env provider first, then this one, and no form.
    const login = await visitor.newPage();
    await login.goto("/login");
    await expect(
      login.getByRole("button", { name: /^Sign in with (SSO|IdP)/ }),
    ).toHaveText(["Sign in with SSO", `Sign in with ${name}`]);
    await expect(
      login.getByRole("button", {
        name: "Sign in with a password",
        exact: true,
      }),
    ).toBeVisible();
    await expect(login.getByLabel("Password", { exact: true })).toHaveCount(0);

    await postPassword(login.request, BOB);
    expect(await sessionUser(login)).toBeUndefined();

    // The provider added in Settings signs in too.
    email = nextSignIn(["readers"]);
    const authorize = login.waitForRequest((r) =>
      r.url().startsWith(`${issuer}/authorize`),
    );
    await login
      .getByRole("button", { name: `Sign in with ${name}`, exact: true })
      .click();
    const sent = new URL((await authorize).url()).searchParams;
    expect(sent.get("redirect_uri")).toBe(redirectUri);
    await login.waitForURL("/");
    expect(await sessionUser(login)).toMatchObject({ email, role: "reader" });

    // The bootstrap admin keeps a password.
    const keeper = await signedOutAgain();
    await signInByPassword(keeper, ALICE);
    expect(await sessionUser(keeper)).toMatchObject({ email: ALICE.email });

    await page
      .getByRole("button", { name: `Delete ${name}`, exact: true })
      .click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: /^Delete/ })
      .click();
    await expect(page.getByRole("cell", { name, exact: true })).toHaveCount(0);
    providerId = undefined;

    const after = await signedOutAgain();
    await expect(after.getByLabel("Password", { exact: true })).toBeVisible();
    await postPassword(after.request, BOB);
    expect(await sessionUser(after)).toMatchObject({ email: BOB.email });
  } finally {
    if (providerId) {
      await page.request.delete(`/api/sso-providers?id=${providerId}`);
    }
    await visitor.close();
    if (email) await deleteUser(browser, email);
  }
});
