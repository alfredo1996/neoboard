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
/** Long, as a real model id is: the picker must not squeeze the box. */
const LARGE = "Stub Large Instruct 2026-12-01 Preview";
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

const SIZES = [
  { width: 1180, height: 820 },
  { width: 768, height: 1024 },
];

async function rect(of: Locator) {
  const r = (await of.boundingBox())!;
  return { ...r, bottom: r.y + r.height };
}

/** At both sizes the box, Send and what is sent are whole above the footer,
 * and the model picker too when there is one (#2854). */
async function expectChatFits(page: Page, dialog: Locator) {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await expect(async () => {
      const pane = await rect(dialog.getByTestId("editor-pane"));
      const footer = await rect(dialog.getByTestId("editor-footer"));
      expect(pane.bottom).toBeLessThanOrEqual(footer.y);
      for (const part of [
        log(dialog),
        box(dialog),
        dialog.getByRole("button", { name: "Send", exact: true }),
        dialog.locator("#ask-ai-sends"),
        ...(await dialog
          .getByRole("combobox", { name: "Model", exact: true })
          .all()),
      ]) {
        const at = await rect(part);
        expect(at.y).toBeGreaterThanOrEqual(pane.y);
        expect(at.bottom).toBeLessThanOrEqual(pane.bottom);
      }
      expect((await rect(log(dialog))).height).toBeGreaterThanOrEqual(160);
      expect((await rect(box(dialog))).width).toBeGreaterThanOrEqual(110);
    }).toPass({ timeout: 10_000 });
  }
  await page.setViewportSize(SIZES[0]);
}

/** A refusal's heading, its query and the way to edit it, in view together. */
async function expectRefusalWhole(page: Page, dialog: Locator) {
  const error = log(dialog).getByLabel("Database error", { exact: true });
  for (const size of SIZES) {
    await page.setViewportSize(size);
    // The newest reply's end is where the conversation rests.
    await log(dialog).evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(async () => {
      const view = await rect(log(dialog));
      for (const part of [
        log(dialog).getByText("The database refused this query:", {
          exact: true,
        }),
        log(dialog).locator("pre").last(),
        log(dialog).getByRole("button", {
          name: "Edit this query",
          exact: true,
        }),
      ]) {
        const at = await rect(part);
        expect(at.y).toBeGreaterThanOrEqual(view.y);
        expect(at.bottom).toBeLessThanOrEqual(view.bottom);
      }
    }).toPass({ timeout: 10_000 });
    // The whole error is still there, under its own scroll.
    expect(
      await error.evaluate((el) => el.scrollHeight > el.clientHeight),
    ).toBe(true);
  }
  await page.setViewportSize(SIZES[0]);
}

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
  await dialog.getByRole("radio", { name: "Write query", exact: true }).click();
  await expect(
    dialog.locator("[data-testid='codemirror-container']"),
  ).toBeVisible();
  const text = await doc(dialog);
  await dialog.getByRole("radio", { name: "Ask AI", exact: true }).click();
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
          dialog.getByRole("radio", { name: "Ask AI", exact: true }),
        ).toBeChecked();
        await expect(box(dialog)).toBeDisabled();
        await expect(
          dialog.getByText("Choose a connection first.", { exact: true }),
        ).toBeVisible();
        await chooseGraph(page, dialog);
        await expect(box(dialog)).toBeEnabled();
        await expectChatFits(page, dialog);
        // Another database turns the box off and says why; it still fits.
        const database = dialog.getByRole("combobox", {
          name: "Database (optional)",
          exact: true,
        });
        await database.click();
        await page.getByRole("option", { name: "neo4j", exact: true }).click();
        await expect(box(dialog)).toBeDisabled();
        await expectChatFits(page, dialog);
        await database.click();
        await page
          .getByRole("option", { name: "Connection default", exact: true })
          .click();
        await expect(box(dialog)).toBeEnabled();
        await expect(
          dialog.getByRole("button", { name: "Build…", exact: true }),
        ).toHaveCount(0);
        await expect(
          dialog.getByRole("textbox", {
            name: "Describe the chart you want",
            exact: true,
          }),
        ).toHaveCount(0);

        // A question to a chart, with no other press.
        await box(dialog).fill("How many movies came out each year?");
        await dialog.getByRole("button", { name: "Send", exact: true }).click();
        await expect(box(dialog)).toBeFocused();
        await expect(
          log(dialog).getByText(
            "Counted the movies for each release year, oldest first.",
            { exact: true },
          ),
        ).toBeVisible({ timeout: 15_000 });
        await expect(
          log(dialog).getByText("18 rows", { exact: true }),
        ).toBeVisible();
        await expect(getPreview(dialog).locator("canvas").first()).toBeVisible({
          timeout: 15_000,
        });
        await expect(getPreview(dialog)).toContainText(
          "Preview shows up to 1,000 rows",
        );
        const drawnAs = dialog.getByRole("radiogroup", {
          name: "Drawn as",
          exact: true,
        });
        await expect(
          drawnAs.getByRole("radio", { name: "Line Chart", exact: true }),
        ).toBeChecked();
        await expect(
          drawnAs.getByRole("radio", { name: "Bar Chart", exact: true }),
        ).toBeVisible();
        await expect(
          dialog.getByRole("combobox", { name: "Chart Type", exact: true }),
        ).toContainText("Line Chart");

        await expectChatFits(page, dialog);
        // "Drawn as" is beside its chips, which are one row at desktop size.
        const label = await rect(
          log(dialog).getByText("Drawn as", { exact: true }),
        );
        const chips = [];
        for (const chip of await drawnAs.getByRole("radio").all()) {
          chips.push(await rect(chip));
        }
        expect(new Set(chips.map((c) => c.y)).size).toBe(1);
        expect(label.y).toBeGreaterThanOrEqual(chips[0].y);
        expect(label.bottom).toBeLessThanOrEqual(chips[0].bottom);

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
          log(dialog).getByText("Same chart, only since 1995.", {
            exact: true,
          }),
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
            "Chart settings are changed in the editor's Style tab.",
            { exact: true },
          ),
        ).toBeVisible({ timeout: 15_000 });
        await ask(dialog, "Movies of the chosen city");
        await expect(
          log(dialog).getByText(
            "The AI’s answer could not be used, so nothing changed. Ask in other words.",
            { exact: true },
          ),
        ).toBeVisible({ timeout: 15_000 });
        await ask(dialog, "Break the query");
        await expect(
          log(dialog).getByText("The database refused this query:", {
            exact: true,
          }),
        ).toBeVisible({ timeout: 15_000 });
        // The refused query is open, with the way into the editor.
        await expect(
          log(dialog).getByRole("button", {
            name: "Edit this query",
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          getPreview(dialog).locator("canvas").first(),
        ).toBeVisible();
        await expectRefusalWhole(page, dialog);
        expect(await queryInEditor(dialog)).toBe(changed);

        // A filter is used by name: bound by the run, or waited for.
        await ask(dialog, "Movies of the chosen actor");
        await expect(
          log(dialog).getByText("The chosen actor's movies.", { exact: true }),
        ).toBeVisible({ timeout: 15_000 });
        await expect(
          getPreview(dialog)
            .getByRole("cell", { name: "The Matrix", exact: true })
            .first(),
        ).toBeVisible({ timeout: 15_000 });
        await expect(
          log(dialog).getByText("Filter: actor", { exact: true }),
        ).toBeVisible();
        const actors = await queryInEditor(dialog);

        // Waiting for a value changes neither the query nor the chart.
        await ask(dialog, "Movies of the chosen year");
        await expect(
          log(dialog).getByText("Waiting for a value in the filter “year”.", {
            exact: true,
          }),
        ).toBeVisible({ timeout: 15_000 });
        await expect(
          getPreview(dialog)
            .getByRole("cell", { name: "The Matrix", exact: true })
            .first(),
        ).toBeVisible();
        expect(await queryInEditor(dialog)).toBe(actors);

        await ask(dialog, "Only since 1995");
        await expect(
          log(dialog)
            .getByText("Same chart, only since 1995.", { exact: true })
            .last(),
        ).toBeVisible({ timeout: 15_000 });
        await expect(getPreview(dialog).locator("canvas").first()).toBeVisible({
          timeout: 15_000,
        });
        // The way back: the actor's query and its table, and forward again.
        await log(dialog)
          .getByRole("button", { name: "Restore previous query", exact: true })
          .last()
          .click();
        await expect(
          getPreview(dialog)
            .getByRole("cell", { name: "The Matrix", exact: true })
            .first(),
        ).toBeVisible({ timeout: 15_000 });
        await expect(
          log(dialog).getByText("Previous query restored.", { exact: true }),
        ).toBeVisible();
        await expect(getPreview(dialog)).toContainText(
          "Preview shows up to 1,000 rows",
        );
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
        await expect(
          edit.getByRole("radio", { name: "Ask AI", exact: true }),
        ).toBeChecked();
        await expect(box(edit)).toHaveAttribute(
          "placeholder",
          "Ask for a change to this chart…",
        );
        await expect(log(edit).locator("p")).toHaveText(
          "This chart’s query is loaded. Ask for a change, for example “only the top five”.",
        );
        expect(await queryInEditor(edit)).toContain("m.released >= 1995");
        // A chart type the chat does not write: off, said, and still whole.
        await edit
          .getByRole("combobox", { name: "Chart Type", exact: true })
          .click();
        await page.getByRole("option", { name: "Gantt", exact: true }).click();
        await expect(box(edit)).toBeDisabled();
        await expectChatFits(page, edit);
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
      await expect(box(template)).toBeEnabled();
      await expectChatFits(page, template);
      await ask(template, "How many movies came out each year?");
      await expect(
        log(template).getByText("18 rows", { exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      await expectChatFits(page, template);
      // "Edit this query" hands the keyboard to the editor.
      await log(template)
        .getByRole("button", { name: "Query", exact: true })
        .click();
      await log(template)
        .getByRole("button", { name: "Edit this query", exact: true })
        .click();
      await expect(template.locator(".cm-content")).toBeFocused();
      await template
        .getByRole("radio", { name: "Ask AI", exact: true })
        .click();
      await template
        .getByRole("combobox", { name: "Chart Type", exact: true })
        .click();
      await page.getByRole("option", { name: "Gantt", exact: true }).click();
      await expect(box(template)).toBeDisabled();
      await expectChatFits(page, template);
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
      await page.getByRole("checkbox", { name: LARGE, exact: true }).click();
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
          await expectChatFits(creator, dialog);
          await picker.click();
          await expect(creator.getByRole("option")).toHaveCount(2);
          await creator
            .getByRole("option", { name: LARGE, exact: true })
            .click();
          await ask(dialog, "How many movies came out each year?");
          await expect(log(dialog).getByTestId("chat-rows")).toBeVisible({
            timeout: 15_000,
          });
          expect(stub.last().model).toBe("stub-large");
          await expectChatFits(creator, dialog);

          // The Widget Library's editor has the least room for the chat.
          await creator.goto("/widget-library");
          await creator
            .getByRole("button", { name: "New template", exact: true })
            .click();
          const template = creator.getByRole("dialog", {
            name: "Create Template",
            exact: true,
          });
          await template
            .getByRole("combobox", { name: "Connection", exact: true })
            .click();
          await creator.getByRole("option", { name }).click();
          await expect(
            template.getByRole("combobox", { name: "Model", exact: true }),
          ).toHaveText(LARGE);
          await expectChatFits(creator, template);

          await creator.reload();
          const again = await chooseModelAndAsk();
          await expect(
            again.getByRole("combobox", { name: "Model", exact: true }),
          ).toHaveText(LARGE);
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
      await expect(
        dialog.getByRole("radio", { name: "Ask AI", exact: true }),
      ).toHaveCount(0);
      await expect(
        dialog.getByRole("button", { name: "Build…", exact: true }),
      ).toHaveCount(0);
      await expect(dialog).not.toContainText("AI");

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
