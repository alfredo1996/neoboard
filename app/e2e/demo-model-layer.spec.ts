import * as fs from "node:fs";
import {
  test,
  expect,
  ALICE,
  TEST_NEO4J_BOLT_URL,
  TEST_PG_PORT,
  uid,
} from "./fixtures";

/**
 * The demo's Model Layer showcase (#2600): the seed's Movies model and its
 * dashboard, written the way `neoboard demo` writes them (`importOntology` and
 * the dashboard import), then read through the app. Person and Movie each have
 * a side on both connections, the SQL `id` columns are hidden, and the two
 * engines agree on Tom Hanks (12 movies) and The Matrix (8 credits).
 *
 * Hermetic: both connections are new, the dashboard is imported under them, and
 * all of it, with the two concepts, is deleted by id/name in a `finally`.
 */
test.describe("Demo Model Layer (#2600)", () => {
  test.describe.configure({ timeout: 180_000 });

  test("the seeded model shows Person and Movie on both connections, and the dashboard agrees across engines", async ({
    authPage,
    page,
  }) => {
    await authPage.login(ALICE.email, ALICE.password);
    const suffix = uid();
    const connectionIds: string[] = [];
    let dashboardId = "";
    // Plain ESM with `import.meta`: a static import runs through Playwright's CJS transform.
    const { SHOWCASES } = await import("../../scripts/demo/showcases.mjs");
    const { importOntology } =
      await import("../../scripts/demo/import-ontology.mjs");
    const showcase = SHOWCASES.find(
      (s: { key: string }) => s.key === "model-layer",
    ) as {
      jsonPath: string;
      ontologyPath: string;
    };
    const postgres = (await import("postgres")).default;
    const sql = postgres(process.env.DATABASE_URL as string, { max: 1 });
    try {
      const make = async (
        name: string,
        type: string,
        config: Record<string, string>,
      ) => {
        const res = await page.request.post("/api/connections", {
          data: { name, type, config },
        });
        expect(res.status()).toBe(201);
        const id = (await res.json()).data.id as string;
        connectionIds.push(id);
        return id;
      };
      const neoId = await make(`ml-neo-${suffix}`, "neo4j", {
        uri: TEST_NEO4J_BOLT_URL,
        username: "neo4j",
        password: "neoboard123",
      });
      const pgId = await make(`ml-pg-${suffix}`, "postgresql", {
        uri: `postgresql://localhost:${TEST_PG_PORT}`,
        username: "neoboard",
        password: "neoboard",
        database: "movies",
      });
      const connectionMap = { conn_neo4j: neoId, conn_postgres_movies: pgId };

      await importOntology({
        ontologyPath: showcase.ontologyPath,
        connectionMap,
        sql,
      });
      const payload = JSON.parse(fs.readFileSync(showcase.jsonPath, "utf8"));
      const imported = await page.request.post("/api/dashboards/import", {
        data: {
          payload,
          connectionMapping: connectionMap,
          skippedConnections: [],
        },
      });
      expect(imported.ok()).toBe(true);
      dashboardId = (await imported.json()).data.id as string;

      // The model: both concepts, each with a side on both connections.
      await page.goto("/model");
      for (const name of ["Person", "Movie"]) {
        await expect(page.getByText(name, { exact: true }).first()).toBeVisible(
          { timeout: 30_000 },
        );
      }
      const sides = await sql`
        SELECT c.name, s.connection_id FROM "ontology_concept" c
        JOIN "ontology_concept_side" s ON s.concept_id = c.id
        WHERE c.tenant_id = 'default' AND c.name IN ('Person', 'Movie')`;
      for (const name of ["Person", "Movie"]) {
        expect(
          sides
            .filter((r) => r.name === name)
            .map((r) => r.connection_id)
            .sort(),
        ).toEqual([neoId, pgId].sort());
      }
      // The SQL `id` columns are hidden in the model the app reads back.
      const ontology = await page.request.get(
        `/api/connections/${pgId}/ontology`,
      );
      expect(ontology.ok()).toBe(true);
      const hidden = JSON.stringify((await ontology.json()).data).match(
        /"key":"id"[^}]*"hidden":true|"hidden":true[^}]*"key":"id"/g,
      );
      expect(hidden?.length ?? 0).toBeGreaterThanOrEqual(3);

      // The dashboard: the same answer from both engines.
      await page.goto("/" + dashboardId);
      // By card: the graph's legend counts 12 movies too, once it has drawn.
      const card = (title: string) =>
        page.getByTestId("widget-card").filter({ hasText: title });
      for (const title of ["Movies · Neo4j", "Movies · PostgreSQL"]) {
        await expect(card(title).getByText("12", { exact: true })).toBeVisible({
          timeout: 60_000,
        });
      }
      await page.getByRole("tab", { name: "Movie", exact: true }).click();
      // Each card's subtitle names its row count.
      for (const engine of ["Neo4j", "PostgreSQL"]) {
        await expect(
          card(`Cast and crew of The Matrix · ${engine}`).locator("p", {
            hasText: "· 8 rows ·",
          }),
        ).toBeVisible({ timeout: 60_000 });
      }
    } finally {
      if (dashboardId)
        await page.request.delete(`/api/dashboards/${dashboardId}`);
      await sql`DELETE FROM "ontology_concept" WHERE tenant_id = 'default' AND name IN ('Person', 'Movie')
        AND NOT EXISTS (SELECT 1 FROM "ontology_concept_side" s WHERE s.concept_id = "ontology_concept".id AND s.connection_id <> ALL(${connectionIds}))`;
      for (const id of connectionIds)
        await page.request.delete(`/api/connections/${id}`);
      await sql.end();
    }
  });
});
