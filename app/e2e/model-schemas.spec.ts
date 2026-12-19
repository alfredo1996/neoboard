import { Client } from "pg";
import { test, expect, ALICE, TEST_PG_PORT, uid } from "./fixtures";

/**
 * #2718: the Model of a PostgreSQL connection lists a table outside `public`
 * as schema.table. Hermetic: the schema and the connection are created here and
 * removed in the finally.
 */
test("the Model lists a table in another schema as schema.table (#2718)", async ({
  authPage,
  page,
}) => {
  // Room for the 30 s Model wait plus the cleanup in the finally.
  test.setTimeout(90_000);
  const schema = `e2e_${uid()}`;
  const name = `model-schema-${uid()}`;
  const db = new Client({
    host: "localhost",
    port: Number(TEST_PG_PORT),
    user: "neoboard",
    password: "neoboard",
    database: "movies",
  });
  await db.connect();
  let id: string | undefined;
  try {
    await db.query(
      `CREATE SCHEMA ${schema}; CREATE TABLE ${schema}.things (id int PRIMARY KEY, label text)`,
    );
    await authPage.login(ALICE.email, ALICE.password);
    const res = await page.request.post("/api/connections", {
      data: {
        name,
        type: "postgresql",
        config: {
          uri: `postgresql://localhost:${TEST_PG_PORT}`,
          username: "neoboard",
          password: "neoboard",
          database: "movies",
        },
      },
    });
    expect(res.status()).toBe(201);
    id = (await res.json()).data.id as string;

    await page.goto("/model");
    const box = page.getByRole("region", { name, exact: true });
    await box.getByRole("button", { name, exact: true }).click();
    await expect(
      box.getByRole("button", {
        name: `Show the properties of ${schema}.things`,
        exact: true,
      }),
    ).toBeVisible({ timeout: 30_000 });
  } finally {
    try {
      if (id) await page.request.delete(`/api/connections/${id}?force=true`);
    } finally {
      try {
        await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await db.end();
      }
    }
  }
});
