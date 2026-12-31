import type { Locator, Page } from "@playwright/test";
import {
  test,
  expect,
  ALICE,
  BOB,
  TEST_NEO4J_BOLT_URL,
  createTestDashboard,
  editingCrumb,
  getPreview,
  putPage,
  uid,
} from "./fixtures";
import {
  startStubModelServer,
  type StubModelServer,
} from "./stub-model-server";
import { AuthPage } from "./pages/auth";

/**
 * The widget editor's chat (#2845). The provider is tenant-wide, so this spec
 * is `.serial` (it runs alone) and each test removes what it saved. The model
 * is a stub server on a free port: no real model is called.
 */
test.describe.configure({ mode: "serial" });

const KEY = "sk-e2e-never-shown";
const PER_YEAR = "RETURN m.released AS year, count(m) AS movies ORDER BY year";

let stub: StubModelServer;
test.beforeAll(async () => {
  stub = await startStubModelServer();
});
test.afterAll(async () => {
  await stub.close();
});

async function saveProvider(page: Page) {
  const saved = await page.request.put("/api/model-provider", {
    data: {
      kind: "openai-compatible",
      baseUrl: stub.baseUrl,
      apiKey: KEY,
      model: "stub-model",
    },
  });
  expect(saved.ok()).toBe(true);
}

const textFilter = (id: string, name: string, value?: string) => ({
  id,
  chartType: "parameter-select",
  connectionId: "",
  query: "",
  settings: {
    title: name,
    chartOptions: {
      parameterName: name,
      parameterType: "text",
      ...(value ? { defaultValue: value } : {}),
    },
  },
});

/** A dashboard with the filters `actor` (holding a value) and `year` (empty). */
async function filteredDashboard(page: Page) {
  const made = await createTestDashboard(page.request, `Chat ${uid()}`);
  await putPage(
    page.request,
    made.id,
    [textFilter("fa", "actor", "Keanu Reeves"), textFilter("fy", "year")],
    [
      { i: "fa", x: 0, y: 0, w: 3, h: 2 },
      { i: "fy", x: 3, y: 0, w: 3, h: 2 },
    ],
  );
  return made;
}

async function openEditor(page: Page, id: string) {
  await page.goto(`/${id}/edit`);
  await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });
}

async function addWidget(page: Page): Promise<Locator> {
  await page
    .getByRole("button", { name: "Add Widget", exact: true })
    .first()
    .click();
  return page.getByRole("dialog", { name: "Add Widget", exact: true });
}

async function chooseGraph(page: Page, dialog: Locator) {
  await dialog
    .getByRole("combobox", { name: "Connection", exact: true })
    .click();
  await page.getByRole("option", { name: /Movies Graph/ }).click();
}

const box = (dialog: Locator) =>
  dialog.getByRole("textbox", { name: "Ask for a chart", exact: true });
const log = (dialog: Locator) =>
  dialog.getByRole("log", { name: "Conversation", exact: true });

async function ask(dialog: Locator, question: string) {
  await box(dialog).fill(question);
  await box(dialog).press("Enter");
}

const doc = (dialog: Locator) =>
  dialog
    .locator("[data-testid='codemirror-container']")
    .evaluate((el: HTMLElement) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (el as any).__cmView.state.doc.toString(),
    );

async function queryInEditor(dialog: Locator) {
  await dialog.getByRole("radio", { name: "Write query" }).click();
  await expect(
    dialog.locator("[data-testid='codemirror-container']"),
  ).toBeVisible();
  const text = await doc(dialog);
  await dialog.getByRole("radio", { name: "Ask AI" }).click();
  return text;
}

test.describe("Ask for a chart in the widget editor (#2845)", () => {
  test("a question draws a chart, a follow-up changes it, filters go by name, and a saved widget reopens on Ask AI", async ({
    page,
    authPage,
  }) => {
    await page.setViewportSize({ width: 1180, height: 820 });
    await authPage.login(ALICE.email, ALICE.password);
    const auditUrl = "/api/audit-logs?action=query.generate&limit=100";
    const auditRows = async () =>
      (await (await page.request.get(auditUrl)).json()).data ?? [];
    const before = (await auditRows()).length;
    try {
      await saveProvider(page);
      const { id, cleanup } = await filteredDashboard(page);
      try {
        await openEditor(page, id);
        const dialog = await addWidget(page);

        // Ask AI is where a new widget opens; Describe and Build are gone.
        await expect(
          dialog.getByRole("radio", { name: "Ask AI" }),
        ).toBeChecked();
        await expect(box(dialog)).toBeDisabled();
        await expect(
          dialog.getByText("Choose a connection first.", { exact: true }),
        ).toBeVisible();
        await chooseGraph(page, dialog);
        await expect(box(dialog)).toBeEnabled();
        await expect(box(dialog)).toBeInViewport();
        await expect(
          dialog.getByRole("button", { name: "Build…", exact: true }),
        ).toHaveCount(0);
        await expect(
          dialog.getByRole("textbox", { name: "Describe the chart you want" }),
        ).toHaveCount(0);

        // A question to a chart, with no other press.
        await ask(dialog, "How many movies came out each year?");
        await expect(
          log(dialog).getByText(
            "Counted the movies for each release year, oldest first.",
          ),
        ).toBeVisible({ timeout: 15_000 });
        await expect(log(dialog).getByText(/^\d+ rows$/)).toBeVisible();
        await expect(getPreview(dialog).locator("canvas").first()).toBeVisible({
          timeout: 15_000,
        });
        await expect(
          dialog.getByText(/^Preview shows up to 1,000 rows/),
        ).toBeVisible();
        const drawnAs = dialog.getByRole("radiogroup", { name: "Drawn as" });
        await expect(
          drawnAs.getByRole("radio", { name: "Line Chart" }),
        ).toBeChecked();
        await expect(
          drawnAs.getByRole("radio", { name: "Bar Chart" }),
        ).toBeVisible();
        await expect(
          dialog.getByRole("combobox", { name: "Chart Type", exact: true }),
        ).toContainText("Line Chart");

        // What left NeoBoard: words and names; no filter value, no rows.
        let sent = stub.lastBody();
        expect(sent).toContain("How many movies came out each year?");
        expect(sent).toContain("actor, year");
        expect(sent).not.toContain("Keanu");
        expect(sent).not.toContain(KEY);
        expect(sent).not.toContain("Current query:");

        // A follow-up changes that chart's query; no earlier message goes.
        await ask(dialog, "Only since 1995");
        await expect(
          log(dialog).getByText("Same chart, only since 1995."),
        ).toBeVisible({ timeout: 15_000 });
        // The run's end: 1995 on has 13 years.
        await expect(
          log(dialog).getByText("13 rows", { exact: true }),
        ).toBeVisible({ timeout: 15_000 });
        sent = stub.lastBody();
        expect(sent).toContain("Current query:");
        expect(sent).toContain(`MATCH (m:Movie) ${PER_YEAR}`);
        expect(sent).not.toContain("How many movies came out each year?");
        const changed = `MATCH (m:Movie) WHERE m.released >= 1995 ${PER_YEAR}`;
        expect(await queryInEditor(dialog)).toBe(changed);

        // None of these changes the query.
        await ask(dialog, "Make the bars red");
        await expect(
          log(dialog).getByText(
            "chart settings are changed in the editor's Style tab.",
          ),
        ).toBeVisible({ timeout: 15_000 });
        await ask(dialog, "Movies of the chosen city");
        await expect(
          log(dialog).getByText(/The AI’s answer could not be used/),
        ).toBeVisible({ timeout: 15_000 });
        await ask(dialog, "Break the query");
        await expect(
          log(dialog).getByText("The database refused this query:"),
        ).toBeVisible({ timeout: 15_000 });
        // The refused query is open, with the way into the editor.
        await expect(
          log(dialog).getByRole("button", { name: "Edit this query" }),
        ).toBeVisible();
        await expect(
          getPreview(dialog).locator("canvas").first(),
        ).toBeVisible();
        expect(await queryInEditor(dialog)).toBe(changed);

        // A filter is used by name: bound by the run, or waited for.
        await ask(dialog, "Movies of the chosen actor");
        await expect(
          log(dialog).getByText("The chosen actor's movies."),
        ).toBeVisible({ timeout: 15_000 });
        await expect(
          getPreview(dialog).getByRole("cell", { name: "The Matrix" }).first(),
        ).toBeVisible({ timeout: 15_000 });
        const actors = await queryInEditor(dialog);

        // Waiting for a value changes neither the query nor the chart.
        await ask(dialog, "Movies of the chosen year");
        await expect(
          log(dialog).getByText("Waiting for a value in the filter “year”."),
        ).toBeVisible({ timeout: 15_000 });
        await expect(
          getPreview(dialog).getByRole("cell", { name: "The Matrix" }).first(),
        ).toBeVisible();
        expect(await queryInEditor(dialog)).toBe(actors);

        await ask(dialog, "Only since 1995");
        await expect(
          log(dialog).getByText("Same chart, only since 1995.").last(),
        ).toBeVisible({ timeout: 15_000 });
        await expect(getPreview(dialog).locator("canvas").first()).toBeVisible({
          timeout: 15_000,
        });
        // The way back: the actor's query and its table, and forward again.
        await log(dialog)
          .getByRole("button", { name: "Restore previous query" })
          .last()
          .click();
        await expect(
          getPreview(dialog).getByRole("cell", { name: "The Matrix" }).first(),
        ).toBeVisible({ timeout: 15_000 });
        expect(await queryInEditor(dialog)).toBe(actors);

        await ask(dialog, "Only since 1995");
        await expect(getPreview(dialog).locator("canvas").first()).toBeVisible({
          timeout: 15_000,
        });

        // Who asked and on what connection, never the words.
        await expect
          .poll(async () => (await auditRows()).length, { timeout: 10_000 })
          .toBe(before + 9);
        const audit = JSON.stringify(await auditRows());
        expect(audit).not.toContain("Only since 1995");
        expect(audit).not.toContain("MATCH");

        // Saved, reopened: on Ask AI again, a new conversation over its query.
        await dialog
          .getByRole("button", { name: "Add Widget", exact: true })
          .click();
        await page.getByRole("button", { name: "Save", exact: true }).click();
        await expect(
          page.getByText("Dashboard saved", { exact: true }),
        ).toBeVisible({ timeout: 15_000 });
        await page.reload();
        await expect(editingCrumb(page)).toBeVisible({ timeout: 10_000 });
        const card = page
          .getByTestId("widget-card")
          .filter({ has: page.locator("canvas") });
        await card.hover();
        await card
          .getByRole("button", { name: "Widget actions", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: "Edit Widget", exact: true })
          .click();
        const edit = page.getByRole("dialog", {
          name: "Edit Widget",
          exact: true,
        });
        await expect(edit.getByRole("radio", { name: "Ask AI" })).toBeChecked();
        await expect(box(edit)).toHaveAttribute(
          "placeholder",
          "Ask for a change to this chart…",
        );
        await expect(log(edit).locator("p")).toHaveCount(1);
        expect(await queryInEditor(edit)).toContain("m.released >= 1995");
      } finally {
        await cleanup();
      }

      // The Widget Library's editor: the box is on screen under its fields.
      await page.goto("/widget-library");
      await page
        .getByRole("button", { name: "New template", exact: true })
        .click();
      const template = page.getByRole("dialog", {
        name: "Create Template",
        exact: true,
      });
      await chooseGraph(page, template);
      await page.mouse.move(0, 0);
      await template
        .getByRole("textbox", { name: "Template Name", exact: true })
        .scrollIntoViewIfNeeded();
      await expect(box(template)).toBeInViewport({ ratio: 1 });
    } finally {
      await page.request.delete("/api/model-provider");
    }
  });

  test("an admin ticks two models, a creator picks the second, and the choice survives a reload (#2854)", async ({
    page,
    authPage,
    browser,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const creatorContext = await browser.newContext();
    try {
      await saveProvider(page);
      await page.goto("/settings/model-provider");
      await page
        .getByRole("button", { name: "Load models", exact: true })
        .click();
      await page
        .getByRole("checkbox", { name: "stub-model", exact: true })
        .click();
      await page
        .getByRole("checkbox", { name: "Stub Large", exact: true })
        .click();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(
        page.getByText("Saved. AI features are on.", { exact: true }).first(),
      ).toBeVisible();

      const creator = await creatorContext.newPage();
      await new AuthPage(creator).login(BOB.email, BOB.password);
      // The creator's own connection: seeded ones are not theirs to use.
      const name = `Picker graph ${uid()}`;
      const made = await creator.request.post("/api/connections", {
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
      expect(made.status()).toBe(201);
      const connectionId = (await made.json()).data.id as string;
      try {
        const { id, cleanup } = await createTestDashboard(
          creator.request,
          `Chat model ${uid()}`,
        );
        try {
          const chooseModelAndAsk = async () => {
            await openEditor(creator, id);
            const dialog = await addWidget(creator);
            await dialog
              .getByRole("combobox", { name: "Connection", exact: true })
              .click();
            await creator.getByRole("option", { name }).click();
            return dialog;
          };
          const dialog = await chooseModelAndAsk();
          const picker = dialog.getByRole("combobox", {
            name: "Model",
            exact: true,
          });
          // The first ticked is the default.
          await expect(picker).toHaveText("stub-model");
          await picker.click();
          await expect(creator.getByRole("option")).toHaveCount(2);
          await creator
            .getByRole("option", { name: "Stub Large", exact: true })
            .click();
          await ask(dialog, "How many movies came out each year?");
          await expect(log(dialog).getByTestId("chat-rows")).toBeVisible({
            timeout: 15_000,
          });
          expect(stub.last().model).toBe("stub-large");

          await creator.reload();
          const again = await chooseModelAndAsk();
          await expect(
            again.getByRole("combobox", { name: "Model", exact: true }),
          ).toHaveText("Stub Large");
        } finally {
          await cleanup();
        }
      } finally {
        await creator.request.delete(
          `/api/connections/${connectionId}?force=true`,
        );
      }
    } finally {
      await creatorContext.close();
      await page.request.delete("/api/model-provider");
    }
  });

  test("a widget saved from Build keeps its query and its picks; with no provider there is nothing AI", async ({
    page,
    authPage,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const { id, cleanup } = await createTestDashboard(
      page.request,
      `Chat picks ${uid()}`,
    );
    const query = "MATCH (m:Movie) RETURN m.title AS title LIMIT 5";
    const queryBuilder = {
      query,
      // Every pick, two of them not the default: a reset would show.
      state: {
        shape: "fields",
        path: null,
        fields: [],
        filters: [],
        group: null,
        measure: null,
        rows: 5,
        sort: "smallest",
      },
    };
    try {
      const connections = await (
        await page.request.get("/api/connections")
      ).json();
      const graph = (
        connections.data as Array<{ id: string; name: string }>
      ).find((c) => c.name.includes("Movies Graph"))!;
      await putPage(
        page.request,
        id,
        [
          {
            id: "built",
            chartType: "table",
            connectionId: graph.id,
            query,
            settings: { title: "Built", queryBuilder },
          },
        ],
        [{ i: "built", x: 0, y: 0, w: 6, h: 4 }],
      );
      await openEditor(page, id);
      const card = page.locator("[data-widget-id='built']");
      await card.hover();
      await card
        .getByRole("button", { name: "Widget actions", exact: true })
        .click();
      await page
        .getByRole("menuitem", { name: "Edit Widget", exact: true })
        .click();
      const dialog = page.getByRole("dialog", {
        name: "Edit Widget",
        exact: true,
      });
      await expect(
        dialog.locator("[data-testid='codemirror-container']"),
      ).toBeVisible();
      expect(await doc(dialog)).toBe(query);
      await expect(dialog.getByRole("radio", { name: "Ask AI" })).toHaveCount(
        0,
      );
      await expect(
        dialog.getByRole("button", { name: "Build…", exact: true }),
      ).toHaveCount(0);
      await expect(dialog.getByText(/AI/)).toHaveCount(0);

      await dialog
        .getByRole("button", { name: "Save Changes", exact: true })
        .click();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(
        page.getByText("Dashboard saved", { exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      const stored = await (
        await page.request.get(`/api/dashboards/${id}`)
      ).json();
      const widget = stored.data.layoutJson.pages[0].widgets[0];
      expect(widget.query).toBe(query);
      expect(widget.settings.queryBuilder.query).toBe(query);
      expect(widget.settings.queryBuilder.state).toEqual(queryBuilder.state);
    } finally {
      await cleanup();
    }
  });
});
