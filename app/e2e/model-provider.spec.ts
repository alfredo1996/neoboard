import { test, expect, ALICE, BOB } from "./fixtures";
import {
  startStubModelServer,
  type StubModelServer,
} from "./stub-model-server";

/**
 * Settings → AI provider (#2417). The provider is tenant-wide and no other
 * spec touches it, so the two tests run in order and the first removes what it
 * saved in a `finally`. The model is a stub server on a free port; the key is
 * a made-up string that must never appear on the page.
 */
test.describe.configure({ mode: "serial" });

const SECRET = "sk-e2e-never-shown";

let stub: StubModelServer;
test.beforeAll(async () => {
  stub = await startStubModelServer();
});
test.afterAll(async () => {
  await stub.close();
});

test.describe("Settings — AI provider", () => {
  test("an admin tests, saves, reloads and removes an OpenAI-compatible provider", async ({
    page,
    authPage,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    try {
      await page.goto("/settings/model-provider");
      await expect(
        page.getByRole("heading", {
          level: 1,
          name: "AI provider",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page
          .getByRole("navigation", { name: "Settings", exact: true })
          .getByRole("link", { name: "AI provider", exact: true }),
      ).toBeVisible();
      const form = page.getByRole("form", { name: "Provider", exact: true });
      await expect(page.getByText("Off", { exact: true })).toBeVisible();

      await form.getByRole("radio", { name: /OpenAI-compatible/ }).click();
      await form.getByLabel("Address").fill(stub.baseUrl);
      await form.getByLabel(/API key/).fill(SECRET);
      await form.getByLabel("Model", { exact: true }).fill("stub-model");

      const test = form.getByRole("button", { name: "Test", exact: true });
      await test.click();
      await expect(form.getByRole("status")).toContainText(
        "Works. stub-model answered",
      );
      expect(stub.last()).toMatchObject({
        auth: `Bearer ${SECRET}`,
        model: "stub-model",
        path: "/v1/chat/completions",
      });

      // Editing a field clears the old answer; a missing model is told apart.
      await form.getByLabel("Model", { exact: true }).fill("no-such-model");
      await expect(form.getByRole("status")).toHaveCount(0);
      await test.click();
      await expect(form.getByRole("alert")).toContainText(
        'doesn\'t know the model "no-such-model" (HTTP 404)',
      );

      await form.getByLabel(/API key/).fill("bad-key");
      await test.click();
      await expect(form.getByRole("alert")).toContainText(
        "rejected the key (HTTP 401)",
      );

      await form.getByLabel(/API key/).fill(SECRET);
      await form.getByLabel("Model", { exact: true }).fill("stub-model");
      await form.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText("On", { exact: true })).toBeVisible();

      await page.reload();
      await expect(page.getByText("On", { exact: true })).toBeVisible();
      await expect(form.getByLabel("Address")).toHaveValue(stub.baseUrl);
      await expect(form.getByLabel("Model", { exact: true })).toHaveValue(
        "stub-model",
      );
      await expect(form.getByLabel(/API key/)).toHaveValue("");
      await expect(
        page.getByText(
          "A key is saved. Leave this empty to keep it, or enter a new one to replace it.",
          { exact: true },
        ),
      ).toBeVisible();
      expect(await page.content()).not.toContain(SECRET);

      // A blank key tests with the stored one.
      await form.getByRole("button", { name: "Test", exact: true }).click();
      await expect(form.getByRole("status")).toContainText("Works.");
      expect(stub.last().auth).toBe(`Bearer ${SECRET}`);

      await page
        .getByRole("button", { name: "Remove provider", exact: true })
        .click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Remove provider", exact: true })
        .click();
      await expect(page.getByText("Off", { exact: true })).toBeVisible();
    } finally {
      const res = await page.request.delete("/api/model-provider");
      expect(res.ok()).toBe(true);
    }
  });

  test("a creator sees no AI provider tab and the API refuses them", async ({
    page,
    authPage,
    sidebarPage,
  }) => {
    await authPage.login(BOB.email, BOB.password);
    await sidebarPage.navigateTo("Settings");
    const tabs = page.getByRole("navigation", {
      name: "Settings",
      exact: true,
    });
    await expect(
      tabs.getByRole("link", { name: "Profile", exact: true }),
    ).toBeVisible();
    await expect(
      tabs.getByRole("link", { name: "AI provider", exact: true }),
    ).toHaveCount(0);
    expect((await page.request.get("/api/model-provider")).status()).toBe(403);
    expect(
      (
        await page.request.post("/api/model-provider/test", {
          data: {
            kind: "openai-compatible",
            baseUrl: stub.baseUrl,
            model: "m",
          },
        })
      ).status(),
    ).toBe(403);
  });
});
