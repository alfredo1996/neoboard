import type { Browser, Page } from "@playwright/test";
import {
  test,
  expect,
  ALICE,
  BOB,
  TEST_NEO4J_BOLT_URL,
  createTestDashboard,
  editingCrumb,
  uid,
} from "./fixtures";
import {
  startStubModelServer,
  SUMMARY,
  type StubModelServer,
} from "./stub-model-server";
import { AuthPage } from "./pages/auth";
import { expectChatFits } from "./chat-layout";

/**
 * The chat's Summarise button (#2852): the one AI request that carries rows.
 * The provider is tenant-wide, so this spec is `.serial` and removes what it
 * saved. The model is a stub server on a free port: no real model is called.
 */
test.describe.configure({ mode: "serial" });

const QUESTION = "Count to three hundred";
const QUERY = "UNWIND range(1, 300) AS n RETURN n";
const OFF =
  "Summaries are off. An admin can turn them on in Settings → AI provider.";
/** The line under the question box, before how it ends. */
const SENDS =
  "Sends your words, the query as written (values in it too), filter names and this connection's Model with its descriptions to your AI provider.";

let stub: StubModelServer;
test.beforeAll(async () => {
  stub = await startStubModelServer();
});
test.afterAll(async () => {
  await stub.close();
});

/**
 * An admin's saved provider, and a creator with a connection and a dashboard of
 * their own. `run` gets the creator's page; everything made is removed after.
 */
async function withCreator(
  page: Page,
  browser: Browser,
  run: (made: {
    creator: Page;
    connectionId: string;
    askForChart: () => Promise<ReturnType<Page["getByRole"]>>;
  }) => Promise<void>,
) {
  const context = await browser.newContext();
  try {
    const saved = await page.request.put("/api/model-provider", {
      data: {
        kind: "openai-compatible",
        baseUrl: stub.baseUrl,
        model: "stub-model",
      },
    });
    expect(saved.ok()).toBe(true);
    const creator = await context.newPage();
    await new AuthPage(creator).login(BOB.email, BOB.password);
    const name = `Summary graph ${uid()}`;
    const connection = await creator.request.post("/api/connections", {
      data: {
        name,
        type: "neo4j",
        config: {
          uri: TEST_NEO4J_BOLT_URL,
          username: "neo4j",
          password: "neoboard123",
        },
      },
    });
    expect(connection.status()).toBe(201);
    const connectionId = (await connection.json()).data.id as string;
    try {
      const { id, cleanup } = await createTestDashboard(
        creator.request,
        `Chat summary ${uid()}`,
      );
      try {
        const askForChart = async () => {
          await creator.goto(`/${id}/edit`);
          await expect(editingCrumb(creator)).toBeVisible({ timeout: 10_000 });
          await creator
            .getByRole("button", { name: "Add Widget", exact: true })
            .first()
            .click();
          const dialog = creator.getByRole("dialog", {
            name: "Add Widget",
            exact: true,
          });
          await dialog
            .getByRole("combobox", { name: "Connection", exact: true })
            .click();
          await creator.getByRole("option").filter({ hasText: name }).click();
          const box = dialog.getByRole("textbox", {
            name: "Ask for a chart",
            exact: true,
          });
          await box.fill(QUESTION);
          await box.press("Enter");
          await expect(
            dialog.getByText("300 rows", { exact: true }),
          ).toBeVisible({ timeout: 15_000 });
          return dialog;
        };
        await run({ creator, connectionId, askForChart });
      } finally {
        await cleanup();
      }
    } finally {
      await creator.request.delete(
        `/api/connections/${connectionId}?force=true`,
      );
    }
  } finally {
    await context.close();
    await page.request.delete("/api/model-provider");
  }
}

test.describe("Summarise in the editor chat (#2852)", () => {
  test("with the switch off the chat says so, the route refuses and the provider gets no rows", async ({
    page,
    authPage,
    browser,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    await withCreator(
      page,
      browser,
      async ({ creator, connectionId, askForChart }) => {
        const dialog = await askForChart();
        await expect(dialog.getByText(OFF, { exact: true })).toBeVisible();
        await expect(dialog.locator("#ask-ai-sends")).toHaveText(
          `${SENDS} Never rows or filter values.`,
        );
        await expect(
          dialog.getByRole("button", { name: "Summarise", exact: true }),
        ).toHaveCount(0);

        const calls = stub.completions();
        const refused = await creator.request.post("/api/ai/summary", {
          data: {
            connectionId,
            chartType: "table",
            sentence: QUESTION,
            query: QUERY,
          },
        });
        expect(refused.status()).toBe(403);
        expect((await refused.json()).error.details).toEqual({
          reason: "summaries_off",
        });
        expect(stub.completions()).toBe(calls);
      },
    );
  });

  test("an admin turns the switch on, a creator presses Summarise and 200 rows are sent, no more", async ({
    page,
    authPage,
    browser,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    await withCreator(page, browser, async ({ creator, askForChart }) => {
      await page.goto("/settings/model-provider");
      const allow = page.getByRole("switch", {
        name: "Allow summaries of results",
        exact: true,
      });
      await expect(allow).not.toBeChecked();
      await allow.click();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(
        page.getByText("Saved. AI features are on.", { exact: true }).first(),
      ).toBeVisible();
      await page.reload();
      await expect(allow).toBeChecked();

      const dialog = await askForChart();
      const summarise = dialog.getByRole("button", {
        name: "Summarise",
        exact: true,
      });
      await expect(summarise).toBeVisible();
      await expect(dialog.locator("#ask-ai-sends")).toHaveText(
        `${SENDS} Never filter values, and rows only when you press Summarise.`,
      );
      await expectChatFits(creator, dialog, [
        summarise,
        dialog.getByText("Sends up to 200 rows to your AI provider", {
          exact: true,
        }),
      ]);
      // The chat's question was the only request: nothing before the press.
      const calls = stub.completions();
      expect(stub.lastBody()).toContain("Says: <one sentence");
      await summarise.click();
      await expect(dialog.getByText(SUMMARY, { exact: true })).toBeVisible({
        timeout: 15_000,
      });
      const sentLine = dialog.getByText(
        "Sent the first 200 of 300 rows to your AI provider",
        { exact: true },
      );
      await expect(sentLine).toBeVisible();
      await expectChatFits(creator, dialog, [
        dialog.getByText(SUMMARY, { exact: true }),
        sentLine,
      ]);

      expect(stub.completions()).toBe(calls + 1);
      const { messages } = JSON.parse(stub.lastBody()) as {
        messages: Array<{ content: string }>;
      };
      const sent = messages[1].content.split("one JSON array per line:\n")[1];
      expect(sent.split("\n")).toEqual(
        Array.from({ length: 200 }, (_, i) => `[${i + 1}]`),
      );
      expect(messages[1].content).not.toContain("UNWIND");

      // Who asked and on what connection: no rows, no words, no query.
      const audit = await (
        await page.request.get(
          "/api/audit-logs?action=query.generate&limit=100",
        )
      ).json();
      const text = JSON.stringify(audit.data);
      expect(text).toContain('"as":"summary"');
      expect(text).not.toContain(QUESTION);
      expect(text).not.toContain("UNWIND");
    });
  });
});
