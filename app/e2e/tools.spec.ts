import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Page } from "@playwright/test";
import { test, expect, ALICE, TEST_NEO4J_BOLT_URL, uid } from "./fixtures";
import { AuthPage } from "./pages/auth";

/**
 * A saved query published as a read-only MCP tool (#2419). One creator is
 * allowed to manage tools by an admin on the Users page, publishes a tool in
 * Settings, and the SDK's own client lists and calls it with a real key on the
 * real graph. Everything is created under a unique name and removed by id:
 * deleting the two users removes their templates, connection, key and tools.
 */
test.describe("Saved query tools (#2419)", () => {
  test("grant, publish, call, refuse a write, lock the template, switch off", async ({
    page,
    authPage,
    browser,
    baseURL,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const suffix = uid();
    const password = "password123";
    const managerEmail = `tools-manager-${suffix}@example.com`;
    const plainEmail = `tools-plain-${suffix}@example.com`;
    const managerName = `Tools Manager ${suffix}`;
    const readName = `Movies in a year ${suffix}`;
    const writeName = `Writes a node ${suffix}`;
    const readSlug = `e2e_year_${suffix}`;
    const writeSlug = `e2e_write_${suffix}`;
    const userIds: string[] = [];
    const managerCtx = await browser.newContext();
    const plainCtx = await browser.newContext();
    let client: Client | undefined;

    const createUser = async (email: string, name: string) => {
      const res = await page.request.post("/api/users", {
        data: { name, email, password, role: "creator", canWrite: true },
      });
      expect(res.status()).toBe(201);
      const id = (await res.json()).data.id as string;
      userIds.push(id);
      return id;
    };
    const rowOf = (p: Page, text: string) =>
      p.getByRole("row").filter({ hasText: text });

    try {
      await createUser(managerEmail, managerName);
      await createUser(plainEmail, `Tools Plain ${suffix}`);

      // ── AC1: an admin grants the option on the Users page ──────────────
      await page.goto("/users");
      await page
        .getByRole("button", {
          name: `User actions for ${managerName}`,
          exact: true,
        })
        .click();
      await page
        .getByRole("menuitem", { name: "Allow managing tools", exact: true })
        .click();
      await expect(
        rowOf(page, managerName).getByText("Manages tools", { exact: true }),
      ).toBeVisible();

      // ── The manager: own connection and two saved queries, by API ──────
      const manager = await managerCtx.newPage();
      await new AuthPage(manager).login(managerEmail, password);
      const conn = await manager.request.post("/api/connections", {
        data: {
          name: `Tools graph ${suffix}`,
          type: "neo4j",
          config: {
            uri: TEST_NEO4J_BOLT_URL,
            username: "neo4j",
            password: "neoboard123",
          },
        },
      });
      expect(conn.status()).toBe(201);
      const connectionId = (await conn.json()).data.id as string;
      const makeTemplate = async (
        ctxPage: Page,
        name: string,
        query: string,
      ) => {
        const res = await ctxPage.request.post("/api/widget-templates", {
          data: { name, chartType: "table", connectorType: "neo4j", query },
        });
        expect(res.status()).toBe(201);
      };
      await makeTemplate(
        manager,
        readName,
        "MATCH (m:Movie) WHERE m.released = $param_year RETURN m.title AS movie ORDER BY movie",
      );

      // The plain creator owns the second template (the lock must bite its owner).
      const plain = await plainCtx.newPage();
      await new AuthPage(plain).login(plainEmail, password);
      await makeTemplate(
        plain,
        writeName,
        "CREATE (n:E2ETool {id: $param_id}) RETURN n.id AS id",
      );

      // ── AC2: the manager sees the tab; the plain creator does not ──────
      await manager.goto("/settings/profile");
      const tabs = manager.getByRole("navigation", {
        name: "Settings",
        exact: true,
      });
      await expect(
        tabs.getByRole("link", { name: "Tools", exact: true }),
      ).toBeVisible();
      await plain.goto("/settings/profile");
      await expect(
        plain
          .getByRole("navigation", { name: "Settings", exact: true })
          .getByRole("link", { name: "API keys", exact: true }),
      ).toBeVisible();
      await expect(
        plain
          .getByRole("navigation", { name: "Settings", exact: true })
          .getByRole("link", { name: "Tools", exact: true }),
      ).toHaveCount(0);
      expect((await plain.request.get("/api/tools")).status()).toBe(403);

      // ── AC3, AC4: publish the read tool from the Tools tab ─────────────
      await manager.goto("/settings/tools");
      await manager
        .getByRole("button", { name: "New tool", exact: true })
        .first()
        .click();
      const dialog = manager.getByRole("dialog");
      const pick = async (label: string, option: string | RegExp) => {
        await dialog
          .getByRole("combobox", { name: label, exact: true })
          .click();
        await manager
          .getByRole("option", { name: option, exact: true })
          .click();
      };
      await pick("Saved query", readName);
      await pick("Connection", new RegExp(`^Tools graph ${suffix}`));
      await dialog
        .getByLabel("Description", { exact: true })
        .fill("Movies released in a given year.");
      // A bad name is refused beside its field, nothing is created.
      await dialog.getByLabel("Tool name", { exact: true }).fill("Bad-Name");
      await dialog
        .getByRole("button", { name: "Create tool", exact: true })
        .click();
      await expect(dialog.getByRole("alert")).toContainText(
        "lower-case letters",
      );
      await dialog.getByLabel("Tool name", { exact: true }).fill(readSlug);
      await dialog
        .getByRole("combobox", { name: "Type of year", exact: true })
        .click();
      await manager
        .getByRole("option", { name: "Number", exact: true })
        .click();
      await dialog
        .getByLabel("Description of year", { exact: true })
        .fill("Release year");
      await dialog
        .getByRole("button", { name: "Create tool", exact: true })
        .click();
      await expect(dialog).toBeHidden();
      await expect(
        manager.getByText(`saved_${readSlug}`, { exact: true }),
      ).toBeVisible();

      // The same name again is refused, in the mock's words.
      await manager
        .getByRole("button", { name: "New tool", exact: true })
        .first()
        .click();
      await pick("Saved query", readName);
      await pick("Connection", new RegExp(`^Tools graph ${suffix}`));
      await dialog.getByLabel("Tool name", { exact: true }).fill(readSlug);
      await dialog.getByLabel("Description", { exact: true }).fill("again");
      await dialog
        .getByRole("button", { name: "Create tool", exact: true })
        .click();
      await expect(dialog.getByRole("alert")).toHaveText(
        `A tool named saved_${readSlug} already exists.`,
      );
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

      // The write tool, by API as the manager (same routes the dialog calls).
      const templates = (
        await (await manager.request.get("/api/widget-templates")).json()
      ).data as Array<{ id: string; name: string }>;
      const writeTemplateId = templates.find((t) => t.name === writeName)?.id;
      expect(writeTemplateId).toBeDefined();
      const writeTool = await manager.request.post("/api/tools", {
        data: {
          templateId: writeTemplateId,
          connectionId,
          slug: writeSlug,
          description: "Tries to write.",
          params: { id: { type: "text" } },
        },
      });
      expect(writeTool.status()).toBe(201);

      // ── AC2: a key never manages tools, a tool manager's included ──────
      const minted = await manager.request.post("/api/keys", {
        data: { name: `tools ${suffix}` },
      });
      expect(minted.status()).toBe(201);
      const { key } = (await minted.json()).data;
      const withKey = await page.request.fetch("/api/tools", {
        headers: { Authorization: `Bearer ${key}` },
      });
      expect(withKey.status()).toBe(403);

      // ── AC5–AC8: the SDK's own client lists and calls ──────────────────
      client = new Client({ name: "e2e", version: "1.0.0" });
      const mcp = client;
      await mcp.connect(
        new StreamableHTTPClientTransport(new URL("/api/mcp", baseURL), {
          requestInit: { headers: { Authorization: `Bearer ${key}` } },
        }),
      );
      const { tools } = await mcp.listTools();
      const saved = tools.find((t) => t.name === `saved_${readSlug}`);
      expect(saved?.inputSchema).toMatchObject({
        required: ["year"],
        additionalProperties: false,
        properties: {
          year: { type: "number", description: "Release year" },
          limit: { type: "integer" },
        },
      });
      const text = (r: Awaited<ReturnType<Client["callTool"]>>) =>
        (r.content as Array<{ text: string }>)[0].text;

      const ok = await mcp.callTool({
        name: `saved_${readSlug}`,
        arguments: { year: 1999 },
      });
      expect(ok.isError).not.toBe(true);
      const rows = JSON.parse(text(ok)).rows as Array<{ movie: string }>;
      expect(rows.map((r) => r.movie)).toContain("The Matrix");
      expect(rows.length).toBeGreaterThan(1);

      // Text for a number: refused before anything runs.
      const refused = await mcp
        .callTool({ name: `saved_${readSlug}`, arguments: { year: "1999" } })
        .then((r) => r.isError === true)
        .catch(() => true);
      expect(refused).toBe(true);

      // ── AC9: a tool on a write query changes nothing ───────────────────
      const wrote = await mcp.callTool({
        name: `saved_${writeSlug}`,
        arguments: { id: suffix },
      });
      expect(wrote.isError).toBe(true);
      const after = await mcp.callTool({
        name: "run_query",
        arguments: {
          connectionId,
          query: "MATCH (n:E2ETool {id: $param_id}) RETURN count(n) AS n",
          params: { param_id: suffix },
        },
      });
      expect(JSON.parse(text(after)).rows).toEqual([{ n: 0 }]);

      // ── AC12: the plain owner of the used template is locked out ───────
      await plain.goto("/widget-library");
      const libraryRow = rowOf(plain, writeName);
      await expect(
        libraryRow.getByText(`Tool saved_${writeSlug}`, { exact: true }),
      ).toBeVisible();
      await plain
        .getByRole("button", {
          name: `Template actions for ${writeName}`,
          exact: true,
        })
        .click();
      await expect(
        plain.getByRole("menuitem", { name: "Duplicate", exact: true }),
      ).toBeVisible();
      await expect(
        plain.getByRole("menuitem", { name: "Edit", exact: true }),
      ).toHaveCount(0);
      await expect(
        plain.getByRole("menuitem", { name: /^Delete/, exact: true }),
      ).toHaveCount(0);
      await expect(
        plain.getByText(
          `Used by the tool saved_${writeSlug}. Someone who manages tools can change or delete it.`,
          { exact: true },
        ),
      ).toBeVisible();
      // And the server agrees, not only the menu.
      const put = await plain.request.put(
        `/api/widget-templates/${writeTemplateId}`,
        { data: { name: "renamed" } },
      );
      expect(put.status()).toBe(403);
      // A key never changes a template a tool uses, its manager's included.
      const keyPut = await page.request.fetch(
        `/api/widget-templates/${writeTemplateId}`,
        {
          method: "PUT",
          headers: { Authorization: `Bearer ${key}` },
          data: { name: "renamed by key" },
        },
      );
      expect(keyPut.status()).toBe(403);

      // ── AC11: switched off, gone from the next list ────────────────────
      await manager.goto("/settings/tools");
      const toolSwitch = manager.getByRole("switch", {
        name: `saved_${readSlug}`,
        exact: true,
      });
      await expect(toolSwitch).toBeChecked();
      await toolSwitch.click();
      await expect(toolSwitch).not.toBeChecked();
      const afterOff = await mcp.listTools();
      expect(afterOff.tools.map((t) => t.name)).not.toContain(
        `saved_${readSlug}`,
      );
      expect(afterOff.tools.map((t) => t.name)).toContain(`saved_${writeSlug}`);
    } finally {
      await client?.close().catch(() => undefined);
      for (const id of userIds) {
        await page.request.delete(`/api/users/${id}`);
      }
      await managerCtx.close();
      await plainCtx.close();
    }
  });
});
